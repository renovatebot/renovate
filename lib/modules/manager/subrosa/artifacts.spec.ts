import { fs } from '~test/util.ts';
import { exec } from '../../../util/exec/index.ts';
import type { UpdateArtifact } from '../types.ts';
import { updateArtifacts } from './artifacts.ts';

vi.mock('../../../util/fs/index.ts');
vi.mock('../../../util/exec/index.ts');

const input: UpdateArtifact = {
  packageFileName: 'subrosa.toml',
  newPackageFileContent: '[deps]\nshlex = "1"\n',
  updatedDeps: [{ depName: 'shlex', newVersion: '1.3.0' }],
  config: {},
};
const old = '[package."shlex 1"]\nversion = "1.1.0"';
const fixed = '[package."shlex 1"]\nversion = "1.3.0"';

describe('modules/manager/subrosa/artifacts', () => {
  beforeEach(() => {
    fs.findLocalSiblingOrParent.mockResolvedValue('subrosa.lock');
    fs.readLocalDirectory.mockResolvedValue([
      'subrosa.lock',
      'subrosa.old.lock',
    ]);
  });

  it('returns each changed lock after one native resolution', async () => {
    fs.readLocalFile
      .mockResolvedValueOnce(old)
      .mockResolvedValueOnce(old)
      .mockResolvedValueOnce(fixed)
      .mockResolvedValueOnce(fixed);
    await expect(updateArtifacts(input)).resolves.toEqual([
      { file: { type: 'addition', path: 'subrosa.lock', contents: fixed } },
      { file: { type: 'addition', path: 'subrosa.old.lock', contents: fixed } },
    ]);
    expect(exec).toHaveBeenCalledExactlyOnceWith(
      'sr update -- shlex',
      expect.any(Object),
    );
  });

  it('reports a proposed version refused by native policy', async () => {
    fs.readLocalFile.mockResolvedValue(old);
    await expect(updateArtifacts(input)).resolves.toMatchObject([
      {
        artifactError: {
          fileName: 'subrosa.lock',
          stderr: expect.stringContaining('shlex 1.3.0'),
        },
      },
    ]);
  });
});
