import { isArray, isNonEmptyArray, isString, isTruthy } from '@sindresorhus/is';
import { getManagerConfig } from '../../../config/index.ts';
import type { RenovateConfig } from '../../../config/types.ts';
import { instrument } from '../../../instrumentation/index.ts';
import { logger } from '../../../logger/index.ts';
import {
  getDatasourceFor,
  getDatasourceHostType,
} from '../../../modules/datasource/common.ts';
import { hashMap } from '../../../modules/manager/index.ts';
import {
  needsNpmrcFromDisk,
  withNpmrc,
  withoutNpmrc,
} from '../../../modules/manager/npmrc.ts';
import type { PackageFile } from '../../../modules/manager/types.ts';
import { scm } from '../../../modules/platform/scm.ts';
import { coerceArray, isNotNullOrUndefined } from '../../../util/array.ts';
import * as memCache from '../../../util/cache/memory/index.ts';
import { getCache } from '../../../util/cache/repository/index.ts';
import type { BaseBranchCache } from '../../../util/cache/repository/types.ts';
import { checkGithubToken as ensureGithubToken } from '../../../util/check-token.ts';
import { clone } from '../../../util/clone.ts';
import { fingerprint } from '../../../util/fingerprint.ts';
import { detachUrlCredentials } from '../../../util/host-rules.ts';
import { coerceObject } from '../../../util/object.ts';
import {
  containsUrlCredentials,
  hasUrlCredentials,
} from '../../../util/url.ts';
import type { BranchConfig } from '../../types.ts';
import { generateFingerprintConfig } from '../extract/extract-fingerprint-config.ts';
import { extractAllDependencies } from '../extract/index.ts';
import { branchifyUpgrades } from '../updates/branchify.ts';
import { fetchUpdates } from './fetch.ts';
import { calculateLibYears } from './libyear.ts';
import { sortBranches } from './sort.ts';
import { Vulnerabilities } from './vulnerabilities.ts';
import type { WriteUpdateResult } from './write.ts';
import { writeUpdates } from './write.ts';

// Increment this if needing to cache bust ALL extract caches
export const EXTRACT_CACHE_REVISION = 1;

export interface ExtractResult {
  branches: BranchConfig[];
  branchList: string[];
  packageFiles: Record<string, PackageFile[]>;
}

export interface StatsResult {
  fileCount: number;
  depCount: number;
}

export interface Stats {
  managers: Record<string, StatsResult>;
  total: StatsResult;
}

// istanbul ignore next
function extractStats(
  packageFiles: Record<string, PackageFile[]>,
): Stats | null {
  if (!packageFiles) {
    return null;
  }
  const stats: Stats = {
    managers: {},
    total: {
      fileCount: 0,
      depCount: 0,
    },
  };
  for (const [manager, managerPackageFiles] of Object.entries(packageFiles)) {
    const fileCount = managerPackageFiles.length;
    let depCount = 0;
    for (const file of managerPackageFiles) {
      depCount += file.deps.length;
    }
    stats.managers[manager] = {
      fileCount,
      depCount,
    };
    stats.total.fileCount += fileCount;
    stats.total.depCount += depCount;
  }
  return stats;
}

