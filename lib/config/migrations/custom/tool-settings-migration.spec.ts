import { ToolSettingsMigration } from './tool-settings-migration.ts';

describe('config/migrations/custom/tool-settings-migration', () => {
  it('renames pnpmMinimumReleaseAgeExcludeSecurityUpdates', async () => {
    await expect(ToolSettingsMigration).toMigrate(
      {
        toolSettings: {
          jvmMaxMemory: 1024,
          pnpmMinimumReleaseAgeExcludeSecurityUpdates: true,
        },
      },
      {
        toolSettings: {
          jvmMaxMemory: 1024,
          minimumReleaseAgeExcludeSecurityUpdates: true,
        },
      },
    );
  });

  it('keeps the new key when both are set', async () => {
    await expect(ToolSettingsMigration).toMigrate(
      {
        toolSettings: {
          pnpmMinimumReleaseAgeExcludeSecurityUpdates: true,
          minimumReleaseAgeExcludeSecurityUpdates: false,
        },
      },
      {
        toolSettings: { minimumReleaseAgeExcludeSecurityUpdates: false },
      },
    );
  });

  it('does not change toolSettings without the old key', async () => {
    await expect(ToolSettingsMigration).toMigrate(
      { toolSettings: { nodeMaxMemory: 512 } },
      { toolSettings: { nodeMaxMemory: 512 } },
      false,
    );
  });

  it('ignores a non-object toolSettings', async () => {
    await expect(ToolSettingsMigration).toMigrate(
      { toolSettings: 'foo' },
      { toolSettings: 'foo' },
      false,
    );
  });
});
