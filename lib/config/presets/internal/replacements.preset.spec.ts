import { applyPackageRules } from '../../../util/package-rules/index.ts';
import * as template from '../../../util/template/index.ts';
import type { LookupUpdateConfig } from '../../../workers/repository/process/lookup/types.ts';
import type { PackageRuleInputConfig } from '../../types.ts';
import { presets } from './replacements.preset.ts';

type RuleResult = PackageRuleInputConfig &
  Pick<LookupUpdateConfig, 'replacementNameTemplate' | 'replacementVersion'>;

describe('config/presets/internal/replacements.preset', () => {
  it('replacements:all extends every other replacements preset', () => {
    const expected = Object.keys(presets)
      .filter((name) => name !== 'all')
      .sort()
      .map((name) => `replacements:${name}`);

    expect(presets.all.extends).toEqual(expected);
    expect(presets.all.extends).toContain('replacements:material-ui-to-mui');
    expect(presets.all.extends).toContain(
      'replacements:clang-format-to-maintenance-fork',
    );
  });

  describe('replacements:jactionlint-to-arbitre', () => {
    const { packageRules } = presets['jactionlint-to-arbitre'];

    // github-actions deps use the github-actions versioning, and mise deps fall back to semver-coerced
    // lockedVersion must not decide the rule, so a stale mise.lock cannot pin a 3.x value back to 3.0.0
    it.each`
      datasource           | versioning          | depName                     | currentValue | lockedVersion | name                    | version
      ${'github-tags'}     | ${'github-actions'} | ${'jdx/jactionlint'}        | ${'2.7.2'}   | ${undefined}  | ${'jdx/arbitre'}        | ${'3.0.0'}
      ${'github-tags'}     | ${'github-actions'} | ${'jdx/jactionlint'}        | ${'v2.7.2'}  | ${undefined}  | ${'jdx/arbitre'}        | ${'v3.0.0'}
      ${'github-tags'}     | ${'github-actions'} | ${'jdx/jactionlint'}        | ${'3.0.0'}   | ${undefined}  | ${'jdx/arbitre'}        | ${undefined}
      ${'github-tags'}     | ${'github-actions'} | ${'jdx/jactionlint'}        | ${'v3.0.0'}  | ${undefined}  | ${'jdx/arbitre'}        | ${undefined}
      ${'github-tags'}     | ${'github-actions'} | ${'jdx/jactionlint'}        | ${'v3.1.0'}  | ${undefined}  | ${'jdx/arbitre'}        | ${undefined}
      ${'github-releases'} | ${'semver-coerced'} | ${'jactionlint'}            | ${'2.7.2'}   | ${undefined}  | ${'arbitre'}            | ${'3.0.0'}
      ${'github-releases'} | ${'semver-coerced'} | ${'jactionlint'}            | ${'v2.7.2'}  | ${undefined}  | ${'arbitre'}            | ${'v3.0.0'}
      ${'github-releases'} | ${'semver-coerced'} | ${'jactionlint'}            | ${'2'}       | ${undefined}  | ${'arbitre'}            | ${'3.0.0'}
      ${'github-releases'} | ${'semver-coerced'} | ${'jactionlint'}            | ${'2.7.2'}   | ${'2.7.2'}    | ${'arbitre'}            | ${'3.0.0'}
      ${'github-releases'} | ${'semver-coerced'} | ${'github:jdx/jactionlint'} | ${'2.6.0'}   | ${undefined}  | ${'github:jdx/arbitre'} | ${'3.0.0'}
      ${'github-tags'}     | ${'semver-coerced'} | ${'aqua:jdx/jactionlint'}   | ${'2.7.2'}   | ${undefined}  | ${'github:jdx/arbitre'} | ${'3.0.0'}
      ${'github-releases'} | ${'semver-coerced'} | ${'jactionlint'}            | ${'3.0.0'}   | ${undefined}  | ${'arbitre'}            | ${undefined}
      ${'github-releases'} | ${'semver-coerced'} | ${'jactionlint'}            | ${'3.1.0'}   | ${undefined}  | ${'arbitre'}            | ${undefined}
      ${'github-releases'} | ${'semver-coerced'} | ${'jactionlint'}            | ${'3.1.0'}   | ${'2.7.2'}    | ${'arbitre'}            | ${undefined}
      ${'github-releases'} | ${'semver-coerced'} | ${'jactionlint'}            | ${'3'}       | ${undefined}  | ${'arbitre'}            | ${undefined}
      ${'github-releases'} | ${'semver-coerced'} | ${'jactionlint'}            | ${'3.1'}     | ${undefined}  | ${'arbitre'}            | ${undefined}
      ${'github-releases'} | ${'semver-coerced'} | ${'jactionlint'}            | ${'latest'}  | ${undefined}  | ${'arbitre'}            | ${undefined}
    `(
      'replaces $depName $currentValue (locked $lockedVersion, $datasource, $versioning) with $name $version',
      async ({
        datasource,
        versioning,
        depName,
        currentValue,
        lockedVersion,
        name,
        version,
      }) => {
        const res = await applyPackageRules<RuleResult>({
          datasource,
          versioning,
          depName,
          packageName: 'jdx/jactionlint',
          currentValue,
          currentVersion: currentValue,
          lockedVersion,
          packageRules,
        });

        expect(
          template.compile(res.replacementNameTemplate!, { depName }),
        ).toBe(name);
        expect(res.replacementVersion).toBe(version);
      },
    );

    it('ignores other packages', async () => {
      const res = await applyPackageRules<RuleResult>({
        datasource: 'github-tags',
        depName: 'jdx/other',
        packageName: 'jdx/other',
        currentValue: '2.7.2',
        currentVersion: '2.7.2',
        packageRules,
      });

      expect(res).not.toHaveProperty('replacementNameTemplate');
      expect(res).not.toHaveProperty('replacementVersion');
    });
  });
});
