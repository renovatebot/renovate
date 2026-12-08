import type { Indent } from 'detect-indent';
import { Fixtures } from '~test/fixtures.ts';
import { partial } from '~test/util.ts';
import { getConfig } from '../../../config/defaults.ts';
import type { DefaultedRenovateConfig } from '../../../config/types.ts';
import type { Pr } from '../../../modules/platform/types.ts';
import { applyRepoConfigDefaults } from '../init/defaults.ts';
import { checkConfigMigrationBranch } from './branch/index.ts';
import { MigratedDataFactory } from './branch/migrated-data.ts';
import { configMigration } from './index.ts';
import { ensureConfigMigrationPr } from './pr/index.ts';

vi.mock('./pr/index.ts');
vi.mock('./branch/index.ts');
vi.mock('./branch/migrated-data.ts');

const content = Fixtures.getJson('./migrated-data.json', './branch');
const filename = 'renovate.json';
const branchName = 'renovate/config-migration';
const config = applyRepoConfigDefaults({
  ...getConfig(),
  configMigration: true,
});

describe('workers/repository/config-migration/index', () => {
  beforeEach(() => {
    vi.mocked(MigratedDataFactory.getAsync).mockResolvedValue({
      filename,
      content,
      indent: partial<Indent>(),
    });
  });

  it('does nothing when in silent mode', async () => {
    const res = await configMigration(
      partial<DefaultedRenovateConfig>({ ...config, mode: 'silent' }),
      [],
    );
    expect(res).toMatchObject({ result: 'no-migration' });
    expect(MigratedDataFactory.getAsync).toHaveBeenCalledTimes(0);
    expect(checkConfigMigrationBranch).toHaveBeenCalledTimes(0);
    expect(ensureConfigMigrationPr).toHaveBeenCalledTimes(0);
  });

  it('skips pr creation when migration is not needed', async () => {
    const branchList: string[] = [];
    vi.mocked(MigratedDataFactory.getAsync).mockResolvedValue(null);
    const res = await configMigration(config, branchList);
    expect(res).toMatchObject({ result: 'no-migration' });
    expect(checkConfigMigrationBranch).toHaveBeenCalledTimes(0);
    expect(ensureConfigMigrationPr).toHaveBeenCalledTimes(0);
  });

  it('creates migration pr if needed', async () => {
    const branchList: string[] = [];
    vi.mocked(checkConfigMigrationBranch).mockResolvedValue({
      migrationBranch: branchName,
      result: 'migration-branch-exists',
    });
    vi.mocked(ensureConfigMigrationPr).mockResolvedValue(
      partial<Pr>({ number: 1 }),
    );
    const res = await configMigration(config, branchList);
    expect(res).toMatchObject({ result: 'pr-exists', prNumber: 1 });
    expect(branchList).toContainEqual(branchName);
    expect(ensureConfigMigrationPr).toHaveBeenCalledTimes(1);
  });

  it('returns add-checkbox if migration pr exists but is created by another user', async () => {
    const branchList: string[] = [];
    vi.mocked(checkConfigMigrationBranch).mockResolvedValue({
      migrationBranch: branchName,
      result: 'migration-branch-exists',
    });
    vi.mocked(ensureConfigMigrationPr).mockResolvedValue(null);
    const res = await configMigration(config, branchList);
    expect(res).toMatchObject({ result: 'add-checkbox' });
    expect(branchList).toContainEqual(branchName);
    expect(ensureConfigMigrationPr).toHaveBeenCalledTimes(1);
  });

  it('returns pr-modified incase the migration pr has been modified', async () => {
    const branchList: string[] = [];
    vi.mocked(checkConfigMigrationBranch).mockResolvedValue({
      migrationBranch: branchName,
      result: 'migration-branch-modified',
    });
    vi.mocked(ensureConfigMigrationPr).mockResolvedValue(
      partial<Pr>({
        number: 1,
      }),
    );
    const res = await configMigration(config, branchList);
    expect(res).toMatchObject({ result: 'pr-modified', prNumber: 1 });
    expect(branchList).toContainEqual(branchName);
    expect(ensureConfigMigrationPr).toHaveBeenCalledTimes(1);
  });

  it('returns add-checkbox if migration is needed but not demanded', async () => {
    const branchList: string[] = [];
    vi.mocked(checkConfigMigrationBranch).mockResolvedValue({
      result: 'no-migration-branch',
    });
    const res = await configMigration(config, branchList);
    expect(res).toMatchObject({ result: 'add-checkbox' });
    expect(branchList).toBeEmptyArray();
    expect(ensureConfigMigrationPr).toHaveBeenCalledTimes(0);
  });

  it('always resets MigratedDataFactory even when an error is thrown', async () => {
    vi.mocked(checkConfigMigrationBranch).mockRejectedValue(
      new Error('unexpected error'),
    );
    await expect(configMigration(config, [])).rejects.toThrow(
      'unexpected error',
    );
    expect(MigratedDataFactory.reset).toHaveBeenCalledTimes(1);
  });
});
