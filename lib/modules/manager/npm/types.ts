import type {
  NpmPackage,
  PnpmManagerDataMinimumReleaseAge,
  YarnManagerDataMinimalAgeGate,
} from './extract/types.ts';

interface LockFilePackage {
  name?: string;
  version?: string;
  resolved?: string;
  integrity?: string;
  link?: boolean;
  dev?: boolean;
  optional?: boolean;
  devOptional?: boolean;
  inBundle?: boolean;
  hasInstallScript?: boolean;
  hasShrinkwrap?: boolean;
  bin?: string | Record<string, string>;
  license?: string;
  engines?: Record<string, string>;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

interface LockFileDependency {
  version: string;
  integrity: string;
  resolved: string;
  bundled?: boolean;
  dev?: boolean;
  optional?: boolean;
  requires?: Record<string, string>;
  dependencies?: Record<string, LockFileDependency>;
}

interface LockFileBase {
  name?: string;
  version?: string;
  requires?: boolean; // not documented
}

// https://docs.npmjs.com/cli/v6/configuring-npm/package-lock-json#file-format
interface LockFile1 extends LockFileBase {
  lockfileVersion: 1;
  packageIntegrity?: string;
  preserveSymlinks?: string;
  dependencies?: Record<string, LockFileDependency>;
}

// https://docs.npmjs.com/cli/v7/configuring-npm/package-lock-json#file-format
// https://docs.npmjs.com/cli/v8/configuring-npm/package-lock-json#file-format
interface LockFile2 extends LockFileBase {
  lockfileVersion: 2;
  packages: Record<string, LockFilePackage>;
  dependencies?: Record<string, LockFileDependency>;
}

// currently only hinted in the npm v7 and v8 docs
interface LockFile3 extends LockFileBase {
  lockfileVersion: 3;
  packages: Record<string, LockFilePackage>;
}

export type LockFile = LockFile1 | LockFile2 | LockFile3;

export interface ParseLockFileResult {
  detectedIndent: string;
  lockFileParsed: LockFile | undefined;
}

export type NpmDepType =
  | 'dependencies'
  | 'devDependencies'
  | 'optionalDependencies'
  | 'overrides'
  | 'peerDependencies'
  | 'resolutions';

export interface NpmLockFiles {
  yarnLock?: string;
  packageLock?: string;
  shrinkwrapJson?: string;
  pnpmLockFile?: string;
  npmLock?: string;
}

export interface NpmManagerData extends NpmLockFiles {
  hasPackageManager?: boolean;
  key?: string;
  packageKey?: string;
  packageJsonName?: string;
  parents?: string[];
  yarnZeroInstall?: boolean;
  workspaces?: NpmPackage['workspaces'];
  workspacesPackages?: string[] | string;
  devEnginesIndex?: number;
  npmrcFileName?: string | null;
  repoNpmrc?: SanitizedRepoNpmrc;
  /** the file name of the repository `.npmrc`, set instead of `repoNpmrc` when it carries credentials, so that it is read from disk again when the cached package file is used */
  uncachedNpmrcFileName?: string;
  /** the Node constraint which the post-update derives for `npmLock` or `pnpmLockFile` from `devEngines`, `.nvmrc`, `.node-version`, `volta` and `engines`, as the status checks run before the base branch is checked out */
  nodeConstraint?: string;
  /** the minimum release age settings of `pnpmLockFile`, kept from the extraction for every package file of the lock file, as the status checks run before the base branch is checked out */
  pnpmMinimumReleaseAge?: PnpmManagerDataMinimumReleaseAge;
  /** the minimum release age settings of `yarnLock`, kept from the extraction for every package file of the lock file, as the status checks run before the base branch is checked out */
  yarnMinimalAgeGate?: YarnManagerDataMinimalAgeGate;
}

/** the repository `.npmrc` after sanitizing, from which `npmrc` can be rebuilt together with the configured one */
export interface SanitizedRepoNpmrc {
  fileName: string;
  content: string;
  detectedLineEnding: DetectedNpmrcLineEnding | null;
}

export interface NpmrcResult {
  npmrc: string | undefined;
  npmrcFileName: string | null;
  repoNpmrc?: SanitizedRepoNpmrc;
}

export interface NpmrcConfig {
  npmrc?: string;
  npmrcMerge?: boolean;
}

export type NpmrcLineEnding = '\n' | '\r\n' | '\r' | '';
export type DetectedNpmrcLineEnding = Exclude<NpmrcLineEnding, ''>;

interface NpmrcBaseLine {
  raw: string;
  lineEnding: NpmrcLineEnding;
}

export interface NpmrcSettingLine extends NpmrcBaseLine {
  type: 'setting';
  section: string | null;
  key: string;
  isArray: boolean;
  value: unknown;
}

export interface NpmrcSectionLine extends NpmrcBaseLine {
  type: 'section';
  name: string;
}

export interface NpmrcOtherLine extends NpmrcBaseLine {
  type: 'other';
}

export type NpmrcLine = NpmrcSettingLine | NpmrcSectionLine | NpmrcOtherLine;

export interface NpmrcDocument {
  lines: NpmrcLine[];
  detectedLineEnding: DetectedNpmrcLineEnding | null;
  trailingLineEnding: NpmrcLineEnding;
}
