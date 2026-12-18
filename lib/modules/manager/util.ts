import { type ToolMetadata, tools } from '@renovatebot/base-image';
import { isNonEmptyString } from '@sindresorhus/is';
import semver from 'semver';
import { GlobalConfig } from '../../config/global.ts';
import { logger } from '../../logger/index.ts';
import type { MaybePromise } from '../../types/index.ts';
import { detectPlatform } from '../../util/common.ts';
import {
  getToolConfig,
  isDynamicInstall,
  resolveConstraint,
} from '../../util/exec/containerbase.ts';
import type { ExecError } from '../../util/exec/exec-error.ts';
import { type ConstraintName, isToolName } from '../../util/exec/types.ts';
import {
  deleteLocalFile,
  getParentDir,
  readLocalFile,
  writeLocalFile,
} from '../../util/fs/index.ts';
import type { FileChange } from '../../util/git/types.ts';
import { parseGitUrl } from '../../util/git/url.ts';
import { newlineRegex } from '../../util/regex.ts';
import { stripVersionPrefix } from '../../util/string.ts';
import { GitRefsDatasource } from '../datasource/git-refs/index.ts';
import { GitTagsDatasource } from '../datasource/git-tags/index.ts';
import { GithubTagsDatasource } from '../datasource/github-tags/index.ts';
import { GitlabTagsDatasource } from '../datasource/gitlab-tags/index.ts';
import { isSubsetOf } from '../versioning/common.ts';
import { get as getVersioning } from '../versioning/index.ts';
import type {
  PackageDependency,
  SharedConstraintsScope,
  ToolConstraintsConfig,
  UpdateArtifactsResult,
  UpdateLockFileConfig,
} from './types.ts';

/**
 * Shares the Node version of a `.nvmrc` or `.node-version` file with the managers of the directory and below, like `getNodeFile` of the npm post-update reads it.
 * Shares `null` for an alias like `lts/*` or `node`, which Containerbase cannot install, so that a Node version of a parent directory does not apply.
 */
export function getNodeVersionFileScope(
  content: string,
  packageFile: string,
): SharedConstraintsScope {
  const version = stripVersionPrefix(content.split(newlineRegex)[0]);
  return {
    directory: getParentDir(packageFile),
    // the npm post-update prefers the `.nvmrc` over the `.node-version` file of the same directory
    precedence: packageFile.endsWith('.nvmrc') ? 1 : 0,
    constraints: {
      node: {
        depName: 'node',
        value: semver.validRange(version) ? version : null,
      },
    },
  };
}

export function applyGitSource(
  dep: PackageDependency,
  git: string,
  rev: string | undefined,
  tag: string | undefined,
  branch: string | undefined,
): void {
  if (tag) {
    const platform = detectPlatform(git);
    if (platform === 'github' || platform === 'gitlab') {
      dep.datasource =
        platform === 'github'
          ? GithubTagsDatasource.id
          : GitlabTagsDatasource.id;
      const { host, full_name } = parseGitUrl(git);

      // Always use HTTPS for GitHub/GitLab API endpoints, even if the git URL protocol is SSH.
      dep.registryUrls = [`https://${host}`];
      dep.packageName = full_name;
    } else {
      dep.datasource = GitTagsDatasource.id;
      dep.packageName = git;
    }
    dep.currentValue = tag;
    dep.skipReason = undefined;
  } else if (rev) {
    dep.datasource = GitRefsDatasource.id;
    dep.packageName = git;
    dep.currentDigest = rev;
    dep.replaceString = rev;
    dep.skipReason = undefined;
  } else {
    dep.datasource = GitRefsDatasource.id;
    dep.packageName = git;
    dep.currentValue = branch;
    dep.skipReason = branch ? 'git-dependency' : 'unspecified-version';
  }
}

/**
 * Given an {@link ExecError}, retrieve the message which will be used for an {@link ArtifactError}.
 *
 * An `ExecError` always carries a `stderr` property, so nullish coalescing would keep an empty string and render an artifact error with no message at all.
 *
 */
export function artifactErrorMessageFromExecError(
  err: Partial<ExecError>,
  message: string,
): string {
  if (err.stderr?.trim()) {
    return err.stderr;
  }

  if (err.stdout?.trim()) {
    return err.stdout;
  }

  return message;
}

