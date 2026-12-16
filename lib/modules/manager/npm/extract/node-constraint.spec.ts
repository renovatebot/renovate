import { fs } from '~test/util.ts';
import type { PackageFile } from '../../types.ts';
import type { NpmManagerData } from '../types.ts';
import { setNodeConstraint } from './node-constraint.ts';

vi.mock('../../../../util/fs/index.ts');

describe('modules/manager/npm/extract/node-constraint', () => {
  it('stores the constraint of the .nvmrc for the package files of a lock file', async () => {
    const files: Record<string, string> = {
      'a/.nvmrc': 'v20\n',
      'a/package.json': '{"engines":{"node":">=18"}}',
    };
    fs.readLocalFile.mockImplementation((file) =>
      Promise.resolve(files[file] ?? null),
    );
    const packageFiles: Partial<PackageFile<NpmManagerData>>[] = [
      { packageFile: 'a/package.json', managerData: { npmLock: 'a/p.json' } },
      {
        packageFile: 'a/b/package.json',
        managerData: { pnpmLockFile: 'a/pnpm-lock.yaml' },
      },
      { packageFile: 'c/package.json', managerData: { npmLock: 'c/p.json' } },
      { packageFile: 'd/package.json', managerData: {} },
      { packageFile: 'e/package.json' },
    ];
    await setNodeConstraint(packageFiles);
    expect(packageFiles.map((p) => p.managerData?.nodeConstraint)).toEqual([
      '20',
      '20',
      undefined,
      undefined,
      undefined,
    ]);
    // one derivation per lock file directory
    expect(fs.readLocalFile).toHaveBeenCalledWith('a/.nvmrc', 'utf8');
    expect(
      fs.readLocalFile.mock.calls.filter(([f]) => f === 'a/.nvmrc'),
    ).toHaveLength(1);
  });
});
