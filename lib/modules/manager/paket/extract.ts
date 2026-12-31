import { logger } from '../../../logger/index.ts';
import type { ConstraintName } from '../../../util/exec/types.ts';
import { getSiblingFileName, readLocalFile } from '../../../util/fs/index.ts';
import { NugetDatasource } from '../../datasource/nuget/index.ts';
import { findDotnetToolVersion, findGlobalJson } from '../nuget/util.ts';
import type {
  ExtractConfig,
  PackageDependency,
  PackageFileContent,
} from '../types.ts';
import { parse as parseDependenciesFile } from './parsers/dependencies-file.ts';
import { parse as parseLockFile } from './parsers/lock-file.ts';
import type {
  DependenciesFileGroup,
  DependenciesFilePackage,
  LockFileDependency,
  PaketManagerData,
} from './types.ts';

function findLockedDependency(
  dependencies: LockFileDependency[],
  group: DependenciesFileGroup,
  pkg: DependenciesFilePackage,
): LockFileDependency | undefined {
  const groupName = group.groupName.toUpperCase();
  const packageName = pkg.name.toUpperCase();
  return dependencies.find(
    (d) =>
      d.groupName.toUpperCase() === groupName &&
      d.packageName.toUpperCase() === packageName,
  );
}

function convertToPackageDependency(
  dependencies: LockFileDependency[],
  group: DependenciesFileGroup,
  pkg: DependenciesFilePackage,
): PackageDependency<PaketManagerData> {
  const lockedDependency = findLockedDependency(dependencies, group, pkg);

  const dep: PackageDependency<PaketManagerData> = {
    depType: 'dependencies',
    depName: lockedDependency?.packageName ?? pkg.name,
    datasource: NugetDatasource.id,
    managerData: { group: group.groupName },
  };

  if (group.sources.length) {
    dep.registryUrls = [...new Set(group.sources)];
  }

  if (lockedDependency) {
    dep.lockedVersion = lockedDependency.version;
  }

  if (pkg.versionConstraint) {
    dep.currentValue = pkg.versionConstraint;
  } else if (!lockedDependency) {
    dep.skipReason = 'unspecified-version';
  }

  return dep;
}

async function extractToolConstraints(
  packageFile: string,
): Promise<Partial<Record<ConstraintName, string>> | null> {
  const paket = await findDotnetToolVersion(packageFile, 'paket');
  if (!paket) {
    // the latest Paket might not support the SDK of `global.json`, so do not restrict only the SDK
    return null;
  }

  const dotnet = (await findGlobalJson(packageFile))?.sdk?.version;
  return dotnet ? { paket, dotnet } : { paket };
}

export async function extractPackageFile(
  content: string,
  packageFile: string,
  _config: ExtractConfig,
): Promise<PackageFileContent | null> {
  logger.trace(`paket.extractPackageFile(${packageFile})`);

  const lockFileName = getSiblingFileName(packageFile, 'paket.lock');
  const lockFileContent = await readLocalFile(lockFileName, 'utf8');
  if (!lockFileContent) {
    logger.debug(`Could not find paket lock file ${lockFileName}`);
  }

  const parsedPackageFile = parseDependenciesFile(content);
  const parsedLockFile = lockFileContent ? parseLockFile(lockFileContent) : [];

  const deps: PackageDependency[] = parsedPackageFile.groups.flatMap((group) =>
    group.nugetPackages.map((pkg) =>
      convertToPackageDependency(parsedLockFile, group, pkg),
    ),
  );
  if (!deps.length && !lockFileContent) {
    return null;
  }

  const res: PackageFileContent = { deps };
  if (lockFileContent) {
    res.lockFiles = [lockFileName];
  }

  const extractedConstraints = await extractToolConstraints(packageFile);
  if (extractedConstraints) {
    res.extractedConstraints = extractedConstraints;
  }
  return res;
}