/**
 * Wraps {@link FileChange}s, e.g. the result of `collectFileChanges()`, into the
 * result shape returned by `updateArtifacts()`.
 */
export function fileChangesToArtifactResults(
  changes: FileChange[],
): UpdateArtifactsResult[] {
  return changes.map((file) => ({ file }));
}

/**
 * Resolve the constraint for a tool that `updateArtifacts()` has to run.
 *
 * The precedence is:
 *
 * 1. `constraints`, because the user asked for it explicitly
 * 2. `derive`, because it reads the package files as the branch changed them,
 *    so it can be newer than what extraction saw
 * 3. `extractedConstraints`, as collected while extracting the base branch
 * 4. `sharedConstraints`, the version which a version manager like `mise`
 *    installs for the directory, which also wins over the constraint of step 2
 *    or 3 if it is within it, like `20.11.0` within `>=18`
 *
 * Managers that have no way to derive the constraint at artifact time can omit
 * `derive`. An empty string counts as "not set" at every step, so it never
 * shadows a value further down the list.
 *
 * This is the only place that reads `constraints`, `extractedConstraints` and
 * `sharedConstraints` from the config; the
 * `renovate/prefer-resolve-tool-constraint` lint rule keeps managers from
 * reading them directly.
 */
export async function resolveToolConstraint(
  config: ToolConstraintsConfig,
  toolName: ConstraintName,
  derive?: () => MaybePromise<string | null | undefined>,
): Promise<string | undefined> {
  const configured = config.constraints?.[toolName];
  if (isNonEmptyString(configured)) {
    return configured;
  }
  const required = [
    await derive?.(),
    config.extractedConstraints?.[toolName],
  ].find(isNonEmptyString);
  const shared = config.sharedConstraints?.[toolName];
  if (!isNonEmptyString(shared)) {
    return required;
  }
  return !required || isWithin(toolName, shared, required) ? shared : required;
}

/**
 * Whether the tool `constraint` is a version within `range`, or a range which is a subset of it.
 */
function isWithin(
  toolName: ConstraintName,
  constraint: string,
  range: string,
): boolean {
  if (!isToolName(toolName)) {
    return false;
  }
  const versioning = getVersioning(getToolConfig(toolName)?.versioning);
  if (!versioning.isValid(constraint) || !versioning.isValid(range)) {
    return false;
  }
  return versioning.isSingleVersion(constraint)
    ? versioning.matches(constraint, range)
    : versioning.subset?.(constraint, range) === true;
}

/**
 * Whether a shared constraint of the tool, like the Node version of a `.nvmrc` file, is outside the constraint which the package files extracted, while `constraints` sets none.
 * The install may derive the version from a file which extraction does not read, like the `.nvmrc`, and use that over the extracted constraint, so a check which resolves the extracted constraint cannot know the installed version.
 */
function hasConflictingSharedConstraint(
  config: ToolConstraintsConfig,
  toolName: ConstraintName,
): boolean {
  const shared = config.sharedConstraints?.[toolName];
  const required = config.extractedConstraints?.[toolName];
  return (
    !isNonEmptyString(config.constraints?.[toolName]) &&
    isNonEmptyString(shared) &&
    isNonEmptyString(required) &&
    !isWithin(toolName, shared, required)
  );
}

/**
 * Whether the version of the tool which Renovate uses for `constraint` is within `range`.
 * A `constraint` within `range` counts without a lookup. Otherwise, if Renovate installs the tool itself, the highest stable release matching `constraint` counts, as that is the one Renovate installs.
 */
