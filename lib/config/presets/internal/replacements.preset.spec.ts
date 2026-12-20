import * as template from '../../../util/template/index.ts';
import { presets } from './replacements.preset.ts';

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
    const [rule] = presets['jactionlint-to-arbitre'].packageRules!;

    it('matches the old repository in both github datasources', () => {
      expect(rule).toMatchObject({
        matchDatasources: ['github-releases', 'github-tags'],
        matchPackageNames: ['jdx/jactionlint'],
        replacementVersion: '3.0.0',
      });
    });

    it.each([
      ['jdx/jactionlint', 'jdx/arbitre'],
      ['jactionlint', 'arbitre'],
      ['github:jdx/jactionlint', 'github:jdx/arbitre'],
      ['aqua:jdx/jactionlint', 'github:jdx/arbitre'],
    ])('renames %s to %s', (depName, expected) => {
      expect(template.compile(rule.replacementNameTemplate, { depName })).toBe(
        expected,
      );
    });
  });
});
