import { fs } from '~test/util.ts';
import { extractPackageFile, updateDependency } from './extract.ts';
import { updateLockedDependency } from './locks.ts';

vi.mock('../../../util/fs/index.ts');

const manifest = `[deps]
alias = [{ package = 'shlex', version = '1', when = 'cfg(unix)' }, { package = 'shlex', version = '2', when = 'cfg(windows)' }]
private = { version = '1', registry = 'internal' }
[domains.old.deps]
shared = '1'
[crates.worker.deps.helper]
version = '1'
[test-deps]
alias = '1'
`;

describe('modules/manager/subrosa/extract', () => {
  it('changes only the selected requirement in its native scope', async () => {
    fs.findLocalSiblingOrParent.mockResolvedValue('subrosa.lock');
    fs.readLocalDirectory.mockResolvedValue(['subrosa.lock', 'Cargo.lock']);
    fs.readLocalFile.mockResolvedValue(
      '[package."shlex 1"]\nversion = "1.1.0"',
    );
    const result = await extractPackageFile(manifest, 'subrosa.toml');
    expect(result?.lockFiles).toEqual(['subrosa.lock']);
    expect(
      result?.deps.map((d) => [d.depType, d.depName, d.currentValue]),
    ).toEqual([
      ['deps', 'alias', '1'],
      ['deps', 'alias', '2'],
      ['deps', 'private', '1'],
      ['domains.old.deps', 'shared', '1'],
      ['crates.worker.deps', 'helper', '1'],
      ['test-deps', 'alias', '1'],
    ]);
    expect(result?.deps[0].lockedVersion).toBe('1.1.0');
    expect(result?.deps[1].lockedVersion).toBeUndefined();
    expect(result?.deps[2].skipReason).toBe('unknown-registry');
    expect(
      updateDependency({
        fileContent: manifest,
        packageFile: 'subrosa.toml',
        upgrade: {
          depName: 'alias',
          depType: 'deps',
          currentValue: '2',
          newValue: '3',
          managerData: { index: 1 },
        },
      }),
    ).toBe(manifest.replace("version = '2'", "version = '3'"));
  });

  it('includes compiler solutions and excludes versions from a different registry', () => {
    const config = {
      packageFile: 'subrosa.toml',
      lockFile: 'subrosa.old.lock',
      lockFileContent:
        '[solution."1.78"."shlex 1"]\nversion="1.2.0"\n[package."shlex 2 (registry private)"]\nversion="2.0.0"\n',
      depName: 'shlex',
      currentVersion: '1.0.0',
      newVersion: '1.2.0',
    };
    expect(updateLockedDependency(config)).toEqual({
      status: 'already-updated',
    });
    expect(updateLockedDependency({ ...config, newVersion: '2.0.0' })).toEqual({
      status: 'unsupported',
    });
  });
});
