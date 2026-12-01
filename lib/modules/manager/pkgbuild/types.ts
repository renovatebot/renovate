export type ChecksumType = 'sha256' | 'sha512' | 'b2' | 'md5';

export type Checksums = Record<ChecksumType, string>;

export interface ArrayEntry {
  value: string;
  /** Absolute offset of the value (without quotes) in the PKGBUILD */
  start: number;
  end: number;
}

export interface BashArray {
  /** e.g. `source`, `sha256sums` */
  name: string;
  /** Architecture suffix, e.g. `_x86_64`, or empty string */
  suffix: string;
  entries: ArrayEntry[];
}

export interface SourceData {
  url: string;
  version?: string;
  repo?: string;
  owner?: string;
  datasource?: string;
  packageName?: string;
  registryUrl?: string;
}

export interface PkgbuildManagerData {
  pkgver: string;
  versionVariables: string[];
}