export function isCacheExtractValid(
  baseBranchSha: string,
  configHash: string,
  cachedExtract?: BaseBranchCache,
): boolean {
  if (!cachedExtract) {
    return false;
  }

  if (!cachedExtract.revision) {
    logger.debug('Cached extract is missing revision, so cannot be used');
    return false;
  }

  if (cachedExtract.revision !== EXTRACT_CACHE_REVISION) {
    logger.debug(
      `Extract cache revision has changed (old=${cachedExtract.revision}, new=${EXTRACT_CACHE_REVISION})`,
    );
    return false;
  }

  if (!(cachedExtract.sha && cachedExtract.configHash)) {
    return false;
  }
  if (cachedExtract.sha !== baseBranchSha) {
    logger.debug(
      `Cached extract result cannot be used due to base branch SHA change (old=${cachedExtract.sha}, new=${baseBranchSha})`,
    );
    return false;
  }
  if (cachedExtract.configHash !== configHash) {
    logger.debug('Cached extract result cannot be used due to config change');
    return false;
  }
  if (!cachedExtract.extractionFingerprints) {
    logger.debug(
      'Cached extract is missing extractionFingerprints, so cannot be used',
    );
    return false;
  }
  const changedManagers = new Set();
  for (const [manager, fingerprint] of Object.entries(
    cachedExtract.extractionFingerprints,
  )) {
    if (fingerprint !== hashMap.get(manager)) {
      changedManagers.add(manager);
    }
  }
  if (changedManagers.size > 0) {
    logger.debug(
      { changedManagers: [...changedManagers] },
      'Manager fingerprint(s) have changed, extract cache cannot be reused',
    );
    return false;
  }
  if (containsUrlCredentials(cachedExtract.packageFiles)) {
    logger.debug('Cached extract has URLs with credentials, so cannot be used');
    return false;
  }
  logger.debug(
    `Cached extract for sha=${baseBranchSha} is valid and can be used`,
  );
  return true;
}

/**
 * Removes the `packageRules` which managers extracted from the package manager's own configuration from the package files of each manager whose config does not enable `minimumReleaseAgePackageManagerSync`.
 */
function dropExtractedPackageRules(
  config: RenovateConfig,
  packageFiles: Record<string, PackageFile[]>,
): void {
  for (const [manager, managerPackageFiles] of Object.entries(
    coerceObject(packageFiles),
  )) {
    if (!managerPackageFiles.some((file) => file.packageRules)) {
      continue;
    }
    if (getManagerConfig(config, manager).minimumReleaseAgePackageManagerSync) {
      continue;
    }
    for (const file of managerPackageFiles) {
      delete file.packageRules;
    }
  }
}

function isFileUrl(url: unknown): boolean {
  return isString(url) && url.startsWith('file://');
}

/**
 * Whether any package file or dependency has a `file://` registry URL.
 */
function hasFileRegistryUrl(
  packageFiles: Record<string, PackageFile[]>,
): boolean {
  return Object.values(coerceObject(packageFiles))
    .flat()
    .flatMap((file) => [file, ...file.deps])
    .some(({ registryUrls }) => coerceArray(registryUrls).some(isFileUrl));
}

/**
 * Whether the lookup reads `file://` registries from the working tree.
 */
function needsLookupCheckout(
  config: RenovateConfig,
  packageFiles: Record<string, PackageFile[]>,
): boolean {
  return (
    hasFileRegistryUrl(packageFiles) ||
    Object.values(coerceObject(config.customDatasources)).some((ds) =>
      isFileUrl(ds.defaultRegistryUrlTemplate),
    )
  );
}

