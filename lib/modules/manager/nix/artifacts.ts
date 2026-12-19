import { isNonEmptyStringAndNotWhitespace } from '@sindresorhus/is';
import { quote } from 'shlex';
import { logger } from '../../../logger/index.ts';
import { findGithubToken } from '../../../util/check-token.ts';
import { getEnv } from '../../../util/env.ts';
import type { ExecOptions, ExtraEnv } from '../../../util/exec/types.ts';
import {
  ensureCacheDir,
  getSiblingFileName,
  readLocalFile,
  writeLocalFile,
} from '../../../util/fs/index.ts';
import { withGitEnvironment } from '../../../util/git/exec.ts';
import { getRepoStatus } from '../../../util/git/index.ts';
import * as hostRules from '../../../util/host-rules.ts';
import { regEx } from '../../../util/regex.ts';
import type { UpdateArtifact, UpdateArtifactsResult } from '../types.ts';
import { resolveToolConstraint } from '../util.ts';

const gitExec = withGitEnvironment();

export async function updateArtifacts({
  packageFileName,
  config,
  updatedDeps,
  newPackageFileContent,
}: UpdateArtifact): Promise<UpdateArtifactsResult[] | null> {
  const lockFileName = getSiblingFileName(packageFileName, 'flake.lock');
  const existingLockFileContent = await readLocalFile(lockFileName);

  logger.trace({ packageFileName, updatedDeps }, 'nix.updateArtifacts');

  if (!existingLockFileContent) {
    logger.debug('No flake.lock found');
    return null;
  }

  let updateCommand = 'flake update';
  if (!config.isLockFileMaintenance) {
    const inputs = updatedDeps
      .map(({ depName }) => depName)
      .filter(isNonEmptyStringAndNotWhitespace)
      .map((depName) => quote(depName))
      .join(' ');
    if (!inputs) {
      logger.debug('No flake inputs to update');
      return null;
    }
    updateCommand += ` ${inputs}`;
  }

  // Nix reads flake.nix from the working tree, while Renovate keeps package
  // file updates in memory until artifact generation has finished.
  await writeLocalFile(packageFileName, newPackageFileContent);

  let cmd = `nix --extra-experimental-features 'nix-command flakes' `;

  const token = findGithubToken(
    hostRules.find({
      hostType: 'github',
      url: 'https://api.github.com/',
    }),
  );

  // Not argv: /proc/<pid>/cmdline is world-readable. In nix config whitespace
  // truncates a value and `#` opens a comment, so refuse rather than mangle.
  const env: ExtraEnv = {};
  if (token) {
    if (regEx(/[\s#]/).test(token)) {
      logger.warn(
        'GitHub token is not expressible in NIX_CONFIG, not passing it to nix',
      );
    } else {
      // Ours last: for a repeated host nix keeps the first value, so theirs wins.
      env.NIX_CONFIG = [
        getEnv().NIX_CONFIG,
        `extra-access-tokens = github.com=${token}`,
      ]
        .filter(isNonEmptyStringAndNotWhitespace)
        .join('\n');
    }
  }

  cmd += updateCommand;
  const execOptions: ExecOptions = {
    cwdFile: packageFileName,
    // Forward NIX_CONFIG into the sidecar and override any ambient value.
    extraEnv: {
      ...env,
      NIX_CACHE_HOME: await ensureCacheDir('nix'),
    },
    env,
    toolConstraints: [
      {
        toolName: 'nix',
        constraint: await resolveToolConstraint(config, 'nix'),
      },
    ],
    docker: {},
  };

  try {
    await gitExec(cmd, execOptions);

    const status = await getRepoStatus();
    if (!status.modified.includes(lockFileName)) {
      return null;
    }
    logger.debug('Returning updated flake.lock');
    return [
      {
        file: {
          type: 'addition',
          path: lockFileName,
          contents: await readLocalFile(lockFileName),
        },
      },
    ];
  } catch (err) {
    logger.warn({ err }, 'Error updating flake.lock');
    return [
      {
        artifactError: {
          fileName: lockFileName,
          stderr: err.message,
        },
      },
    ];
  }
}
