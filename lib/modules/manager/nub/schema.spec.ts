import { NubCatalogs } from './schema.ts';

describe('modules/manager/nub/schema', () => {
  describe('NubCatalogs', () => {
    it('returns no catalogs for non-object input', () => {
      expect(NubCatalogs.parse(null)).toEqual([]);
    });

    it('drops malformed entries individually', () => {
      expect(
        NubCatalogs.parse({
          catalog: { react: '^19.0.0', broken: 42 },
          catalogs: { testing: { jest: '30.0.0' }, invalid: 'nope' },
        }),
      ).toEqual([
        { name: 'default', dependencies: { react: '^19.0.0' } },
        { name: 'testing', dependencies: { jest: '30.0.0' } },
      ]);
    });
  });
});
