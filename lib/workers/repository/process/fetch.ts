// TODO #22198
import { isNonEmptyArray, isNonEmptyString } from '@sindresorhus/is';
import {
  applyDatasourceDefaultConfig,
  getManagerConfig,
  mergeChildConfig,
} from '../../../config/index.ts';
import type { RenovateConfig } from '../../../config/types.ts';
import { instrument } from '../../../instrumentation/index.ts';
import { logger } from '../../../logger/index.ts';
import { getDefaultVersioning } from '../../../modules/datasource/common.ts';
import type {
  PackageDependency,
  PackageFile,
  PackageFileContent,
} from '../../../modules/manager/types.ts';
import { ExternalHostError } from '../../../types/errors/external-host-error.ts';
import { clone } from '../../../util/clone.ts';
import { applyPackageRules } from '../../../util/package-rules/index.ts';
import * as p from '../../../util/promises.ts';
import { Result } from '../../../util/result.ts';
import { LookupStats } from '../../../util/stats.ts';
import { withoutUrlCredentials } from '../../../util/url.ts';
import { PackageFiles } from '../package-files.ts';
import { lookupUpdates } from './lookup/index.ts';
import type { LookupUpdateConfig, UpdateResult } from './lookup/types.ts';

type LookedUpDependency = PackageDependency &
  Pick<UpdateResult, 'registryUrl' | 'effectiveDatasource'>;
type LookupResult = Result<LookedUpDependency>;

/**
 * Merge the constraints which a manager extracted into `target`, without ever letting them override a value which was configured.
 *
 * `overrides` holds the values which must win over the extracted ones: the repository config for a package file, the package file config for a dependency. They cannot be read from `target`, because `mergeChildConfig()` has already merged `constraintsVersioning` from `extracted` into it, the other way round.
 */
function mergeExtractedConstraints(
  target: RenovateConfig,
  extracted: Pick<
    PackageFileContent,
    'extractedConstraints' | 'constraintsVersioning'
  >,
  overrides: Pick<RenovateConfig, 'constraints' | 'constraintsVersioning'>,
): void {
  if (extracted.extractedConstraints) {
    target.constraints = {
      ...extracted.extractedConstraints,
      ...overrides.constraints,
    };
  }
  const constraintsVersioning = {
    ...extracted.constraintsVersioning,
    ...overrides.constraintsVersioning,
  };
  if (Object.keys(constraintsVersioning).length > 0) {
    target.constraintsVersioning = constraintsVersioning;
  }
}

async function lookup(
  packageFileConfig: RenovateConfig & PackageFile,
  indep: PackageDependency,
  exactVersion?: string,
): Promise<LookupResult> {
  const dep: LookedUpDependency = clone(indep);

  dep.updates = [];
  if (exactVersion !== undefined) {
    delete dep.registryUrl;
    delete dep.effectiveDatasource;
  }

  // `unknown-registry` says the manager could not work out where to look, which
  // `applyPackageRules()` clears when config supplies a registry. Such a dep has
  // to reach the rules to be given one, so it is dropped afterwards rather than
  // here - unless its manager already gave it a registry it could not use.
  const mayBeGivenARegistry =
    dep.skipReason === 'unknown-registry' && !isNonEmptyArray(dep.registryUrls);

  // A `lockfile-only` dependency is skipped for routine updates, because it is
  // not declared anywhere for an update to change. A vulnerability fix still
  // has to be able to reach it.
  // Whether an alert matches is not known until the package rules have been
  // applied, so the dependency passes through to them, and is skipped again
  // below if none did.
  const mayBeAVulnerabilityAlert = dep.skipReason === 'lockfile-only';

  if (dep.skipReason && !mayBeGivenARegistry && !mayBeAVulnerabilityAlert) {
    return Result.ok(dep);
  }

  if (!isNonEmptyString(dep.packageName)) {
    dep.skipReason = 'invalid-name';
    return Result.ok(dep);
  }

  if (dep.isInternal && !packageFileConfig.updateInternalDeps) {
    dep.skipReason = 'internal-package';
    return Result.ok(dep);
  }

  const { depName } = dep;
  // TODO: fix types
  let depConfig = mergeChildConfig(packageFileConfig, dep);
  mergeExtractedConstraints(depConfig, dep, packageFileConfig);
  depConfig = applyDatasourceDefaultConfig(depConfig);
  depConfig.versioning ??= getDefaultVersioning(depConfig.datasource);
  depConfig = await applyPackageRules(depConfig, 'pre-lookup');

  if (mayBeGivenARegistry) {
    if (depConfig.skipReason === 'unknown-registry') {
      logger.debug(
        `Dependency: ${depName!}, has no registry to be looked up in - set registryUrls to say which one to use`,
      );
      return Result.ok(dep);
    }

    delete dep.skipReason;
    delete dep.skipStage;
  }

  if (mayBeAVulnerabilityAlert) {
    if (!depConfig.isVulnerabilityAlert) {
      return Result.ok(dep);
    }

    logger.debug(
      `Dependency: ${depName!}, is only in a lock file, but a vulnerability alert matches it - looking it up`,
    );
    delete dep.skipReason;
    delete dep.skipStage;
  }

  if (depConfig.ignoreDeps!.includes(depName!)) {
    // TODO: fix types (#22198)
    logger.debug(`Dependency: ${depName!}, is ignored`);
    dep.skipReason = 'ignored';
    return Result.ok(dep);
  }

  // A manager may disable a dependency by default, but a vulnerability fix
  // still goes through - unless a package rule disabled it as well
  if (
    depConfig.enabled === false &&
    dep.enabled === false &&
    depConfig.isVulnerabilityAlert &&
    depConfig.skipReason !== 'package-rules'
  ) {
    logger.debug(
      `Dependency: ${depName!}, is disabled by default, but has a vulnerability alert`,
    );
    depConfig.enabled = true;
    dep.enabled = true;
  }

  if (depConfig.enabled === false) {
    logger.debug(`Dependency: ${depName!}, is disabled`);
    dep.skipReason = 'disabled';
    return Result.ok(dep);
  }

  if (!depConfig.datasource) {
    return Result.ok(dep);
  }

  const substitutedLookup =
    depConfig.datasource !== dep.datasource ||
    depConfig.packageName !== dep.packageName ||
    depConfig.depName !== dep.depName ||
    isNonEmptyString(depConfig.extractVersion) ||
    isNonEmptyString(depConfig.versionCompatibility) ||
    depConfig.registryStrategy === 'merge';
  if (exactVersion !== undefined && substitutedLookup) {
    return Result.ok(dep);
  }

  return LookupStats.wrap(depConfig.datasource, async () => {
    const { packageFile, manager } = packageFileConfig;
    const lookupConfig = depConfig as LookupUpdateConfig;
    const releases =
      exactVersion === undefined
        ? lookupUpdates(lookupConfig)
        : lookupUpdates(lookupConfig, exactVersion);
    return await Result.wrap(releases)
      .onValue((dep) => {
        logger.trace(
          { dep, packageFile, manager },
          'Dependency lookup success',
        );
      })
      .onError((err) => {
        logger.trace(
          { err, depName, packageFile, manager },
          'Dependency lookup error',
        );
      })
      .catch((err): Result<UpdateResult> => {
        if (!(err instanceof ExternalHostError)) {
          return Result.err(err);
        }
        if (
          packageFileConfig.repoIsOnboarded === true &&
          !err.onlyThisDependencyAffected
        ) {
          return Result.err(err);
        }

        const cause = err.err;
        return Result.ok({
          updates: [],
          ...(err.onlyThisDependencyAffected && { lookupFailed: true }),
          warnings: [
            {
              topic: 'Lookup Error',
              message: withoutUrlCredentials(`${depName}: ${cause.message}`),
            },
          ],
        });
      })
      .transform((upd): LookedUpDependency => Object.assign(dep, upd));
  });
}