export async function isToolVersionWithin(
  config: ToolConstraintsConfig,
  toolName: ConstraintName,
  constraint: string | null | undefined,
  range: string,
): Promise<boolean> {
  if (!isToolName(toolName)) {
    return false;
  }
  const versioning = getVersioning(getToolConfig(toolName)?.versioning);
  if (isNonEmptyString(constraint) && !versioning.isValid(constraint)) {
    return false;
  }
  if (
    isNonEmptyString(constraint) &&
    versioning.subset?.(constraint, range) === true
  ) {
    return true;
  }
  if (
    GlobalConfig.get('binarySource') !== 'docker' &&
    !isDynamicInstall([{ toolName }])
  ) {
    return false;
  }
  try {
    // Like the install, resolve the parent tool (e.g. Node for npm) first, as
    // the releases of the tool are filtered by the parent version. The status
    // checks cannot see the `.nvmrc` or `.node-version` which the post-update
    // also reads, so Node comes from `constraints`, the extracted constraints
    // (`engines`, `volta`, `devEngines`) and shared constraints (e.g. mise).
    const resolvedTools: Partial<Record<ConstraintName, string>> = {};
    const { parent }: ToolMetadata = tools[toolName];
    if (isToolName(parent)) {
      if (hasConflictingSharedConstraint(config, parent)) {
        logger.debug(
          { toolName, parent },
          'The shared version of the parent tool is outside the extracted constraint, so the install may use another version than the status check',
        );
        return false;
      }
      resolvedTools[parent] = await resolveConstraint({
        toolName: parent,
        constraint: await resolveToolConstraint(config, parent),
      });
    }
    const resolved = await resolveConstraint(
      {
        toolName,
        constraint: isNonEmptyString(constraint) ? constraint : undefined,
      },
      resolvedTools,
    );
    // `subset` also accepts the lower bounds of versionings where `matches` does not, like `rust-release-channel`
    return isSubsetOf(versioning, resolved, range);
  } catch (err) {
    logger.debug(
      { err, toolName, constraint },
      'Could not resolve the tool version',
    );
    return false;
  }
}

/**
 * The result which reports `path` as created or updated.
 */
export function fileAddition(
  path: string,
  contents: string | Buffer | null,
): UpdateArtifactsResult {
  return { file: { type: 'addition', path, contents } };
}

/**
 * The result which reports a failed artifact update to the user.
 */
export function artifactError(
  fileName: string | undefined,
  stderr: string,
): UpdateArtifactsResult {
  return { artifactError: { fileName, stderr } };
}

/**
 * The result for an artifact update which threw, using the most informative
 * output the error carries. Callers are expected to have rethrown
 * `TEMPORARY_ERROR` and logged the error before calling this.
 */
export function artifactErrorResult(
  fileName: string | undefined,
  err: Error & Partial<ExecError>,
): UpdateArtifactsResult[] {
  return [
    artifactError(
      fileName,
      artifactErrorMessageFromExecError(err, err.message),
    ),
  ];
}

/**
 * The skeleton shared by the managers which regenerate a single lock file:
 * rewrite the package file, optionally drop the lock file, run the package
 * manager and return the lock file when its content changed.
 *
 * Errors from `run()` are not handled here - callers keep their own logging and
 * pass the error to {@link artifactErrorResult}.
 */
export async function updateLockFile({
  lockFileName,
  existingLockFileContent,
  packageFile,
  deleteLockFile,
  run,
}: UpdateLockFileConfig): Promise<UpdateArtifactsResult[] | null> {
  if (packageFile) {
    await writeLocalFile(packageFile.path, packageFile.contents);
  }

  if (deleteLockFile) {
    await deleteLocalFile(lockFileName);
  }

  await run();

  // A Buffer as the existing content means the lock file may be binary, so the
  // new content is read and compared as bytes as well.
  const newLockFileContent = await readLockFile(
    lockFileName,
    Buffer.isBuffer(existingLockFileContent),
  );
  if (!newLockFileContent) {
    logger.debug(`No ${lockFileName} found`);
    return null;
  }

  if (isSameContent(existingLockFileContent, newLockFileContent)) {
    logger.debug(`${lockFileName} is unchanged`);
    return null;
  }

  return [fileAddition(lockFileName, newLockFileContent)];
}

function readLockFile(
  lockFileName: string,
  asBuffer: boolean,
): Promise<string | Buffer | null> {
  return asBuffer
    ? readLocalFile(lockFileName)
    : readLocalFile(lockFileName, 'utf8');
}

function isSameContent(
  before: string | Buffer | null,
  after: string | Buffer,
): boolean {
  if (Buffer.isBuffer(before) && Buffer.isBuffer(after)) {
    return before.equals(after);
  }
  return before === after;
}
