import { mkdir, symlink, writeFile } from 'node:fs/promises';
import tmp from 'tmp-promise';
import upath from 'upath';
import { GlobalConfig } from '../../../../config/global.ts';
import type { PackageFile } from '../../types.ts';
import type { NpmManagerData } from '../types.ts';
import { detectPnpmWorkspaces } from './pnpm.ts';

async function createFiles(
  root: string,
  files: Record<string, string>,
): Promise<void> {
  for (const [file, content] of Object.entries(files)) {
    const fileName = upath.join(root, file);
    await mkdir(upath.dirname(fileName), { recursive: true });
    await writeFile(fileName, content);
  }
}

// The root package.json is matched by any workspace package, as the lookup
// compares path suffixes.
const packageFileNames = [
  'package.json',
  'a/package.json',
  'a/nested/package.json',
  'a/node_modules/dep/package.json',
  'b/package.json',
  'bower_components/x/package.json',
  'sub/package.json',
  'sub/p/package.json',
  'sub/q/package.json',
  'test/t/package.json',
  'tests/u/package.json',
];

async function detect(
  workspaceYaml: string,
  workspaceYamlPath = 'pnpm-workspace.yaml',
  names = packageFileNames,
): Promise<Record<string, string | undefined>> {
  await createFiles(GlobalConfig.get('localDir'), {
    [workspaceYamlPath]: workspaceYaml,
    [upath.join(upath.dirname(workspaceYamlPath), 'pnpm-lock.yaml')]:
      'lockfileVersion: 9.0\n',
  });
  const packageFiles: Partial<PackageFile<NpmManagerData>>[] = names.map(
    (packageFile) => ({ packageFile }),
  );
  await detectPnpmWorkspaces(packageFiles);
  return Object.fromEntries(
    packageFiles.map((p) => [p.packageFile!, p.managerData?.pnpmLockFile]),
  );
}

