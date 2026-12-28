import upath from 'upath';
import { z } from 'zod/v4';
import { exec } from '../../../util/exec/index.ts';
import type { ExecOptions } from '../../../util/exec/types.ts';
import { getChildEnv } from '../../../util/exec/utils.ts';
import { readLocalFile } from '../../../util/fs/index.ts';
import {
  calculateMinimumReleaseAgeMs,
  calculatePackageManagerMinimumReleaseAgeMs,
  getMinimumReleaseAgeExemption,
} from '../../../util/minimum-release-age.ts';
import { regEx } from '../../../util/regex.ts';
import { Jsonc } from '../../../util/schema-utils/index.ts';
import { JsrDatasource } from '../../datasource/jsr/index.ts';
import { NpmDatasource } from '../../datasource/npm/index.ts';
import { api as denoVersioning } from '../../versioning/deno/index.ts';
import { MINUTE_MS } from '../npm/constants.ts';
import { NpmrcCooldown } from '../npm/schema.ts';
import type { UpdateArtifact } from '../types.ts';

// https://github.com/denoland/deno/pull/30752
export const minimumDependencyAgeRange = '>=2.5.5';

const DenoConfig = Jsonc.pipe(
  z.object({ minimumDependencyAge: z.number().int().nonnegative().default(0) }),
);

// The flag replaces Deno's own setting, including a date or a workspace policy.
async function shouldKeepConfiguredAge(
  cwdFile: string,
  minutes: number,
  version: string,
): Promise<boolean> {
  // https://github.com/denoland/deno/pull/35458
  if (denoVersioning.matches(version, '>=2.9.0')) {
    const env = getChildEnv();
    if (env.NPM_CONFIG_MIN_RELEASE_AGE || env.npm_config_min_release_age) {
      return true;
    }
  }

  // https://github.com/denoland/deno/pull/33983
  const readsNpmrcAge = denoVersioning.matches(version, '>=2.8.0');
  const parts = cwdFile.split('/');
  while (parts.length) {
    parts.pop();
    const dir = parts.join('/');
    for (const name of ['deno.json', 'deno.jsonc']) {
      const content = await readLocalFile(upath.join(dir, name), 'utf8');
      if (content) {
        const config = DenoConfig.safeParse(content);
        if (!config.success || config.data.minimumDependencyAge >= minutes) {
          return true;
        }
      }
    }
    if (readsNpmrcAge) {
      const npmrc = await readLocalFile(upath.join(dir, '.npmrc'), 'utf8');
      if (npmrc) {
        const policy = NpmrcCooldown.safeParse(npmrc);
        if (!policy.success || policy.data['min-release-age']) {
          return true;
        }
      }
    }
  }
  return false;
}

function getMinimumDependencyAgeMs({
  config,
  packageFileName,
  updatedDeps,
}: UpdateArtifact): number {
  const ageMs = calculatePackageManagerMinimumReleaseAgeMs({
    config,
    manager: 'deno',
    packageFile: packageFileName,
    upgrades: updatedDeps,
  });
  if (ageMs === null) {
    // Without sync, use the update's age, including package rules.
    if (updatedDeps.some((dep) => dep.isVulnerabilityAlert)) {
      return 0;
    }
    return calculateMinimumReleaseAgeMs({
      minimumReleaseAge: config.minimumReleaseAge,
    });
  }
  // The flag applies to the entire install, so honor a smaller package rule.
  let effectiveMs = ageMs;
  for (const datasource of [NpmDatasource.id, JsrDatasource.id]) {
    const exemption = getMinimumReleaseAgeExemption(
      updatedDeps,
      'deno',
      datasource,
      effectiveMs,
    );
    effectiveMs = exemption?.ageMs ?? effectiveMs;
  }
  return effectiveMs;
}

export async function getMinimumDependencyAgeArg(
  artifact: UpdateArtifact,
  cwdFile: string,
  execOptions: ExecOptions,
): Promise<string> {
  const minutes = Math.ceil(getMinimumDependencyAgeMs(artifact) / MINUTE_MS);
  if (!minutes) {
    return '';
  }

  // Global binaries can differ from the configured constraint.
  const { stdout } = await exec('deno --version', execOptions);
  const version = regEx(/^deno (?<version>\S+)/m).exec(stdout)?.groups?.version;
  if (!version || !denoVersioning.matches(version, minimumDependencyAgeRange)) {
    return '';
  }
  if (await shouldKeepConfiguredAge(cwdFile, minutes, version)) {
    return '';
  }
  // Deno 2.9 added a 24-hour default: https://github.com/denoland/deno/pull/35458
  const defaultMinutes = denoVersioning.matches(version, '>=2.9.0') ? 1440 : 0;
  return ` --minimum-dependency-age=${Math.max(defaultMinutes, minutes)}`;
}
