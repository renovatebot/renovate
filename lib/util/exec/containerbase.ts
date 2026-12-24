import {
  type ToolMetadata,
  isContainerbase,
  tools,
} from '@renovatebot/base-image';
import { isString } from '@sindresorhus/is';
import { quote } from 'shlex';
import { GlobalConfig } from '../../config/global.ts';
import { logger } from '../../logger/index.ts';
import type { ReleaseResult } from '../../modules/datasource/index.ts';
import type { VersioningApi } from '../../modules/versioning/types.ts';
import { coerceArray } from '../array.ts';
import * as memCache from '../cache/memory/index.ts';
import { buildCacheKey } from '../cache/package/key.ts';
import { regEx } from '../regex.ts';
import {
  type ConstraintName,
  type Opt,
  type ToolConfig,
  type ToolConstraint,
  type ToolName,
  isToolName,
} from './types.ts';

/**
 * A subset of Containerbase tools that are supported by Renovate to look up version numbers for.
 */
export const allToolConfig: Partial<Record<ToolName, ToolConfig>> = {
  apm: {
    datasource: 'github-releases',
    packageName: 'microsoft/apm',
    versioning: 'semver',
    extractVersion: '^v(?<version>.*)$',
  },
  bazelisk: {
    datasource: 'github-releases',
    packageName: 'bazelbuild/bazelisk',
    versioning: 'semver',
  },
  bun: {
    datasource: 'github-releases',
    packageName: 'oven-sh/bun',
    extractVersion: '^bun-v(?<version>.*)$',
    versioning: 'npm',
  },
  bundler: {
    datasource: 'rubygems',
    packageName: 'bundler',
    versioning: 'ruby',
  },
  cocoapods: {
    datasource: 'rubygems',
    packageName: 'cocoapods',
    versioning: 'ruby',
  },
  composer: {
    datasource: 'github-releases',
    packageName: 'containerbase/composer-prebuild',
    versioning: 'composer',
  },
  conan: {
    datasource: 'pypi',
    packageName: 'conan',
    versioning: 'pep440',
  },
  copier: {
    datasource: 'pypi',
    packageName: 'copier',
    versioning: 'pep440',
  },
  corepack: {
    datasource: 'npm',
    packageName: 'corepack',
    versioning: 'npm',
  },
  deno: {
    datasource: 'github-releases',
    packageName: 'denoland/deno',
    versioning: 'deno',
  },
  devbox: {
    datasource: 'github-releases',
    packageName: 'jetify-com/devbox',
    versioning: 'semver',
  },
  dotnet: {
    datasource: 'dotnet-version',
    packageName: 'dotnet-sdk',
    versioning: 'semver',
  },
  erlang: {
    datasource: 'github-releases',
    packageName: 'containerbase/erlang-prebuild',
    versioning: 'semver-extended',
  },
  elixir: {
    datasource: 'github-releases',
    packageName: 'elixir-lang/elixir',
    versioning: 'semver-extended',
  },
  flux: {
    datasource: 'github-releases',
    packageName: 'fluxcd/flux2',
    versioning: 'semver',
  },
  gh: {
    datasource: 'github-releases',
    packageName: 'cli/cli',
    versioning: 'semver',
  },
  gleam: {
    datasource: 'github-releases',
    packageName: 'gleam-lang/gleam',
    versioning: 'semver',
  },
  golang: {
    datasource: 'github-releases',
    packageName: 'containerbase/golang-prebuild',
    versioning: 'npm',
  },
  gradle: {
    datasource: 'gradle-version',
    packageName: 'gradle',
    versioning: 'gradle',
  },
  hashin: {
    datasource: 'pypi',
    packageName: 'hashin',
    versioning: 'pep440',
  },
  helm: {
    datasource: 'github-releases',
    packageName: 'helm/helm',
    versioning: 'semver',
  },
  helmfile: {
    datasource: 'github-releases',
    packageName: 'helmfile/helmfile',
    versioning: 'semver',
  },
  java: {
    datasource: 'java-version',
    packageName: 'java?system=true',
    versioning: 'npm',
  },
  jb: {
    datasource: 'github-releases',
    packageName: 'containerbase/jb-prebuild',
    versioning: 'semver-extended',
  },
  julia: {
    datasource: 'github-releases',
    packageName: 'JuliaLang/julia',
    extractVersion: '^v(?<version>.+)$',
    versioning: 'julia',
  },
  kustomize: {
    datasource: 'github-releases',
    packageName: 'kubernetes-sigs/kustomize',
    extractVersion: '^kustomize/v(?<version>.*)$',
    versioning: 'semver',
  },
  maven: {
    datasource: 'github-releases',
    packageName: 'containerbase/maven-prebuild',
    versioning: 'maven',
  },
  mise: {
    datasource: 'github-releases',
    packageName: 'jdx/mise',
    versioning: 'npm',
  },
  nix: {
    datasource: 'github-releases',
    packageName: 'containerbase/nix-prebuild',
    versioning: 'semver',
  },
  node: {
    datasource: 'github-releases',
    packageName: 'containerbase/node-prebuild',
    versioning: 'node',
  },
  npm: {
    datasource: 'npm',
    packageName: 'npm',
    versioning: 'npm',
  },
  paket: {
    datasource: 'nuget',
    packageName: 'paket',
    versioning: 'paket',
  },
  pdm: {
    datasource: 'github-releases',
    packageName: 'pdm-project/pdm',
    versioning: 'semver',
  },
  php: {
    datasource: 'github-releases',
    packageName: 'containerbase/php-prebuild',
    versioning: 'composer',
  },
  'pip-tools': {
    datasource: 'pypi',
    packageName: 'pip-tools',
    versioning: 'pep440',
  },
  pipenv: {
    datasource: 'pypi',
    packageName: 'pipenv',
    versioning: 'pep440',
  },
  pnpm: {
    datasource: 'npm',
    packageName: 'pnpm',
    versioning: 'npm',
  },
  pixi: {
    datasource: 'github-releases',
    packageName: 'prefix-dev/pixi',
    versioning: 'conda',
    extractVersion: '^v(?<version>.*)$',
  },
  poetry: {
    datasource: 'pypi',
    packageName: 'poetry',
    versioning: 'pep440',
  },
  python: {
    datasource: 'github-releases',
    packageName: 'containerbase/python-prebuild',
    versioning: 'python',
  },
  renovate: {
    datasource: 'npm',
    packageName: 'renovate',
    versioning: 'npm',
  },
  ruby: {
    datasource: 'github-releases',
    packageName: 'containerbase/ruby-prebuild',
    versioning: 'ruby',
  },
  rust: {
    datasource: 'rust-version',
    packageName: 'rust',
    versioning: 'rust-release-channel',
  },
  subrosa: {
    datasource: 'github-releases',
    packageName: 'rebasedinc/subrosa',
    extractVersion: '^subrosa-v(?<version>.+)$',
    versioning: 'semver',
  },
  uv: {
    datasource: 'pypi',
    packageName: 'uv',
    versioning: 'pep440',
  },
  yarn: {
    datasource: 'npm',
    packageName: 'yarn',
    versioning: 'npm',
  },
  'yarn-slim': {
    datasource: 'npm',
    packageName: 'yarn',
    versioning: 'npm',
  },
  dart: {
    datasource: 'dart-version',
    packageName: 'dart',
    versioning: 'npm',
  },
  flutter: {
    datasource: 'github-releases',
    packageName: 'containerbase/flutter-prebuild',
    versioning: 'npm',
  },
  vendir: {
    datasource: 'github-releases',
    packageName: 'carvel-dev/vendir',
    versioning: 'semver',
  },
} as const;

