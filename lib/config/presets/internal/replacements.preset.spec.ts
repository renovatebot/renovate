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
    const [pinned, renameOnly] =
      presets['jactionlint-to-arbitre'].packageRules!;

    it('pins releases before 3.0.0 to the first arbitre release', () => {
      expect(pinned).toMatchObject({
        matchCurrentVersion: '<3.0.0',
        matchDatasources: ['github-releases', 'github-tags'],
        matchPackageNames: ['jdx/jactionlint'],
        replacementVersion: '3.0.0',
      });
    });

    it('only renames releases from 3.0.0, so they are not downgraded', () => {
      expect(renameOnly).toMatchObject({
        matchCurrentVersion: '>=3.0.0',
        matchDatasources: ['github-releases', 'github-tags'],
        matchPackageNames: ['jdx/jactionlint'],
      });
      expect(renameOnly).not.toHaveProperty('replacementVersion');
    });

    it.each([
      ['jdx/jactionlint', 'jdx/arbitre'],
      ['jactionlint', 'arbitre'],
      ['github:jdx/jactionlint', 'github:jdx/arbitre'],
      ['aqua:jdx/jactionlint', 'github:jdx/arbitre'],
    ])('renames %s to %s', (depName, expected) => {
      expect(
        template.compile(pinned.replacementNameTemplate, { depName }),
      ).toBe(expected);
      expect(renameOnly.replacementNameTemplate).toBe(
        pinned.replacementNameTemplate,
      );
    });
  });
});
