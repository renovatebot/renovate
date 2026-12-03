import { logger } from '../../../../logger/index.ts';
import { detectPlatform } from '../../../../util/common.ts';
import { regEx } from '../../../../util/regex.ts';
import { parseUrl } from '../../../../util/url.ts';
import type { PackageDependency, PackageFileContent } from '../../types.ts';
import type { PkgbuildManagerData, SourceData } from '../types.ts';
import { parseCPANUrl } from './cpan.ts';
import { parseForgejoUrl } from './forgejo.ts';
import { parseGenericGitUrl } from './generic-git.ts';
import { parseGiteaUrl } from './gitea.ts';
import { parseGitHubUrl } from './github.ts';
import { parseGitLabUrl } from './gitlab.ts';
import { parseNpmUrl } from './npm.ts';
import { parsePyPIUrl } from './pypi.ts';
import { extractPkgver, extractSource, extractVariables } from './utils.ts';

/**
 * Parse source URL to extract repository information from various sources
 */
function parseSourceUrl(expandedUrl: string): SourceData | null {
  try {
    const parsedUrl = parseUrl(expandedUrl);
    if (!parsedUrl) {
      return null;
    }
    const { hostname } = parsedUrl;

    // Use detectPlatform for git forges (GitHub, GitLab, Gitea, Forgejo/Codeberg)
    const platform = detectPlatform(expandedUrl);
    switch (platform) {
      case 'github':
        return parseGitHubUrl(parsedUrl, expandedUrl);
      case 'gitlab':
        return parseGitLabUrl(parsedUrl, expandedUrl);
      case 'gitea': {
        const result = parseGiteaUrl(parsedUrl, expandedUrl);
        if (result) {
          return result;
        }
        break;
      }
      case 'forgejo': {
        const result = parseForgejoUrl(parsedUrl, expandedUrl);
        if (result) {
          return result;
        }
        break;
      }
    }

    // PyPI detection
    if (
      hostname === 'files.pythonhosted.org' ||
      hostname === 'pypi.org' ||
      hostname === 'pypi.python.org'
    ) {
      return parsePyPIUrl(parsedUrl, expandedUrl);
    }

    // npm detection
    if (
      hostname === 'registry.npmjs.org' ||
      hostname === 'registry.npmjs.com'
    ) {
      return parseNpmUrl(parsedUrl, expandedUrl);
    }

    // CPAN detection
    if (hostname === 'cpan.metacpan.org') {
      return parseCPANUrl(parsedUrl, expandedUrl);
    }

    // Generic Git repository archive URL
    if (parsedUrl.pathname.includes('/archive/')) {
      return parseGenericGitUrl(parsedUrl, expandedUrl);
    }

    return null;
  } catch {
    // v8 ignore next -- defensive guard: parseUrl returns null and parser helpers never throw
    return null;
  }
}

export function extractPackageFile(
  content: string,
): PackageFileContent<PkgbuildManagerData> | null {
  logger.trace('pkgbuild.extractPackageFile()');

  const pkgver = extractPkgver(content);
  if (!pkgver) {
    logger.debug('No pkgver found in PKGBUILD');
    return null;
  }

  const sourceUrl = extractSource(content);
  if (!sourceUrl) {
    logger.debug('No source URL found in PKGBUILD');
    return null;
  }

  const sourceData = parseSourceUrl(sourceUrl);
  if (!sourceData) {
    logger.debug('Unable to parse source URL or unsupported source');
    return null;
  }

  // Tags may carry a prefix (`v1.0.0`, `openssl-4.1.0`, `n9.1.0`) that is not part of pkgver
  const { version } = sourceData;
  if (!version?.endsWith(pkgver)) {
    logger.debug(
      { pkgver, version },
      'Source version does not end with pkgver - skipping',
    );
    return null;
  }
  const versionPrefix = version.slice(0, -pkgver.length);

  // Find all underscore-prefixed variables whose value matches pkgver
  // These are version aliases (e.g., _pkgver, _basever) that need updating
  const vars = extractVariables(content);
  const versionVariables: string[] = [];
  for (const [name, value] of vars) {
    if (name.startsWith('_') && value === pkgver) {
      versionVariables.push(name);
    }
  }
  if (versionVariables.length > 0) {
    logger.debug({ versionVariables }, 'Found version-aliasing variables');
  }

  const dep: PackageDependency<PkgbuildManagerData> = {
    depName: sourceData.packageName ?? `${sourceData.owner}/${sourceData.repo}`,
    currentValue: pkgver,
    datasource: sourceData.datasource,
    managerData: {
      pkgver,
      versionVariables,
    },
  };

  if (versionPrefix) {
    const escapedPrefix = versionPrefix.replace(
      regEx(/[.*+?^${}()|[\]\\]/g),
      '\\$&',
    );
    dep.extractVersion = `^${escapedPrefix}(?<version>.+)$`;
  }

  if (sourceData.registryUrl) {
    dep.registryUrls = [sourceData.registryUrl];
  }

  return { deps: [dep] };
}
