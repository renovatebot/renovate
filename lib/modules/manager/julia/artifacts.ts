import { quote } from 'shlex';
import upath from 'upath';
import { GlobalConfig } from '../../../config/global.ts';
import { TEMPORARY_ERROR } from '../../../constants/error-messages.ts';
import dataFiles from '../../../data-files.generated.ts';
import { logger } from '../../../logger/index.ts';
import { coerceArray } from '../../../util/array.ts';
import { getEnv } from '../../../util/env.ts';
import { exec } from '../../../util/exec/index.ts';
import type { ExecOptions } from '../../../util/exec/types.ts';
import {
  ensureCacheDir,
  privateCacheDir,
  readLocalFile,
} from '../../../util/fs/index.ts';
import { withGitEnvironment } from '../../../util/git/exec.ts';
import { JuliaDatasource } from '../../datasource/julia/index.ts';
import {
  isCloneableRegistryUrl,
  isGeneralRegistryUrl,
} from '../../datasource/julia/registry-url.ts';
import type {
  UpdateArtifact,
  UpdateArtifactsConfig,
  UpdateArtifactsResult,
  Upgrade,
} from '../types.ts';
import {
  artifactErrorResult,
  resolveToolConstraint,
  updateLockFile,
} from '../util.ts';
import {
  getJuliaConstraint,
  getJuliaMinor,
  getJuliaupChannel,
} from './utils.ts';

const gitExec = withGitEnvironment([JuliaDatasource.id]);

/**
 * The juliaup settings that the host may set: where juliaup keeps its Julia
 * versions, and the mirrors it downloads them from.
 */
const juliaupEnvNames = [
  'JULIAUP_DEPOT_PATH',
  'JULIAUP_SERVER',
  'JULIAUP_NIGHTLY_SERVER',
];

/**
 * Returns whether juliaup is installed, whose `julia` launcher runs
 * `julia +<version>` in that Julia version.
 */
async function hasJuliaup(execOptions: ExecOptions): Promise<boolean> {
  try {
    await exec('juliaup --version', execOptions);
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns the registries other than General that Pkg needs: the
 * `registryUrls` of the branch and of the updated packages. They are cloned
 * with the host's credentials, so only with `allowCustomJuliaRegistries`, as
 * in the datasource.
 */
function getRegistryUrls(
  config: UpdateArtifactsConfig,
  updatedDeps: Upgrade[],
): string[] {
  const registryUrls = [
    ...new Set(
      [config, ...updatedDeps].flatMap(({ registryUrls }) =>
        coerceArray(registryUrls),
      ),
    ),
  ].filter((registryUrl) => !isGeneralRegistryUrl(registryUrl));
  if (!registryUrls.length) {
    return [];
  }

  if (!GlobalConfig.get('allowCustomJuliaRegistries')) {
    logger.debug(
      { registryUrls },
      'julia: allowCustomJuliaRegistries=true is required for registries other than General',
    );
    return [];
  }
  return registryUrls.filter((registryUrl) => {
    if (isCloneableRegistryUrl(registryUrl)) {
      return true;
    }
    logger.debug({ registryUrl }, 'Unsupported Julia registry URL');
    return false;
  });
}

/**
 * Updates each manifest of the project with Pkg, in the Julia that runs it.
 * Builds and artifact downloads are skipped unless the repository may run
 * package scripts, `allowScripts` with `ignoreScripts=false`.
 */
export async function updateArtifacts({
  packageFileName,
  updatedDeps,
  newPackageFileContent,
  config,
}: UpdateArtifact): Promise<UpdateArtifactsResult[] | null> {
  logger.debug(`julia.updateArtifacts(${packageFileName})`);
  const { isLockFileMaintenance } = config;

  if (!isLockFileMaintenance && !updatedDeps.length) {
    logger.debug('No updated julia deps - returning null');
    return null;
  }

  const lockFileNames = coerceArray(config.lockFiles);
  const packageSpecs = isLockFileMaintenance
    ? []
    : updatedDeps.flatMap(({ depName, newVersion }) =>
        depName && newVersion ? [`${depName}@${newVersion}`] : [],
      );
  const runsScripts =
    GlobalConfig.get('allowScripts') === true && config.ignoreScripts === false;
  const script = [
    runsScripts
      ? ''
      : dataFiles.get('data/julia/skip-builds-and-artifacts.jl')!,
    dataFiles.get('data/julia/update-manifest.jl')!,
  ].join('\n');

  const env = getEnv();
  const juliaupEnv = Object.fromEntries(
    juliaupEnvNames.flatMap((name) => (env[name] ? [[name, env[name]]] : [])),
  );
  let usesJuliaup = false;
  if (GlobalConfig.get('binarySource') === 'global') {
    usesJuliaup = await hasJuliaup({
      cwdFile: packageFileName,
      extraEnv: juliaupEnv,
    });
  }

  const registryUrls = getRegistryUrls(config, updatedDeps);

  const results: UpdateArtifactsResult[] = [];
  for (const lockFileName of lockFileNames) {
    const existingLockFileContent = await readLocalFile(lockFileName, 'utf8');
    if (!existingLockFileContent) {
      logger.debug(`No ${lockFileName} found`);
      continue;
    }

    const cmd = [
      'julia',
      ...(usesJuliaup
        ? [quote(`+${getJuliaupChannel(existingLockFileContent)}`)]
        : []),
      '--startup-file=no --history-file=no --project=.',
      `-e ${quote(script)}`,
      quote(upath.relative(upath.dirname(packageFileName), lockFileName)),
      ...packageSpecs.map(quote),
    ].join(' ');
    try {
      const execOptions: ExecOptions = {
        cwdFile: packageFileName,
        docker: {},
        toolConstraints: [
          {
            toolName: 'julia',
            constraint: await resolveToolConstraint(config, 'julia', () =>
              getJuliaConstraint(existingLockFileContent),
            ),
          },
        ],
        extraEnv: {
          // Pkg writes the package sources and the other registries into the
          // first depot, which is kept for this repository only: they may be
          // private, and another repository's registries could make a package
          // name ambiguous. General goes into the last depot, shared by the
          // repositories. Julia 1.13 stores General as a `.tar.zst`, which
          // Julia 1.7 to 1.12 can't read, so each minor version has a depot.
          JULIA_DEPOT_PATH: [
            upath.join(privateCacheDir(), 'julia-depot'),
            await ensureCacheDir(
              `julia/${getJuliaMinor(existingLockFileContent)}`,
            ),
          ].join(':'),
          // The repository's project comes first in the default load path,
          // so a project or dependency named `Pkg` or `TOML` would load the
          // repository's code instead of the standard library's.
          JULIA_LOAD_PATH: '@stdlib',
          JULIA_PKG_PRECOMPILE_AUTO: '0',
          // Pkg's default git client, libgit2, ignores the git config in the
          // environment, which carries the credentials.
          JULIA_PKG_USE_CLI_GIT: 'true',
          RENOVATE_JULIA_REGISTRY_URLS: registryUrls.join('\n'),
          ...juliaupEnv,
        },
      };
      results.push(
        ...coerceArray(
          await updateLockFile({
            lockFileName,
            existingLockFileContent,
            packageFile: {
              path: packageFileName,
              contents: newPackageFileContent,
            },
            run: () => gitExec(cmd, execOptions),
          }),
        ),
      );
    } catch (err) {
      if (err.message === TEMPORARY_ERROR) {
        throw err;
      }
      logger.warn(
        { lockfile: lockFileName, err },
        'Failed to update lock file',
      );
      results.push(...artifactErrorResult(lockFileName, err));
    }
  }
  return results.length ? results : null;
}
