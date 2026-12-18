import { extractPackageFile } from './index.ts';

describe('modules/manager/nvm/extract', () => {
  describe('extractPackageFile()', () => {
    it('returns a result', () => {
      const res = extractPackageFile('8.4.0\n', '.nvmrc');
      expect(res.deps).toEqual([
        {
          currentValue: '8.4.0',
          datasource: 'node-version',
          depName: 'node',
        },
      ]);
    });

    it('supports ranges', () => {
      const res = extractPackageFile('8.4\n', '.nvmrc');
      expect(res.deps).toEqual([
        {
          currentValue: '8.4',
          datasource: 'node-version',
          depName: 'node',
        },
      ]);
    });

    it('skips non ranges', () => {
      const res = extractPackageFile('latest\n', '.nvmrc');
      expect(res.deps).toEqual([
        {
          currentValue: 'latest',
          datasource: 'node-version',
          depName: 'node',
        },
      ]);
    });

    it('supports code comments', () => {
      const res = extractPackageFile(
        '# This is a comment\nv20.19.3 # This is an inline comment\n# This is another comment',
        '.nvmrc',
      );
      expect(res.deps).toEqual([
        {
          currentValue: 'v20.19.3',
          datasource: 'node-version',
          depName: 'node',
        },
      ]);
    });

    describe('shared constraints', () => {
      it.each`
        content         | packageFile     | directory | value
        ${'20.11.0\n'}  | ${'.nvmrc'}     | ${''}     | ${'20.11.0'}
        ${'v20\n'}      | ${'a/b/.nvmrc'} | ${'a/b'}  | ${'20'}
        ${'>=18 <21\n'} | ${'a/.nvmrc'}   | ${'a'}    | ${'>=18 <21'}
        ${'lts/*\n'}    | ${'.nvmrc'}     | ${''}     | ${null}
        ${'lts/iron\n'} | ${'.nvmrc'}     | ${''}     | ${null}
        ${'node\n'}     | ${'.nvmrc'}     | ${''}     | ${null}
        ${'latest\n'}   | ${'.nvmrc'}     | ${''}     | ${null}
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