export async function extract(
  config: RenovateConfig,
  overwriteCache = true,
): Promise<Record<string, PackageFile[]>> {
  logger.debug('extract()');
  const { baseBranch } = config;
  const baseBranchSha = await scm.getBranchCommit(baseBranch!);
  let packageFiles: Record<string, PackageFile[]>;
  const cache = getCache();
  cache.scan ??= {};
  const cachedExtract = cache.scan[baseBranch!];
  const configHash = instrument('fingerprint', () =>
    fingerprint(generateFingerprintConfig(config)),
  );
  if (
    overwriteCache &&
    isCacheExtractValid(baseBranchSha!, configHash, cachedExtract)
  ) {
    if (needsNpmrcFromDisk(cachedExtract.packageFiles)) {
      // a repository `.npmrc` with credentials is not cached, so it is read from the base branch again
      await instrument(
        'checkoutBranch',
        async () => await scm.checkoutBranch(baseBranch!),
      );
    }
    // the merged `npmrc` is not cached, so it is rebuilt from the cached repository `.npmrc` and the config
    packageFiles = await withNpmrc(clone(cachedExtract.packageFiles), config);
  } else {
    await instrument(
      'checkoutBranch',
      async () => await scm.checkoutBranch(baseBranch!),
    );
    const extractResult = await instrument(
      'extractAllDependencies',
      async () => (await extractAllDependencies(config)) || {},
    );
    packageFiles = extractResult.packageFiles;
    const { extractionFingerprints } = extractResult;
    // before caching, as the host rules for the credentials are registered for this run only, and the cache keeps copies of the package files
    const registryUrlsHadCredentials =
      detachRegistryUrlCredentials(packageFiles);
    // the merged `npmrc` carries the configured one, which may hold credentials
    const cachedPackageFiles = overwriteCache
      ? withoutNpmrc(packageFiles)
      : undefined;
    // the registry URLs held their credentials before they were detached, the other strings are checked on what would be cached
    function hasCredentials(): boolean {
      return (
        registryUrlsHadCredentials || containsUrlCredentials(cachedPackageFiles)
      );
    }
    const hasUrlCredentials = overwriteCache && hasCredentials();

    if (hasUrlCredentials) {
      logger.once.warn(
        { baseBranch },
        'The package files contain URLs with credentials, so the extract result is not cached: configure the credentials through hostRules instead',
      );
      delete cache.scan[baseBranch!];
    } else if (cachedPackageFiles) {
      // TODO: fix types (#22198)
      cache.scan[baseBranch!] = {
        revision: EXTRACT_CACHE_REVISION,
        sha: baseBranchSha!,
        configHash,
        extractionFingerprints,
        // a deep copy, as `withoutNpmrc()` copies the package files shallowly and the lookup adds its results to the deps
        packageFiles: clone(cachedPackageFiles),
      };
    }

    // Clean up cached branch extracts
    const baseBranches = isNonEmptyArray(config.baseBranches)
      ? config.baseBranches
      : [baseBranch];
    Object.keys(cache.scan).forEach((branchName) => {
      if (!baseBranches.includes(branchName)) {
        delete cache.scan![branchName];
      }
    });
  }
  // after caching, so that the cache keeps the rules for when the flag is enabled
  dropExtractedPackageRules(config, packageFiles);
  const stats = extractStats(packageFiles);
  logger.info(
    { baseBranch: config.baseBranch, stats },
    `Dependency extraction complete`,
  );
  logger.trace({ config: packageFiles }, 'packageFiles');
  ensureGithubToken(packageFiles);
  return packageFiles;
}

/**
 * Returns the host types the known datasources among `datasources` request with, such as `custom` for `custom.<name>`.
 */
function datasourceHostTypes(datasources: (string | undefined)[]): string[] {
  const hostTypes = datasources
    .filter(isTruthy)
    .map((datasource) => getDatasourceHostType(datasource))
    .filter(isTruthy);
  return [...new Set(hostTypes)];
}

/**
 * Returns the datasources of `deps` which support custom registry URLs for their package.
 */
function customRegistryDatasources(
  deps: Pick<
    PackageFile['deps'][number],
    'datasource' | 'packageName' | 'depName'
  >[],
): string[] {
  return deps
    .filter(({ datasource, packageName, depName }) =>
      getDatasourceFor(datasource ?? '')?.supportsCustomRegistry(
        packageName ?? depName ?? '',
      ),
    )
    .map(({ datasource }) => datasource!);
}

/**
 * Moves the credentials of every extracted registry URL into host rules for the current run, for the datasources which support custom registry URLs; the URLs of other datasources lose their credentials.
 *
 * @returns whether a registry URL of a datasource which supports custom registry URLs held credentials according to `hasUrlCredentials()`
 */
