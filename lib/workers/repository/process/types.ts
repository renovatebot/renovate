import type { Osv } from '@renovatebot/osv-offline';
import type { DefaultedRenovateConfig } from '../../../config/types.ts';
import type { PackageFile } from '../../../modules/manager/types.ts';
import type { VersioningApi } from '../../../modules/versioning/index.ts';

export interface Vulnerability {
  packageFileConfig: DefaultedRenovateConfig & PackageFile;
  packageName: string;
  osvPackageName: string;
  depType?: string;
  depVersion: string;
  fixedVersion: string | null;
  datasource: string;
  versioning?: string;
  vulnerability: Osv.Vulnerability;
  affected: Osv.Affected;
}

export interface DependencyVulnerabilities {
  versioningApi: VersioningApi;
  vulnerabilities: Vulnerability[];
}

export interface SeverityDetails {
  cvssVector: string;
  score: string;
  severityLevel: string;
}
