import {
  getLowestDotnetTargetFramework,
  getReleaseTargetFrameworkConstraints,
  parseDotnetTargetFramework,
} from './target-framework.ts';

describe('modules/datasource/nuget/target-framework', () => {
  describe('parseDotnetTargetFramework()', () => {
    it.each`
      targetFramework               | expected
      ${'net10.0'}                  | ${'10.0'}
      ${'NET8.0'}                   | ${'8.0'}
      ${' net9.0 '}                 | ${'9.0'}
      ${'net5.0'}                   | ${'5.0'}
      ${'net8.0-windows'}           | ${'8.0'}
      ${'net8.0-windows10.0.19041'} | ${'8.0'}
      ${'netcoreapp3.1'}            | ${'3.1'}
      ${'.NETCoreApp3.1'}           | ${'3.1'}
      ${'.NETCoreApp,Version=v2.1'} | ${'2.1'}
      ${'net48'}                    | ${null}
      ${'net4.8'}                   | ${null}
      ${'netstandard2.0'}           | ${null}
      ${'.NETStandard2.0'}          | ${null}
      ${'.NETFramework4.5'}         | ${null}
      ${'$(TargetFramework)'}       | ${null}
      ${''}                         | ${null}
      ${undefined}                  | ${null}
    `(
      'parses "$targetFramework" as $expected',
      ({ targetFramework, expected }) => {
        expect(parseDotnetTargetFramework(targetFramework)).toBe(expected);
      },
    );
  });

  describe('getLowestDotnetTargetFramework()', () => {
    it.each`
      targetFrameworks                   | expected
      ${['net10.0']}                     | ${'10.0'}
      ${['net10.0', 'net8.0', 'net9.0']} | ${'8.0'}
      ${['net8.0', 'net10.0']}           | ${'8.0'}
      ${['net8.0', 'netstandard2.0']}    | ${null}
      ${['net8.0', 'net48']}             | ${null}
      ${[]}                              | ${null}
    `(
      'returns $expected for $targetFrameworks',
      ({ targetFrameworks, expected }) => {
        expect(getLowestDotnetTargetFramework(targetFrameworks)).toBe(expected);
      },
    );
  });

  describe('getReleaseTargetFrameworkConstraints()', () => {
    it.each`
      targetFrameworks                   | expected
      ${['net11.0']}                     | ${['[11.0,)']}
      ${['net8.0', 'net10.0']}           | ${['[8.0,)', '[10.0,)']}
      ${['net8.0', 'net8.0-windows7.0']} | ${['[8.0,)']}
      ${['.NETCoreApp3.1']}              | ${['[3.1,)']}
      ${['net8.0', '.NETStandard2.0']}   | ${null}
      ${['net8.0', undefined]}           | ${null}
      ${[]}                              | ${null}
    `(
      'returns $expected for $targetFrameworks',
      ({ targetFrameworks, expected }) => {
        expect(getReleaseTargetFrameworkConstraints(targetFrameworks)).toEqual(
          expected,
        );
      },
    );
  });
});