function detachRegistryUrlCredentials(
  packageFiles: Record<string, PackageFile[]>,
): boolean {
  let hadCredentials = false;

  function detach(url: string, hostTypes: string[]): string {
    // managers may yield non-string entries despite the type
    if (!isString(url)) {
      return url;
    }
    hadCredentials ||= hostTypes.length > 0 && hasUrlCredentials(url);
    return detachUrlCredentials(url, hostTypes);
  }

  // `extractAllDependencies` may have yielded nothing
  for (const files of Object.values(coerceObject(packageFiles))) {
    for (const file of files) {
      // the URLs of a package file are requested with the datasources of its dependencies
      const hostTypes = datasourceHostTypes(
        customRegistryDatasources([
          { datasource: file.datasource },
          ...file.deps,
        ]),
      );
      // absent fields stay absent, so they don't override configured ones
      if (isArray(file.registryUrls)) {
        file.registryUrls = file.registryUrls.map((url) =>
          detach(url, hostTypes),
        );
      }
      if (isArray(file.additionalRegistryUrls)) {
        file.additionalRegistryUrls = file.additionalRegistryUrls.map((url) =>
          detach(url, hostTypes),
        );
      }
      for (const dep of file.deps) {
        if (isArray(dep.registryUrls)) {
          dep.registryUrls = dep.registryUrls.map((url) =>
            detach(url, datasourceHostTypes(customRegistryDatasources([dep]))),
          );
        }
      }
    }
  }
  return hadCredentials;
}

async function fetchVulnerabilities(
  config: RenovateConfig,
  packageFiles: Record<string, PackageFile[]>,
): Promise<void> {
  if (config.osvVulnerabilityAlerts) {
    logger.debug('fetchVulnerabilities() - osvVulnerabilityAlerts=true');
    try {
      const vulnerabilities = await Vulnerabilities.create();
      await vulnerabilities.appendVulnerabilityPackageRules(
        config,
        packageFiles,
      );
    } catch (err) {
      logger.warn({ err }, 'Unable to read vulnerability information');
    }
  }
}

export async function lookup(
  config: RenovateConfig,
  packageFiles: Record<string, PackageFile[]>,
): Promise<ExtractResult> {
  if (needsLookupCheckout(config, packageFiles)) {
    // a cached extract skips the checkout, and with multiple base branches the last extracted one is checked out
    await instrument(
      'checkoutBranch',
      async () => await scm.checkoutBranch(config.baseBranch!),
    );
  }
  await fetchVulnerabilities(config, packageFiles);
  await fetchUpdates(config, packageFiles);
  // call this twice, as the second time, the updates will be availalbe for malicious package checks
  // TODO: this will be refactored as part of #42423
  await fetchVulnerabilities(config, packageFiles);
  memCache.cleanDatasourceKeys();
  calculateLibYears(config, packageFiles);
  const { branches, branchList } = await branchifyUpgrades(
    config,
    packageFiles,
  );
  reportMaliciousSkippedDependencies(packageFiles);
  logger.debug(
    { baseBranch: config.baseBranch, config: packageFiles },
    'packageFiles with updates',
  );
  sortBranches(branches);
  return { branches, branchList, packageFiles };
}

export function reportMaliciousSkippedDependencies(
  allPackageFiles: Record<string, PackageFile[]>,
): void {
  if (allPackageFiles === undefined) {
    return;
  }

  for (const [manager, packageFiles] of Object.entries(allPackageFiles)) {
    for (const packageFile of packageFiles) {
      for (const dep of packageFile.deps) {
        if (dep.skipReason === 'malicious-version-in-use') {
          logger.warn(
            {
              packageFile: packageFile.packageFile,
              depName: dep.depName,
              packageName: dep.packageName,
              manager: manager,
              datasource: dep.datasource,
            },
            'Dependency is currently using a malicious version',
          );

          // and make sure that it then gets updates proposed in the update phase
          delete dep.skipReason;
          delete dep.skipStage;
        } else if (dep.skipReason === 'malicious-update-proposed') {
          const newVersions = dep.updates
            ?.map((u) => u.newVersion ?? u.newValue)
            .filter(isNotNullOrUndefined);
          logger.warn(
            {
              packageFile: packageFile.packageFile,
              depName: dep.depName,
              packageName: dep.packageName,
              manager: manager,
              datasource: dep.datasource,
              newVersions,
            },
            'Dependency has update(s) proposed which would update you to a malicious version - skipping',
          );
        }
      }
    }
  }
}

export function update(
  config: RenovateConfig,
  branches: BranchConfig[],
): Promise<WriteUpdateResult> {
  return writeUpdates(config, branches);
}
