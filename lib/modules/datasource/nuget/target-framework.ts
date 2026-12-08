import { regEx } from '../../../util/regex.ts';
import { api as versioning } from '../../versioning/nuget/index.ts';

/**
 * Matches `netcoreapp3.1`, `.NETCoreApp3.1` and `.NETCoreApp,Version=v3.1`.
 */
const netCoreAppRegex = regEx(
  /^(?:netcoreapp|\.netcoreapp(?:,version=v)?)(?<major>\d+)\.(?<minor>\d+)$/i,
);

/**
 * Matches `net8.0` and platform specific monikers such as `net8.0-windows7.0`.
 */
const netRegex = regEx(/^net(?<major>\d+)\.(?<minor>\d+)(?:-.+)?$/i);

/**
 * Returns the .NET (Core) version that a target framework moniker targets, such as `10.0` for `net10.0`, or `null` for any other target framework.
 */
export function parseDotnetTargetFramework(
  targetFramework: string | undefined,
): string | null {
  const tfm = targetFramework?.trim() ?? '';

  const netCoreApp = netCoreAppRegex.exec(tfm)?.groups;
  if (netCoreApp) {
    return `${netCoreApp.major}.${netCoreApp.minor}`;
  }

  const net = netRegex.exec(tfm)?.groups;
  // `net4.x` style monikers are .NET Framework, .NET (Core) starts at `net5.0`
  if (net && parseInt(net.major, 10) >= 5) {
    return `${net.major}.${net.minor}`;
  }

  return null;
}

/**
 * Returns the lowest .NET (Core) version targeted by a list of target framework monikers, or `null` unless every moniker targets .NET (Core).
 */
export function getLowestDotnetTargetFramework(
  targetFrameworks: string[],
): string | null {
  let lowest: string | null = null;
  for (const targetFramework of targetFrameworks) {
    const version = parseDotnetTargetFramework(targetFramework);
    if (!version) {
      return null;
    }
    if (!lowest || versioning.isGreaterThan(lowest, version)) {
      lowest = version;
    }
  }
  return lowest;
}

/**
 * Returns the `%targetFramework` constraints of a release, one minimum .NET (Core) version range per target framework it supports, or `null` if any of them is not .NET (Core).
 */
export function getReleaseTargetFrameworkConstraints(
  targetFrameworks: (string | undefined)[],
): string[] | null {
  const constraints = new Set<string>();
  for (const targetFramework of targetFrameworks) {
    const version = parseDotnetTargetFramework(targetFramework);
    if (!version) {
      return null;
    }
    constraints.add(`[${version},)`);
  }
  return constraints.size ? [...constraints] : null;
}
