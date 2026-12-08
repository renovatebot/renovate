import { codeBlock } from 'common-tags';
import type { Indent } from 'detect-indent';
import { Fixtures } from '~test/fixtures.ts';
import type { DefaultedRenovateConfig } from '~test/util.ts';
import { fs, partial, scm } from '~test/util.ts';
import { getConfig } from '../../../../config/defaults.ts';
import { GlobalConfig } from '../../../../config/global.ts';
import { applyRepoConfigDefaults } from '../../init/defaults.ts';
import { createConfigMigrationBranch } from './create.ts';
import type { MigratedData } from './migrated-data.ts';
import { MigratedDataFactory } from './migrated-data.ts';

vi.mock('../../../../util/fs/index.ts');

describe('workers/repository/config-migration/branch/create', () => {
  const raw = Fixtures.getJsonc('./renovate.json');
  const indent = '  ';
  const renovateConfig = `${JSON.stringify(raw, undefined, indent)}\n`;
  const filename = 'renovate.json';
  const prettierSpy = vi.spyOn(MigratedDataFactory, 'applyPrettierFormatting');

  let config: DefaultedRenovateConfig;
  let migratedConfigData: MigratedData;

  beforeEach(() => {
    GlobalConfig.reset();
    config = applyRepoConfigDefaults(getConfig());
    config.baseBranch = 'dev';
    config.defaultBranch = 'master';
    migratedConfigData = {
      content: renovateConfig,
      filename,
      indent: partial<Indent>(),
    };
    prettierSpy.mockResolvedValueOnce(migratedConfigData.content);
  });

  describe('createConfigMigrationBranch', () => {
    it('applies the default commit message', async () => {
      await createConfigMigrationBranch(config, migratedConfigData);
      expect(scm.checkoutBranch).toHaveBeenCalledExactlyOnceWith(
        config.defaultBranch,
      );
      expect(scm.commitAndPush).toHaveBeenCalledExactlyOnceWith({
        branchName: 'renovate/migrate-config',
        baseBranch: 'dev',
        files: [
          {
            type: 'addition',
            path: 'renovate.json',
            contents: renovateConfig,
          },
        ],
        message: 'Migrate config renovate.json',
        platformCommit: 'auto',
        force: true,
        prTitle: 'Migrate Renovate config',
      });
    });

    it('applies supplied commit message', async () => {
      const message = 'We can migrate config if we want to, or we can not';

      config.commitMessage = message;

      await createConfigMigrationBranch(config, migratedConfigData);

      expect(scm.checkoutBranch).toHaveBeenCalledExactlyOnceWith(
        config.defaultBranch,
      );
      expect(scm.commitAndPush).toHaveBeenCalledExactlyOnceWith({
        branchName: 'renovate/migrate-config',
        baseBranch: 'dev',
        files: [
          {
            type: 'addition',
            path: 'renovate.json',
            contents: renovateConfig,
          },
        ],
        message,
        platformCommit: 'auto',
        force: true,
        prTitle: message,
      });
    });

    it('migrates renovate config in package.json', async () => {
      fs.readLocalFile.mockResolvedValueOnce(codeBlock`
        {
          "dependencies": {
            "xmldoc": "1.0.0"
          },
          "renovate": ${renovateConfig}
        }
      `);
      scm.getFileList.mockResolvedValueOnce([]);
      await createConfigMigrationBranch(config, {
        ...migratedConfigData,
        filename: 'package.json',
      });
      expect(scm.checkoutBranch).toHaveBeenCalledExactlyOnceWith(
        config.defaultBranch,
      );
      expect(scm.commitAndPush).toHaveBeenCalledExactlyOnceWith({
        branchName: 'renovate/migrate-config',
        baseBranch: 'dev',
        files: [
          {
            type: 'addition',
            path: 'renovate.json',
            contents: renovateConfig,
          },
          {
            type: 'addition',
            path: 'package.json',
            contents: '{"dependencies":{"xmldoc":"1.0.0"}}',
          },
        ],
        message: 'Migrate config renovate.json',
        platformCommit: 'auto',
        force: true,
        prTitle: 'Migrate Renovate config',
      });
    });

    it('leaves a package.json that carries no renovate config alone', async () => {
      fs.readLocalFile.mockResolvedValueOnce(codeBlock`
        {
          "dependencies": {
            "xmldoc": "1.0.0"
          }
        }
      `);
      scm.getFileList.mockResolvedValueOnce([]);

      await createConfigMigrationBranch(config, {
        ...migratedConfigData,
        filename: 'package.json',
      });

      expect(scm.commitAndPush).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          files: expect.arrayContaining([
            {
              type: 'addition',
              path: 'package.json',
              contents: '{"dependencies":{"xmldoc":"1.0.0"}}',
            },
          ]),
        }),
      );
    });

    it('applies the commitBody and commitTrailers values', async () => {
      config.commitBody = 'Signed Off: {{{gitAuthor}}}';
      config.commitTrailers = ['Signed-off-by: {{{gitAuthor}}}'];
      config.gitAuthor = 'Bot <bot@botland.com>';

      await createConfigMigrationBranch(config, migratedConfigData);

      expect(scm.commitAndPush).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          message:
            'Migrate config renovate.json\n\nSigned Off: Bot <bot@botland.com>',
          trailers: ['Signed-off-by: Bot <bot@botland.com>'],
        }),
      );
    });

    it('does not commit in dryRun mode', async () => {
      GlobalConfig.set({ dryRun: 'full' });

      const res = await createConfigMigrationBranch(config, migratedConfigData);

      expect(res).toBeNull();
      expect(scm.checkoutBranch).not.toHaveBeenCalled();
      expect(scm.commitAndPush).not.toHaveBeenCalled();
    });

    describe('applies the commitMessagePrefix value', () => {
      it('to the default commit message', async () => {
        config.commitMessagePrefix = 'PREFIX:';
        config.commitMessage = '';

        const message = `PREFIX: migrate config renovate.json`;
        await createConfigMigrationBranch(config, migratedConfigData);

        expect(scm.checkoutBranch).toHaveBeenCalledExactlyOnceWith(
          config.defaultBranch,
        );
        expect(scm.commitAndPush).toHaveBeenCalledExactlyOnceWith({
          branchName: 'renovate/migrate-config',
          baseBranch: 'dev',
          files: [
            {
              type: 'addition',
              path: 'renovate.json',
              contents: renovateConfig,
            },
          ],
          message,
          platformCommit: 'auto',
          force: true,
          prTitle: 'PREFIX: migrate Renovate config',
        });
      });
    });

    describe('applies semanticCommit prefix', () => {
      it('to the default commit message', async () => {
        const prefix = 'chore(config)';
        const message = `${prefix}: migrate config renovate.json`;

        config.semanticCommits = 'enabled';

        await createConfigMigrationBranch(config, migratedConfigData);

        expect(scm.checkoutBranch).toHaveBeenCalledExactlyOnceWith(
          config.defaultBranch,
        );
        expect(scm.commitAndPush).toHaveBeenCalledExactlyOnceWith({
          branchName: 'renovate/migrate-config',
          baseBranch: 'dev',
          files: [
            {
              type: 'addition',
              path: 'renovate.json',
              contents: renovateConfig,
            },
          ],
          message,
          platformCommit: 'auto',
          force: true,
          prTitle: `${prefix}: migrate Renovate config`,
        });
      });

      it('uses user defined semantic commit type', async () => {
        const prefix = 'type(config)';
        const message = `${prefix}: migrate config renovate.json`;

        config.semanticCommits = 'enabled';
        config.semanticCommitType = 'type';

        await createConfigMigrationBranch(config, migratedConfigData);

        expect(scm.checkoutBranch).toHaveBeenCalledExactlyOnceWith(
          config.defaultBranch,
        );
        expect(scm.commitAndPush).toHaveBeenCalledExactlyOnceWith({
          branchName: 'renovate/migrate-config',
          baseBranch: 'dev',
          files: [
            {
              type: 'addition',
              path: 'renovate.json',
              contents: renovateConfig,
            },
          ],
          message,
          platformCommit: 'auto',
          force: true,
          prTitle: `${prefix}: migrate Renovate config`,
        });
      });
    });
  });
});