function getPackageFileConfig(
  config: RenovateConfig,
  managerConfig: RenovateConfig,
  file: PackageFile,
): RenovateConfig & PackageFile {
  const fileConfig = mergeChildConfig(managerConfig, file);
  mergeExtractedConstraints(fileConfig, file, config);
  return fileConfig;
}

export async function fetchExactUpdate(
  config: RenovateConfig,
  manager: string,
  file: PackageFile,
  dep: PackageDependency,
  exactVersion: string,
): Promise<LookedUpDependency> {
  const managerConfig = getManagerConfig(config, manager);
  const fileConfig = getPackageFileConfig(config, managerConfig, file);
  return (await lookup(fileConfig, dep, exactVersion)).unwrapOrThrow();
}

async function fetchManagerPackagerFileUpdates(
  config: RenovateConfig,
  managerConfig: RenovateConfig,
  pFile: PackageFile,
): Promise<void> {
  const { packageFile } = pFile;
  const packageFileConfig = getPackageFileConfig(config, managerConfig, pFile);
  const { manager } = packageFileConfig;
  const queue = pFile.deps.map(
    (dep) => async (): Promise<PackageDependency> => {
      const updates = await lookup(packageFileConfig, dep);
      return updates.unwrapOrThrow();
    },
  );
  logger.trace(
    { manager, packageFile, queueLength: queue.length },
    'fetchManagerPackagerFileUpdates starting with concurrency',
  );

  pFile.deps = await p.all(queue);
  logger.trace(
    { manager, packageFile },
    'fetchManagerPackagerFileUpdates finished',
  );
}

async function fetchManagerUpdates(
  config: RenovateConfig,
  packageFiles: Record<string, PackageFile[]>,
  manager: string,
): Promise<void> {
  const managerConfig = getManagerConfig(config, manager);
  const queue = packageFiles[manager].map(
    (pFile) => (): Promise<void> =>
      fetchManagerPackagerFileUpdates(config, managerConfig, pFile),
  );
  logger.trace(
    { manager, queueLength: queue.length },
    'fetchManagerUpdates starting',
  );
  await p.all(queue);
  logger.trace({ manager }, 'fetchManagerUpdates finished');
}

export async function fetchUpdates(
  config: RenovateConfig,
  packageFiles: Record<string, PackageFile[]>,
): Promise<void> {
  const managers = Object.keys(packageFiles);
  const allManagerJobs = managers.map((manager) =>
    instrument(manager, () =>
      fetchManagerUpdates(config, packageFiles, manager),
    ),
  );
  await Promise.all(allManagerJobs);
  PackageFiles.add(config.baseBranch!, { ...packageFiles });
  logger.debug(
    { baseBranch: config.baseBranch },
    'Package releases lookups complete',
  );
}
