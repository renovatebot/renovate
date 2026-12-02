import { codeBlock } from 'common-tags';
import { fs, scm } from '~test/util.ts';
import { getIncludingConfigFiles } from './include-tree.ts';

vi.mock('../../../util/fs/index.ts');

describe('modules/manager/mise/include-tree', () => {
  describe('getIncludingConfigFiles()', () => {
    it('returns the config files which include the file with a local path', async () => {
      const files: Record<string, string | null> = {
        'apps/a/.config/mise.toml': 'include = ["../../../toolsets/node.toml"]',
        'apps/b/mise.toml': codeBlock`
          include = [
            "git::https://github.com/org/cfg.git//toolsets/node.toml?ref=v1.0.0",
            "zip::https://example.com/toolsets/node.toml",
            "/toolsets/node.toml",
            " ../../toolsets/node.toml ",
            "../../toolsets/node.toml",
          ]
        `,
        'apps/c/mise.toml': 'include = ["../../toolsets/python.toml"]',
        'apps/d/mise.toml': '[tools]\nnode = "24"',
        'apps/e/mise.toml': 'include = "not an array"',
        'apps/f/mise.toml': 'not toml = = =',
        'apps/g/mise.toml': null,
        'apps/h/mise.toml': codeBlock`
          include = [
            " ../../toolsets/node.toml ",
            "../../../toolsets/node.toml",
          ]
        `,
        'toolsets/node.toml': 'include = ["node.toml"]',
      };
      scm.getFileList.mockResolvedValue([...Object.keys(files), 'README.md']);
      fs.readLocalFile.mockImplementation((file) =>
        Promise.resolve(files[file] ?? null),
      );

      const res = await getIncludingConfigFiles('toolsets/node.toml');

      expect(res).toEqual(['apps/a/.config/mise.toml', 'apps/b/mise.toml']);
      expect(fs.readLocalFile).not.toHaveBeenCalledWith(
        'toolsets/node.toml',
        'utf8',
      );
    });

    it('returns an empty list when nothing includes the file', async () => {
      scm.getFileList.mockResolvedValue(['mise.toml']);
      fs.readLocalFile.mockResolvedValue('[tools]\nnode = "24"');

      await expect(
        getIncludingConfigFiles('tools/shared.toml'),
      ).resolves.toEqual([]);
    });
  });
});
