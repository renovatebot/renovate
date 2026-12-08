import type { Indent } from 'detect-indent';
import type { RequestError, Response } from 'got';
import { mock } from 'vitest-mock-extended';
import { Fixtures } from '~test/fixtures.ts';
import type { DefaultedRenovateConfig } from '~test/util.ts';
import { partial, platform, scm } from '~test/util.ts';
import { getConfig } from '../../../../config/defaults.ts';
import { GlobalConfig } from '../../../../config/global.ts';
import { logger } from '../../../../logger/index.ts';
import type { Pr } from '../../../../modules/platform/index.ts';
import { hashBody } from '../../../../modules/platform/pr-body.ts';
import { applyRepoConfigDefaults } from '../../init/defaults.ts';
import { ConfigMigrationCommitMessageFactory } from '../branch/commit-message.ts';
import type { MigratedData } from '../branch/migrated-data.ts';
import { ensureConfigMigrationPr } from './index.ts';

describe('workers/repository/config-migration/pr/index', () => {
  const spy = platform.massageMarkdown;
  const { configFileName, migratedContent } = Fixtures.getJson(
    './migrated-data.json',
  );
  const prTitle = new ConfigMigrationCommitMessageFactory(
    partial<DefaultedRenovateConfig>(),
    configFileName,
  ).getPrTitle();
  const migratedData: MigratedData = {
    content: migratedContent,
    filename: configFileName,
    indent: partial<Indent>(),
  };
  let config: DefaultedRenovateConfig;

  beforeEach(() => {
    GlobalConfig.reset();

    config = applyRepoConfigDefaults({
      ...getConfig(),
      configMigration: true,
      defaultBranch: 'main',
      description: [],
    });
  });

  describe('ensureConfigMigrationPr()', () => {
    beforeEach(() => {
      spy.mockImplementation((input) => input);
      platform.createPr.mockResolvedValueOnce(partial<Pr>());
    });

    let createPrBody: string;
    let hash: string;

    it('creates PR', async () => {
      await ensureConfigMigrationPr(config, migratedData);
      expect(platform.getBranchPr).toHaveBeenCalledTimes(1);
      expect(platform.createPr).toHaveBeenCalledTimes(1);
      createPrBody = platform.createPr.mock.calls[0][0].prBody;
    });

    it('creates PR with default PR title', async () => {
      await ensureConfigMigrationPr(config, migratedData);
      expect(platform.getBranchPr).toHaveBeenCalledTimes(1);
      expect(platform.createPr).toHaveBeenCalledTimes(1);
      createPrBody = platform.createPr.mock.calls[0][0].prBody;
    });

    it('Founds an open PR and as it is up to date and returns', async () => {
      hash = hashBody(createPrBody);
      platform.getBranchPr.mockResolvedValueOnce(
        mock<Pr>({ bodyStruct: { hash }, title: prTitle }),
      );
      await ensureConfigMigrationPr(config, migratedData);
      expect(platform.updatePr).toHaveBeenCalledTimes(0);
      expect(platform.createPr).toHaveBeenCalledTimes(0);
    });

    it('Founds an open PR and updates it', async () => {
      platform.getBranchPr.mockResolvedValueOnce(
        mock<Pr>({ bodyStruct: { hash: '' } }),
      );
      await ensureConfigMigrationPr(config, migratedData);
      expect(platform.updatePr).toHaveBeenCalledTimes(1);
      expect(platform.createPr).toHaveBeenCalledTimes(0);
    });

    it('updates an open PR with unexpected PR title', async () => {
      hash = hashBody(createPrBody);
      platform.getBranchPr.mockResolvedValueOnce(
        mock<Pr>({ bodyStruct: { hash }, title: 'unexpected PR title' }),
      );
      await ensureConfigMigrationPr(config, migratedData);
      expect(platform.updatePr).toHaveBeenCalledTimes(1);
      expect(platform.updatePr.mock.calls[0][0]).toMatchObject({ prTitle });
      expect(platform.createPr).toHaveBeenCalledTimes(0);
    });

    it('Dry runs and does not update out of date PR', async () => {
      GlobalConfig.set({
        dryRun: 'full',
      });
      platform.getBranchPr.mockResolvedValueOnce(
        mock<Pr>({ bodyStruct: { hash: '' } }),
      );
      await ensureConfigMigrationPr(config, migratedData);
      expect(platform.updatePr).toHaveBeenCalledTimes(0);
      expect(platform.createPr).toHaveBeenCalledTimes(0);

      expect(logger.debug).toHaveBeenCalledWith('Found open migration PR');
      expect(logger.debug).not.toHaveBeenLastCalledWith(
        `does not need updating`,
      );
      expect(logger.info).toHaveBeenLastCalledWith(
        'DRY-RUN: Would update migration PR',
      );
    });

    it('Creates PR in dry run mode', async () => {
      GlobalConfig.set({
        dryRun: 'full',
      });
      await ensureConfigMigrationPr(config, migratedData);
      expect(platform.getBranchPr).toHaveBeenCalledTimes(1);
      expect(platform.createPr).toHaveBeenCalledTimes(0);
      expect(logger.info).toHaveBeenLastCalledWith(
        'DRY-RUN: Would create migration PR',
      );
    });

    it('creates PR with labels', async () => {
      await ensureConfigMigrationPr(
        {
          ...config,
          labels: ['label'],
          addLabels: ['label', 'additional-label'],
        },
        migratedData,
      );
      expect(platform.createPr).toHaveBeenCalledTimes(1);
      expect(platform.createPr.mock.calls[0][0].labels).toEqual([
        'additional-label',
        'label',
      ]);
    });

    it('creates PR with empty footer and header', async () => {
      await ensureConfigMigrationPr(
        {
          ...config,
          prHeader: '',
          prFooter: '',
        },
        migratedData,
      );
      expect(platform.createPr).toHaveBeenCalledTimes(1);
      const prBody = platform.createPr.mock.calls[0][0].prBody;
      // empty header: no separating newlines are added
      expect(prBody).toStartWith(
        'The Renovate config in this repository needs migrating.',
      );
      // empty footer: no separator is added
      expect(prBody).toEndWith(
        '[request help here](https://github.com/renovatebot/renovate/discussions).\n\n',
      );
    });

    it('creates PR with no footer configured', async () => {
      await ensureConfigMigrationPr(
        partial<DefaultedRenovateConfig>({ ...config, prFooter: undefined }),
        migratedData,
      );

      expect(platform.createPr).toHaveBeenCalledTimes(1);
      const prBody = platform.createPr.mock.calls[0][0].prBody;
      expect(prBody).not.toContain('\n---\n');
    });

    it('creates PR for JSON5 config file', async () => {
      await ensureConfigMigrationPr(config, {
        content: migratedContent,
        filename: 'renovate.json5',
        indent: partial<Indent>(),
      });
      expect(platform.createPr).toHaveBeenCalledTimes(1);
      const prBody = platform.createPr.mock.calls[0][0].prBody;
      expect(prBody).toContain(
        '#### [PLEASE NOTE](https://docs.renovatebot.com/configuration-options#configmigration): JSON5 config file migrated! All comments & trailing commas were removed.',
      );
      expect(prBody).toStartWith(
        'The Renovate config in this repository needs migrating.',
      );
    });

    it('creates PR with footer and header with trailing and leading newlines', async () => {
      await ensureConfigMigrationPr(
        {
          ...config,
          prHeader: '\r\r\nThis should not be the first line of the PR',
          prFooter:
            'There should be several empty lines at the end of the PR\r\n\n\n',
        },
        migratedData,
      );
      expect(platform.createPr).toHaveBeenCalledTimes(1);
      const prBody = platform.createPr.mock.calls[0][0].prBody;
      // leading newlines of the header are kept, as are the two separating ones
      expect(prBody).toStartWith(
        '\r\r\nThis should not be the first line of the PR\n\n',
      );
      // trailing newlines of the footer are kept
      expect(prBody).toEndWith(
        '---\n\nThere should be several empty lines at the end of the PR\r\n\n\n',
      );
    });

    it('creates non-semantic PR title', async () => {
      await ensureConfigMigrationPr(
        {
          ...config,
          prHeader: '\r\r\nThis should not be the first line of the PR',
          prFooter:
            'There should be several empty lines at the end of the PR\r\n\n\n',
        },
        migratedData,
      );
      expect(platform.createPr).toHaveBeenCalledTimes(1);
      expect(platform.createPr.mock.calls[0][0].prTitle).toBe(
        'Migrate Renovate config',
      );
    });

    it('creates semantic PR title', async () => {
      await ensureConfigMigrationPr(
        {
          ...config,
          commitMessagePrefix: '',
          semanticCommits: 'enabled',
          prHeader: '\r\r\nThis should not be the first line of the PR',
          prFooter:
            'There should be several empty lines at the end of the PR\r\n\n\n',
        },
        migratedData,
      );
      expect(platform.createPr).toHaveBeenCalledTimes(1);
      expect(platform.createPr.mock.calls[0][0].prTitle).toBe(
        'chore(config): migrate Renovate config',
      );
    });

    it('creates PR with footer and header using templating', async () => {
      config.baseBranch = 'some-branch';
      config.repository = 'test';
      await ensureConfigMigrationPr(
        {
          ...config,
          prHeader: 'This is a header for platform:{{platform}}',
          prFooter:
            'And this is a footer for repository:{{repository}} baseBranch:{{baseBranch}}',
        },
        migratedData,
      );
      expect(platform.createPr).toHaveBeenCalledTimes(1);
      const prBody = platform.createPr.mock.calls[0][0].prBody;
      expect(prBody).toStartWith('This is a header for platform:github\n\n');
      expect(prBody).toEndWith(
        '---\n\nAnd this is a footer for repository:test baseBranch:some-branch',
      );
    });
  });

  describe('ensureConfigMigrationPr() throws', () => {
    const response = partial<Response>({ statusCode: 422 });
    const err = partial<RequestError>({ response });

    beforeEach(() => {
      GlobalConfig.reset();
      scm.deleteBranch.mockResolvedValue();
    });

    it('throws when trying to create a new PR', async () => {
      platform.createPr.mockRejectedValueOnce(err);
      await expect(ensureConfigMigrationPr(config, migratedData)).toReject();
      expect(scm.deleteBranch).toHaveBeenCalledTimes(0);
    });

    it('deletes branch when PR already exists but cannot find it', async () => {
      response.body = {
        errors: [{ message: 'A pull request already exists' }],
      };
      platform.createPr.mockRejectedValue(err);
      await expect(ensureConfigMigrationPr(config, migratedData)).toResolve();

      expect(logger.warn).toHaveBeenCalledWith(
        { err, branchName: 'renovate/migrate-config' },
        'PR already exists but cannot find it. It was probably created by a different user.',
      );
      expect(scm.deleteBranch).toHaveBeenCalledTimes(1);
    });
  });
});
