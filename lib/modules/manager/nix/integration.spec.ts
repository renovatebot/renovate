import { codeBlock } from 'common-tags';
import { fs, git } from '~test/util.ts';
import { getConfig } from '../../../config/defaults.ts';
import { coerceArray } from '../../../util/array.ts';
import { getUpdatedPackageFiles } from '../../../workers/repository/update/branch/get-updated.ts';
import { flattenUpdates } from '../../../workers/repository/updates/flatten.ts';
import type { BranchConfig } from '../../../workers/types.ts';
import type { LookupUpdate } from '../types.ts';
import * as nix from './index.ts';

vi.mock('../../../util/fs/index.ts');
vi.mock('../../../util/git/semantic.ts');

const updatedLockFile = {
  type: 'addition',
  path: 'flake.lock',
  contents: 'updated lock',
} as const;

async function getUpgrades(
  updates: Record<string, LookupUpdate[]>,
  nixpkgsOriginal: { ref?: string; rev?: string } = { ref: 'nixos-26.05' },
  lockFileMaintenance = false,
) {
  const flakeLock = {
    nodes: {
      root: {
        inputs: { nixpkgs: 'nixpkgs', 'otterwiki-source': 'otterwiki-source' },
      },
      nixpkgs: {
        locked: {
          type: 'github',
          rev: 'b3fe9581c9061c749abef42b6d4ee7b7c05c33fa',
        },
        original: {
          type: 'github',
          owner: 'NixOS',
          repo: 'nixpkgs',
          ...nixpkgsOriginal,
        },
      },
      'otterwiki-source': {
        locked: {
          type: 'github',
          rev: '623903665d38d7f1c2ef11df007e0e7f313e4cfc',
        },
        original: {
          type: 'github',
          owner: 'redimp',
          repo: 'otterwiki',
          ref: 'v2.24.1',
        },
      },
    },
    root: 'root',
    version: 7,
  };
  fs.readLocalFile.mockResolvedValueOnce(JSON.stringify(flakeLock));
  const extracted = (await nix.extractPackageFile('', 'flake.nix'))!;
  const deps = extracted.deps.map((dep) => ({
    ...dep,
    updates: coerceArray(updates[dep.depName!]),
  }));
  const config = {
    ...getConfig(),
    nix: { enabled: true },
    lockFileMaintenance: { enabled: lockFileMaintenance },
  };
  return flattenUpdates(config, {
    nix: [{ packageFile: 'flake.nix', lockFiles: extracted.lockFiles, deps }],
  });
}