/**
 * All Containerbase `tool`s that Renovate supports configuring the version of.
 */
export function getSupportedToolNames(): readonly ToolName[] {
  return Object.keys(allToolConfig) as readonly ToolName[];
}

let _getPkgReleases: Promise<
  typeof import('../../modules/datasource/index.ts')
> | null = null;

async function getPkgReleases(
  toolConfig: ToolConfig,
  resolvedTools: Partial<Record<ConstraintName, string>> = {},
): Promise<ReleaseResult | null> {
  _getPkgReleases ??= import('../../modules/datasource/index.ts');
  const { getPkgReleases } = await _getPkgReleases;
  if (Object.keys(resolvedTools).length) {
    // drop releases whose runtime constraints (e.g. `engines.node`) exclude the runtime versions we install
    const compatible = await getPkgReleases({
      ...toolConfig,
      constraintsFiltering: 'strict',
      constraints: { ...resolvedTools },
    });
    if (compatible?.releases.length) {
      return compatible;
    }
    logger.debug(
      { toolConfig, resolvedTools },
      'No tool releases compatible with resolved tools - ignoring their constraints',
    );
  }
  return getPkgReleases(toolConfig);
}

export function getToolConfig(toolName: ToolName): ToolConfig | undefined {
  return allToolConfig[toolName];
}

export function supportsDynamicInstall(toolName: ToolName): boolean {
  return !!allToolConfig[toolName];
}

export function isDynamicInstall(
  toolConstraints?: Opt<ToolConstraint[]>,
): boolean {
  if (GlobalConfig.get('binarySource') !== 'install') {
    return false;
  }
  if (!isContainerbase()) {
    logger.debug('Falling back to binarySource=global');
    return false;
  }
  return (
    !toolConstraints ||
    toolConstraints.every((toolConstraint) =>
      supportsDynamicInstall(toolConstraint.toolName),
    )
  );
}

function isStable(
  version: string,
  versioningApi: VersioningApi,
  latest?: string,
): boolean {
  if (!versioningApi.isStable(version)) {
    return false;
  }
  if (isString(latest) && versioningApi.isGreaterThan(version, latest)) {
    return false;
  }
  return true;
}

