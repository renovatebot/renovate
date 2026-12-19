import { extractPackageFile } from './index.ts';

describe('modules/manager/nodenv/extract', () => {
  describe('extractPackageFile()', () => {
    it('returns a result', () => {
      const res = extractPackageFile('8.4.0\n', '.node-version');
      expect(res.deps).toEqual([
        {
          currentValue: '8.4.0',
          datasource: 'node-version',
          depName: 'node',
        },
      ]);
    });

    it('supports ranges', () => {
      const res = extractPackageFile('8.4\n', '.node-version');
      expect(res.deps).toEqual([
        {
          currentValue: '8.4',
          datasource: 'node-version',
          depName: 'node',
        },
      ]);
    });

    it('skips non ranges', () => {
      const res = extractPackageFile('latestn', '.node-version');
      expect(res.deps).toEqual([
        {
          currentValue: 'latestn',
          datasource: 'node-version',
          depName: 'node',
        },
      ]);
    });

    describe('shared constraints', () => {
      it.each`
        content         | packageFile            | directory | value
        ${'20.11.0\n'}  | ${'.node-version'}     | ${''}     | ${'20.11.0'}
        ${'v20\n'}      | ${'a/b/.node-version'} | ${'a/b'}  | ${'20'}
        ${'>=18 <21\n'} | ${'a/.node-version'}   | ${'a'}    | ${'>=18 <21'}
        ${'lts/*\n'}    | ${'.node-version'}     | ${''}     | ${null}
        ${'lts/iron\n'} | ${'.node-version'}     | ${''}     | ${null}
        ${'node\n'}     | ${'.node-version'}     | ${''}     | ${null}
        ${'latest\n'}   | ${'.node-version'}     | ${''}     | ${null}
      `(
        'shares $value for $content',
        ({ content, packageFile, directory, value }) => {
          expect(
            extractPackageFile(content, packageFile).sharedConstraintsScope,
          ).toEqual({
            directory,
            precedence: 0,
            constraints: { node: { depName: 'node', value } },
          });
        },
      );
    });
  });
});
