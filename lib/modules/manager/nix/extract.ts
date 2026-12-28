import { isString } from '@sindresorhus/is';
import { logger } from '../../../logger/index.ts';
import { getSiblingFileName, readLocalFile } from '../../../util/fs/index.ts';
import { getHttpUrl, parseGitUrl } from '../../../util/git/url.ts';
import { coerceObject } from '../../../util/object.ts';
import { regEx } from '../../../util/regex.ts';
import { isLongCommitSha } from '../../../util/schema-utils/git.ts';
import { GitRefsDatasource } from '../../datasource/git-refs/index.ts';
import { id as nixpkgsVersioning } from '../../versioning/nixpkgs/index.ts';
import type { PackageDependency, PackageFileContent } from '../types.ts';
import { NixFlakeLock } from './schema.ts';
import { archiveTarballUrl, gitRefPrefix } from './url.ts';

const lockableChannelOriginalUrl = regEx(
  '^https://(?:channels\\.nixos\\.org|nixos\\.org/channels)/(?<channel>[^/]+)/nixexprs\\.tar\\.(?:xz|zst)$',
);

const flakeHubOriginalUrl = regEx('^https://flakehub\\.com/f/');

export async function extractPackageFile(
  content: string,
  packageFile: string,
): Promise<PackageFileContent | null> {
  const flakeLockFile = getSiblingFileName(packageFile, 'flake.lock');
  const flakeLockContents = await readLocalFile(flakeLockFile, 'utf8');
  const deps: PackageDependency[] = [];

  logger.trace({ flakeLockFile }, 'nix.extractPackageFile()');

  const flakeLockParsed = NixFlakeLock.safeParse(flakeLockContents);
  if (!flakeLockParsed.success) {
    logger.debug(
      { flakeLockFile, err: flakeLockParsed.error },
      'invalid flake.lock file',
    );
    return null;
  }

  const flakeLock = flakeLockParsed.data;
  // Lock node names can differ from the input names in flake.nix. Reverse the
  // root mapping so updates use the user-facing input name as depName.
  const rootInputs = new Map<string, string>();
  for (const [inputName, nodeName] of Object.entries(
    coerceObject(flakeLock.nodes[flakeLock.root]?.inputs),
  )) {
    if (isString(nodeName)) {
      rootInputs.set(nodeName, inputName);
    }
  }

  if (!rootInputs.size) {
    logger.debug({ flakeLockFile }, 'flake.lock is missing "root" node');
    return null;
  }

  for (const [node, flakeInput] of Object.entries(flakeLock.nodes)) {
    // The root node is the entrypoint and only references other flake inputs.
    if (node === flakeLock.root) {
      continue;
    }

    // skip all locked and transitive nodes as they cannot be updated by regular means
    if (!rootInputs.has(node)) {
      continue;
    }

    const flakeLocked = flakeInput.locked;
    const flakeOriginal = flakeInput.original;

    if (flakeLocked === undefined) {
      logger.debug(
        { flakeLockFile, flakeInput },
        'input is missing locked, skipping',
      );
      continue;
    }

    if (flakeOriginal === undefined) {
      logger.debug(
        { flakeLockFile, flakeInput },
        'input is missing original, skipping',
      );
      continue;
    }

    // indirect inputs cannot be reliably updated because they depend on the flake registry
    if (flakeOriginal.type === 'indirect' || flakeLocked.type === 'indirect') {
      logger.debug(
        { flakeLockFile, flakeInput },
        'input is of type indirect, skipping',
      );
      continue;
    }

    // cannot update local path inputs
    if (flakeOriginal.type === 'path' || flakeLocked.type === 'path') {
      logger.debug(
        { flakeLockFile, flakeInput },
        'input is of type path, skipping',
      );
      continue;
    }

    const dep: PackageDependency = {
      depName: rootInputs.get(node),
      datasource: GitRefsDatasource.id,
      currentValue: flakeOriginal.ref?.replace(gitRefPrefix, ''),
      currentDigest: flakeOriginal.rev,
      replaceString: flakeOriginal.rev,
    };
    if (flakeOriginal.rev === undefined) {
      dep.digestPinningUnsupported = true;
    }

    switch (flakeLocked.type) {
      case 'git': {
        const gitUrl = parseGitUrl(flakeOriginal.url!);

        if (gitUrl.protocols.includes('file')) {
          continue;
        }

        dep.packageName = gitUrl.toString();
        break;
      }

      case 'github':
        // set to nixpkgs if it is a nixpkgs reference
        if (
          flakeOriginal.owner?.toLowerCase() === 'nixos' &&
          flakeOriginal.repo?.toLowerCase() === 'nixpkgs'
        ) {
          dep.packageName = 'https://github.com/NixOS/nixpkgs';
          dep.versioning = nixpkgsVersioning;
          break;
        }

        dep.packageName = `https://${flakeOriginal.host ?? 'github.com'}/${flakeOriginal.owner}/${flakeOriginal.repo}`;
        break;

      case 'gitlab':
        dep.packageName = `https://${flakeOriginal.host ?? 'gitlab.com'}/${decodeURIComponent(flakeOriginal.owner!)}/${flakeOriginal.repo}`;
        break;

      case 'sourcehut':
        dep.packageName = `https://${flakeOriginal.host ?? 'git.sr.ht'}/${flakeOriginal.owner}/${flakeOriginal.repo}`;
        break;

      case 'tarball': {
        const url = flakeOriginal.url;
        if (!url) {
          continue;
        }
        if (flakeHubOriginalUrl.test(url)) {
          logger.debug(
            { flakeLockFile, flakeInput },
            'FlakeHub input is not supported, skipping',
          );
          continue;
        }

        // set to nixpkgs if it is a lockable channel URL
        const channel = lockableChannelOriginalUrl.exec(url)?.groups?.channel;
        if (channel) {
          dep.packageName = 'https://github.com/NixOS/nixpkgs';
          dep.currentValue = channel;
          dep.versioning = nixpkgsVersioning;
          break;
        }

        const archive = archiveTarballUrl.exec(url)?.groups;
        if (!archive || isLongCommitSha(archive.ref)) {
          continue;
        }
        dep.packageName = archive.repository;
        dep.currentValue = archive.ref;
        break;
      }

      case 'file':
        continue;
    }

    if (flakeLocked.type !== 'tarball') {
      dep.sourceUrl = getHttpUrl(dep.packageName).replace(regEx(/\.git$/), '');
    }

    deps.push(dep);
  }

  return { deps, lockFiles: [flakeLockFile] };
}
