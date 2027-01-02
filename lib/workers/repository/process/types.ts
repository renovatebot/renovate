import type { Ecosystem, Osv } from '@renovatebot/osv-offline';
import type { PackageRule, RenovateConfig } from '../../../config/types.ts';
import type { PackageFile } from '../../../modules/manager/types.ts';
import type { VersioningApi } from '../../../modules/versioning/index.ts';

export interface Vulnerability {
  packageFileConfig: RenovateConfig & PackageFile;
  packageName: string;
  osvPackageName: string;
  depType?: string;
  depVersion: string;
  fixedVersion: string | null;
  fixFloor: FixFloor | null;
  datasource: string;
  versioning?: string;
  vulnerability: Osv.Vulnerability;
  affected: Osv.Affected;
}

export interface DependencyVulnerabilities {
  packageName: string;
  versioningApi: VersioningApi;
  vulnerabilities: Vulnerability[];
  osvVulnerabilities: Osv.Vulnerability[];
  ecosystem: Ecosystem;
}

export interface FixFloor {
  version: string;
  isLastAffected: boolean;
  constraint: string;
}

export interface HighestFixFloors {
  fixed: string | null;
  lastAffected: string | null;
}

export interface VulnerabilityPackageRule {
  fixFloor: FixFloor;
  packageRule: PackageRule;
}

export interface SeverityDetails {
  cvssVector: string;
  score: string;
  severityLevel: string;
}