export async function resolveConstraint(
  toolConstraint: ToolConstraint,
  resolvedTools: Partial<Record<ConstraintName, string>> = {},
): Promise<string> {
  const { toolName } = toolConstraint;
  const toolConfig = allToolConfig[toolName];
  if (!toolConfig) {
    throw new Error(`Invalid tool to install: ${toolName}`);
  }

  const { get: getVersioning } =
    await import('../../modules/versioning/index.ts');
  const versioning = getVersioning(toolConfig.versioning);
  let constraint = toolConstraint.constraint;
  if (constraint) {
    if (versioning.isValid(constraint)) {
      if (versioning.isSingleVersion(constraint)) {
        return constraint.replace(regEx(/^=+/), '').trim();
      }
    } else {
      logger.warn(
        { toolName, constraint, versioning: toolConfig.versioning },
        'Invalid tool constraint',
      );
      constraint = undefined;
    }
  }

  const pkgReleases = await getPkgReleases(toolConfig, resolvedTools);
  const releases = coerceArray(pkgReleases?.releases);

  if (!releases?.length) {
    logger.warn({ toolConfig }, 'No tool releases found.');
    throw new Error('No tool releases found.');
  }

  const matchingReleases = releases.filter(
    (r) => !constraint || versioning.matches(r.version, constraint),
  );

  const stableMatchingVersion = matchingReleases
    .filter((r) => isStable(r.version, versioning, pkgReleases?.tags?.latest))
    .pop()?.version;
  if (stableMatchingVersion) {
    logger.debug(
      { toolName, constraint, resolvedVersion: stableMatchingVersion },
      'Resolved stable matching version',
    );
    return stableMatchingVersion;
  }

  const unstableMatchingVersion = matchingReleases.pop()?.version;
  if (unstableMatchingVersion) {
    logger.debug(
      { toolName, constraint, resolvedVersion: unstableMatchingVersion },
      'Resolved unstable matching version',
    );
    return unstableMatchingVersion;
  }

  const stableVersion = releases
    .filter((r) => isStable(r.version, versioning, pkgReleases?.tags?.latest))
    .pop()?.version;
  if (stableVersion) {
    logger.warn(
      { toolName, constraint, stableVersion },
      'No matching tool versions found for constraint - using latest stable version',
    );
  }

  const highestVersion = releases.pop()!.version;
  logger.warn(
    { toolName, constraint, highestVersion },
    'No matching or stable tool versions found - using an unstable version',
  );
  return highestVersion;
}

// Docker execs run in a fresh `--rm` container each time, so `memoize` must
// stay false there - only the persistent-host (binarySource=install) path
// can safely skip a tool whose requested version is already active.
// `install-tool` also activates the version it installs, so the memo tracks
// the active version per tool, not every installed version.
export async function generateInstallCommands(
  toolConstraints: Opt<ToolConstraint[]>,
  memoize = false,
): Promise<string[]> {
  const installCommands: string[] = [];
  if (toolConstraints?.length) {
    // Parents are listed before their tools (e.g. node before npm),
    // so a tool is matched against its parent's already resolved version.
    const resolvedTools: Partial<Record<ToolName, string>> = {};
    const resolvedConstraints: { toolName: ToolName; toolVersion: string }[] =
      [];
    for (const toolConstraint of toolConstraints) {
      const { toolName } = toolConstraint;
      const { parent }: ToolMetadata = tools[toolName];
      const parentConstraint: Partial<Record<ConstraintName, string>> = {};
      if (isToolName(parent) && resolvedTools[parent]) {
        parentConstraint[parent] = resolvedTools[parent];
      }
      const toolVersion = await resolveConstraint(
        toolConstraint,
        parentConstraint,
      );
      resolvedTools[toolName] = toolVersion;
      resolvedConstraints.push({ toolName, toolVersion });
    }
    for (const { toolName, toolVersion } of resolvedConstraints) {
      if (memoize) {
        const { parent }: ToolMetadata = tools[toolName];
        const cacheKey = buildCacheKey('containerbase-active', toolName);
        // a tool with a parent is installed per active parent version (e.g. one virtualenv per python version)
        const parentActive = isToolName(parent)
          ? memCache.get<string | undefined>(
              buildCacheKey('containerbase-active', parent),
            )
          : undefined;
        const active = parentActive
          ? `${toolVersion}@${parent}:${parentActive}`
          : toolVersion;
        if (memCache.get<string | undefined>(cacheKey) === active) {
          continue;
        }
        memCache.set(cacheKey, active);
      }
      const installCommand = `install-tool ${toolName} ${quote(toolVersion)}`;
      installCommands.push(installCommand);
    }
  }
  return installCommands;
}

export function invalidateActiveTools(
  toolConstraints: Opt<ToolConstraint[]>,
): void {
  for (const { toolName } of coerceArray(toolConstraints)) {
    memCache.set(buildCacheKey('containerbase-active', toolName), undefined);
  }
}