describe('modules/manager/npm/extract/pnpm-workspace-packages', () => {
  let localDir: tmp.DirectoryResult;

  beforeEach(async () => {
    localDir = await tmp.dir({ unsafeCleanup: true });
    // detectPnpmWorkspaces matches path suffixes, so a random temp dir name
    // ending in a package dir name such as "a" would match by accident.
    const workspaceRoot = upath.join(localDir.path, 'repo');
    GlobalConfig.set({ localDir: workspaceRoot });
    await createFiles(
      workspaceRoot,
      Object.fromEntries(packageFileNames.map((name) => [name, '{}'])),
    );
  });

  afterEach(async () => {
    await localDir.cleanup();
  });

  it('matches every package except node_modules and bower_components without a packages list', async () => {
    await expect(detect('{}\n')).resolves.toEqual({
      'package.json': 'pnpm-lock.yaml',
      'a/package.json': 'pnpm-lock.yaml',
      'a/nested/package.json': 'pnpm-lock.yaml',
      'a/node_modules/dep/package.json': undefined,
      'b/package.json': 'pnpm-lock.yaml',
      'bower_components/x/package.json': undefined,
      'sub/package.json': 'pnpm-lock.yaml',
      'sub/p/package.json': 'pnpm-lock.yaml',
      'sub/q/package.json': 'pnpm-lock.yaml',
      'test/t/package.json': 'pnpm-lock.yaml',
      'tests/u/package.json': 'pnpm-lock.yaml',
    });
  });

  it('matches no package for an empty packages list', async () => {
    await expect(detect('packages: []\n')).resolves.toEqual({
      'package.json': undefined,
      'a/package.json': undefined,
      'a/nested/package.json': undefined,
      'a/node_modules/dep/package.json': undefined,
      'b/package.json': undefined,
      'bower_components/x/package.json': undefined,
      'sub/package.json': undefined,
      'sub/p/package.json': undefined,
      'sub/q/package.json': undefined,
      'test/t/package.json': undefined,
      'tests/u/package.json': undefined,
    });
  });

  it('matches packages by direct and recursive patterns', async () => {
    await expect(detect('packages:\n  - a\n  - "sub/*"\n')).resolves.toEqual({
      'package.json': 'pnpm-lock.yaml',
      'a/package.json': 'pnpm-lock.yaml',
      'a/nested/package.json': undefined,
      'a/node_modules/dep/package.json': undefined,
      'b/package.json': undefined,
      'bower_components/x/package.json': undefined,
      'sub/package.json': undefined,
      'sub/p/package.json': 'pnpm-lock.yaml',
      'sub/q/package.json': 'pnpm-lock.yaml',
      'test/t/package.json': undefined,
      'tests/u/package.json': undefined,
    });
    await expect(detect('packages:\n  - "a/**"\n')).resolves.toEqual({
      'package.json': 'pnpm-lock.yaml',
      'a/package.json': 'pnpm-lock.yaml',
      'a/nested/package.json': 'pnpm-lock.yaml',
      'a/node_modules/dep/package.json': undefined,
      'b/package.json': undefined,
      'bower_components/x/package.json': undefined,
      'sub/package.json': undefined,
      'sub/p/package.json': undefined,
      'sub/q/package.json': undefined,
      'test/t/package.json': undefined,
      'tests/u/package.json': undefined,
    });
  });

  it('applies negated patterns', async () => {
    await expect(
      detect(
        'packages:\n  - "**"\n  - "!a/**"\n  - "!**/test/**"\n  - "!sub/q"\n',
      ),
    ).resolves.toEqual({
      'package.json': 'pnpm-lock.yaml',
      'a/package.json': undefined,
      'a/nested/package.json': undefined,
      'a/node_modules/dep/package.json': undefined,
      'b/package.json': 'pnpm-lock.yaml',
      'bower_components/x/package.json': undefined,
      'sub/package.json': 'pnpm-lock.yaml',
      'sub/p/package.json': 'pnpm-lock.yaml',
      'sub/q/package.json': undefined,
      'test/t/package.json': undefined,
      'tests/u/package.json': 'pnpm-lock.yaml',
    });
  });

  it('matches the workspace root only when it is selected', async () => {
    await expect(detect('packages:\n  - "."\n')).resolves.toEqual({
      'package.json': 'pnpm-lock.yaml',
      'a/package.json': undefined,
      'a/nested/package.json': undefined,
      'a/node_modules/dep/package.json': undefined,
      'b/package.json': undefined,
      'bower_components/x/package.json': undefined,
      'sub/package.json': undefined,
      'sub/p/package.json': undefined,
      'sub/q/package.json': undefined,
      'test/t/package.json': undefined,
      'tests/u/package.json': undefined,
    });
  });

  it('resolves patterns relative to the workspace file', async () => {
    await expect(
      detect('packages:\n  - "./*"\n', 'sub/pnpm-workspace.yaml'),
    ).resolves.toEqual({
      'package.json': undefined,
      'a/package.json': undefined,
      'a/nested/package.json': undefined,
      'a/node_modules/dep/package.json': undefined,
      'b/package.json': undefined,
      'bower_components/x/package.json': undefined,
      'sub/package.json': undefined,
      'sub/p/package.json': 'sub/pnpm-lock.yaml',
      'sub/q/package.json': 'sub/pnpm-lock.yaml',
      'test/t/package.json': undefined,
      'tests/u/package.json': undefined,
    });
  });

  it('matches packages in symlinked directories', async () => {
    const root = GlobalConfig.get('localDir');
    await createFiles(root, {
      'shared/one/package.json': '{}',
      'shared/two/package.json': '{}',
    });
    await mkdir(upath.join(root, 'deep'));
    // Junctions need absolute targets and no privileges on Windows; other
    // platforms create plain symlinks.
    await symlink(
      upath.join(root, 'shared/one'),
      upath.join(root, 'sub/link'),
      'junction',
    );
    await symlink(
      upath.join(root, 'shared'),
      upath.join(root, 'deep/shared'),
      'junction',
    );

    await expect(
      detect('packages:\n  - "sub/*"\n  - "deep/**"\n', undefined, [
        'b/package.json',
        'sub/p/package.json',
        'sub/link/package.json',
        'deep/shared/two/package.json',
      ]),
    ).resolves.toEqual({
      'b/package.json': undefined,
      'sub/p/package.json': 'pnpm-lock.yaml',
      'sub/link/package.json': 'pnpm-lock.yaml',
      'deep/shared/two/package.json': 'pnpm-lock.yaml',
    });
  });
});
