import type { Indent } from 'detect-indent';
import JSON5 from 'json5';
import { Fixtures } from '~test/fixtures.ts';
import type { DefaultedRenovateConfig } from '~test/util.ts';
import { git, partial, scm } from '~test/util.ts';
import { getConfig } from '../../../../config/defaults.ts';
import { GlobalConfig } from '../../../../config/global.ts';
import { applyRepoConfigDefaults } from '../../init/defaults.ts';
import type { MigratedData } from './migrated-data.ts';
import { MigratedDataFactory } from './migrated-data.ts';
import { jsonStripWhitespaces, rebaseMigrationBranch } from './rebase.ts';

const formattedMigratedData = Fixtures.getJson(
  './migrated-data-formatted.json',
);

describe('workers/repository/config-migration/branch/rebase', () => {
  const prettierSpy = vi.spyOn(MigratedDataFactory, 'applyPrettierFormatting');

  beforeEach(() => {
    GlobalConfig.set({
      localDir: '',
    });
  });

  describe('rebaseMigrationBranch()', () => {
    const repoConfig = Fixtures.getJsonc('./renovate.json');
    const indent = '  ';
    const renovateConfigJson = `${JSON.stringify(repoConfig, undefined, indent)}\n`;
    const renovateConfigJson5 = `${JSON5.stringify(repoConfig, undefined, indent)}\n`;
    let config: DefaultedRenovateConfig;
    const migratedConfigData: MigratedData = {
      content: '',
      filename: '',
      indent: partial<Indent>(),
    };

    beforeEach(() => {
      config = applyRepoConfigDefaults({
        ...getConfig(),
        repository: 'some/repo',
        baseBranch: 'dev',
        defaultBranch: 'master',
      });
    });

    it.each([
      ['renovate.json', renovateConfigJson],
      ['renovate.json5', renovateConfigJson5],
    ])(
      'does nothing if branch is up to date (%s)',
      async (filename, rawConfig) => {
        git.getFile.mockResolvedValueOnce(rawConfig);
        migratedConfigData.filename = filename;
        migratedConfigData.content = rawConfig;

        await rebaseMigrationBranch(config, migratedConfigData);

        expect(scm.checkoutBranch).toHaveBeenCalledTimes(0);
        expect(scm.commitAndPush).toHaveBeenCalledTimes(0);
        expect(git.getFile).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      ['renovate.json', renovateConfigJson],
      ['renovate.json5', renovateConfigJson5],
    ])('rebases migration branch (%s)', async (filename, rawConfig) => {
      scm.isBranchBehindBase.mockResolvedValueOnce(true);
      prettierSpy.mockResolvedValueOnce('');
      migratedConfigData.filename = filename;
      migratedConfigData.content = rawConfig;

      await rebaseMigrationBranch(config, migratedConfigData);

      expect(scm.checkoutBranch).toHaveBeenCalledExactlyOnceWith(
        config.defaultBranch,
      );
      expect(scm.commitAndPush).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['renovate.json', renovateConfigJson],
      ['renovate.json5', renovateConfigJson5],
    ])(
      'applies prettier formatting when rebasing the migration branch (%s)',
      async (filename, rawConfig) => {
        const formatted = formattedMigratedData.content;
        prettierSpy.mockResolvedValueOnce(formattedMigratedData.content);
        scm.isBranchBehindBase.mockResolvedValueOnce(true);
        migratedConfigData.filename = filename;
        migratedConfigData.content = rawConfig;

        await rebaseMigrationBranch(config, migratedConfigData);

        expect(scm.checkoutBranch).toHaveBeenCalledExactlyOnceWith(
          config.defaultBranch,
        );
        expect(scm.commitAndPush).toHaveBeenCalledTimes(1);
        expect(scm.commitAndPush).toHaveBeenCalledExactlyOnceWith({
          branchName: 'renovate/migrate-config',
          files: [
            {
              type: 'addition',
              path: filename,
              contents: formatted,
            },
          ],
          message: `Migrate config ${filename}`,
          platformCommit: 'auto',
          baseBranch: 'dev',
          prTitle: 'Migrate Renovate config',
        });
      },
    );

    it.each([
      ['renovate.json', renovateConfigJson],
      ['renovate.json5', renovateConfigJson5],
    ])(
      'does not rebases migration branch when in dryRun is on (%s)',
      async (filename, rawConfig) => {
        GlobalConfig.set({
          dryRun: 'full',
        });
        scm.isBranchBehindBase.mockResolvedValueOnce(true);
        migratedConfigData.filename = filename;
        migratedConfigData.content = rawConfig;

        await rebaseMigrationBranch(config, migratedConfigData);

        expect(scm.checkoutBranch).toHaveBeenCalledTimes(0);
        expect(scm.commitAndPush).toHaveBeenCalledTimes(0);
      },
    );
  });

  describe('jsonStripWhiteSpaces()', () => {
    it('should strip white spaces from json', () => {
      const formattedJson = JSON.stringify(formattedMigratedData, null, '  ');
      const strippedJson = jsonStripWhitespaces(formattedJson);
      // check if the white spaces were removed or not
      expect(strippedJson).toBe(JSON.stringify(formattedMigratedData));
    });
  });
});