describe('modules/manager/nix/integration', () => {
  let config: BranchConfig;

  beforeEach(() => {
    config = {
      baseBranch: 'base-branch',
      manager: 'nix',
      branchName: 'renovate/nixpkgs-digest',
      upgrades: [],
    };
    fs.getSiblingFileName.mockImplementation(
      (fileName, siblingName) => siblingName,
    );
  });

  it('regenerates flake.lock after rewriting a ref in flake.nix', async () => {
    const fileContent = codeBlock`
      {
        inputs.otterwiki-source.url = "github:redimp/otterwiki?ref=v2.24.1";
      }
    `;
    const newContent = fileContent.replace('v2.24.1', 'v2.26.0');
    git.getFile.mockResolvedValue(fileContent);
    const updateArtifacts = vi
      .spyOn(nix, 'updateArtifacts')
      .mockResolvedValueOnce([{ file: updatedLockFile }]);
    config.upgrades = await getUpgrades({
      'otterwiki-source': [
        { updateType: 'minor', newValue: 'v2.26.0', newVersion: 'v2.26.0' },
      ],
    });

    const result = await getUpdatedPackageFiles(config);

    expect(updateArtifacts).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        packageFileName: 'flake.nix',
        newPackageFileContent: newContent,
        updatedDeps: config.upgrades,
      }),
    );
    expect(result.updatedPackageFiles).toEqual([
      { type: 'addition', path: 'flake.nix', contents: newContent },
    ]);
    expect(result.updatedArtifacts).toEqual([updatedLockFile]);
    expect(result.artifactErrors).toEqual([]);
  });

  it('refreshes flake.lock through lock file maintenance without editing flake.nix', async () => {
    const fileContent = codeBlock`
      {
        inputs.nixpkgs.url = "github:NixOS/nixpkgs?ref=nixos-26.05";
      }
    `;
    git.getFile.mockResolvedValue(fileContent);
    const updateArtifacts = vi
      .spyOn(nix, 'updateArtifacts')
      .mockResolvedValueOnce([{ file: updatedLockFile }]);
    config.upgrades = await getUpgrades({}, { ref: 'nixos-26.05' }, true);
    config.isLockFileMaintenance = true;

    const result = await getUpdatedPackageFiles(config);

    expect(config.upgrades).toMatchObject([
      { updateType: 'lockFileMaintenance', lockFiles: ['flake.lock'] },
    ]);
    expect(updateArtifacts).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        packageFileName: 'flake.nix',
        newPackageFileContent: fileContent,
        updatedDeps: [],
        config: expect.objectContaining({ isLockFileMaintenance: true }),
      }),
    );
    expect(result.updatedPackageFiles).toEqual([]);
    expect(result.updatedArtifacts).toEqual([updatedLockFile]);
  });

  it.each`
    updateType  | newRef
    ${'digest'} | ${'nixos-26.05'}
    ${'minor'}  | ${'nixos-26.11'}
  `(
    'rewrites a pinned rev on a $updateType update',
    async ({ updateType, newRef }) => {
      const currentRev = 'b3fe9581c9061c749abef42b6d4ee7b7c05c33fa';
      const newRev = 'f3a73bcf5d1c5b75a66cf35a48957e30d41d647a';
      const fileContent = codeBlock`
        {
          inputs.nixpkgs.url = "github:NixOS/nixpkgs?ref=nixos-26.05&rev=${currentRev}";
        }
      `;
      const newContent = fileContent
        .replace('nixos-26.05', newRef)
        .replace(currentRev, newRev);
      git.getFile.mockResolvedValue(fileContent);
      const updateArtifacts = vi
        .spyOn(nix, 'updateArtifacts')
        .mockResolvedValueOnce([{ file: updatedLockFile }]);
      config.upgrades = await getUpgrades(
        {
          nixpkgs: [
            {
              updateType,
              newValue: newRef,
              newDigest: newRev,
            },
          ],
        },
        {
          ref: 'nixos-26.05',
          rev: currentRev,
        },
      );

      const result = await getUpdatedPackageFiles(config);

      expect(config.upgrades[0].isLockfileUpdate).toBeUndefined();
      expect(updateArtifacts).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ newPackageFileContent: newContent }),
      );
      expect(result.updatedPackageFiles).toEqual([
        { type: 'addition', path: 'flake.nix', contents: newContent },
      ]);
      expect(result.updatedArtifacts).toEqual([updatedLockFile]);
    },
  );

  it('does not regenerate artifacts for an unsupported version declaration', async () => {
    const fileContent = codeBlock`
      {
        inputs = {
          otterwiki-source = {
            flake = false;
            url = "github:redimp/otterwiki?ref=v2.24.1";
          };
        };
      }
    `;
    git.getFile.mockResolvedValue(fileContent);
    const updateArtifacts = vi.spyOn(nix, 'updateArtifacts');
    config.upgrades = await getUpgrades({
      'otterwiki-source': [
        {
          updateType: 'minor',
          newValue: 'v2.26.0',
          newVersion: 'v2.26.0',
        },
      ],
    });

    const result = await getUpdatedPackageFiles(config);

    expect(config.upgrades[0].isLockfileUpdate).toBeUndefined();
    expect(updateArtifacts).not.toHaveBeenCalled();
    expect(result.updatedPackageFiles).toEqual([]);
    expect(result.updatedArtifacts).toEqual([]);
  });
});
