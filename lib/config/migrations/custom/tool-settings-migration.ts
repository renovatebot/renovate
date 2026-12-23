import { isPlainObject } from '@sindresorhus/is';
import { AbstractMigration } from '../base/abstract-migration.ts';

export class ToolSettingsMigration extends AbstractMigration {
  override readonly propertyName = 'toolSettings';

  override run(value: unknown): void {
    if (!isPlainObject(value)) {
      return;
    }

    if (!('pnpmMinimumReleaseAgeExcludeSecurityUpdates' in value)) {
      return;
    }

    const {
      pnpmMinimumReleaseAgeExcludeSecurityUpdates: oldValue,
      ...toolSettings
    } = value;

    this.rewrite({
      minimumReleaseAgeExcludeSecurityUpdates: oldValue,
      ...toolSettings,
    });
  }
}
