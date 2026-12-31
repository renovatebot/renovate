import { codeBlock } from 'common-tags';
import { fs } from '~test/util.ts';
import { NugetDatasource } from '../../datasource/nuget/index.ts';
import * as nugetUtil from '../nuget/util.ts';
import type { ExtractConfig } from '../types.ts';
import { extractPackageFile } from './extract.ts';

vi.mock('../../../util/fs/index.ts');

describe('modules/manager/paket/extract', () => {
  const packageFileName = '/app/test/paket.dependencies';

  beforeEach(() => {
    vi.spyOn(nugetUtil, 'findDotnetToolVersion').mockResolvedValue(null);
    fs.getSiblingFileName.mockImplementation(
      (fileName: string, siblingName: string) => {
        if (fileName !== packageFileName) {
          throw new Error(`Not expected fileName: ${fileName}`);
        }
        if (siblingName !== 'paket.lock') {
          throw new Error(`Not expected siblingName: ${siblingName}`);
        }
        return '/app/test/paket.lock';
      },
    );
  });

  describe('extractPackageFile()', () => {
    const config: ExtractConfig = {};
    const packageFileContent = codeBlock`
      source https://api.nuget.org/v3/index.json

      nuget Fsharp.Core
      nuget xunit

      group GroupA
        source https://api.nuget.org/v3/index.json
        nuget Fake
        nuget xunit
    `;
    const lockFileName = '/app/test/paket.lock';
    const lockFileContent = codeBlock`
      NUGET
        remote: https://api.nuget.org/v3/index.json
          FSharp.Core (9.0.300)
          xunit (2.9.3)
      GROUP GroupA
      NUGET
        remote: https://api.nuget.org/v3/index.json
          FAKE (5.16)
          xunit (2.9.2)
    `;

    it('return all packages', async () => {
      fs.readLocalFile.mockImplementation(
        (filename: string, _encoding: 'utf8') => {
          expect(filename).toEqual(lockFileName);
          return Promise.resolve(lockFileContent);
        },
      );

      const result = await extractPackageFile(
        packageFileContent,
        packageFileName,
        config,
      );

      expect(result).toEqual({
        deps: [
          {
            depType: 'dependencies',
            depName: 'FSharp.Core',
            datasource: NugetDatasource.id,
            lockedVersion: '9.0.300',
            managerData: { group: 'Main' },
            registryUrls: ['https://api.nuget.org/v3/index.json'],
          },
          {
            depType: 'dependencies',
            depName: 'xunit',
            datasource: NugetDatasource.id,
            lockedVersion: '2.9.3',
            managerData: { group: 'Main' },
            registryUrls: ['https://api.nuget.org/v3/index.json'],
          },
          {
            depType: 'dependencies',
            depName: 'FAKE',
            datasource: NugetDatasource.id,
            lockedVersion: '5.16',
            managerData: { group: 'GroupA' },
            registryUrls: ['https://api.nuget.org/v3/index.json'],
          },
          {
            depType: 'dependencies',
            depName: 'xunit',
            datasource: NugetDatasource.id,
            lockedVersion: '2.9.2',
            managerData: { group: 'GroupA' },
            registryUrls: ['https://api.nuget.org/v3/index.json'],
          },
        ],
        lockFiles: [lockFileName],
      });
    });

    it('skips dependencies if lock file not found', async () => {
      fs.readLocalFile.mockImplementation(
        (filename: string, _encoding: 'utf8') => {
          expect(filename).toEqual(lockFileName);
          return Promise.resolve(null);
        },
      );

      const result = await extractPackageFile(
        packageFileContent,
        packageFileName,
        config,
      );

      expect(result).toEqual({
        deps: [
          {
            depType: 'dependencies',
            depName: 'Fsharp.Core',
            datasource: NugetDatasource.id,
            managerData: { group: 'Main' },
            registryUrls: ['https://api.nuget.org/v3/index.json'],
            skipReason: 'unspecified-version',
          },
          {
            depType: 'dependencies',
            depName: 'xunit',
            datasource: NugetDatasource.id,
            managerData: { group: 'Main' },
            registryUrls: ['https://api.nuget.org/v3/index.json'],
            skipReason: 'unspecified-version',
          },
          {
            depType: 'dependencies',
            depName: 'Fake',
            datasource: NugetDatasource.id,
            managerData: { group: 'GroupA' },
            registryUrls: ['https://api.nuget.org/v3/index.json'],
            skipReason: 'unspecified-version',
          },
          {
            depType: 'dependencies',
            depName: 'xunit',
            datasource: NugetDatasource.id,
            managerData: { group: 'GroupA' },
            registryUrls: ['https://api.nuget.org/v3/index.json'],
            skipReason: 'unspecified-version',
          },
        ],
      });
    });

    it('return null if no nuget dependencies and no lock file found', async () => {
      fs.readLocalFile.mockImplementation(
        (filename: string, _encoding: 'utf8') => {
          expect(filename).toEqual(lockFileName);
          return Promise.resolve(null);
        },
      );

      const result = await extractPackageFile(
        codeBlock`
          source https://api.nuget.org/v3/index.json

          github forki/FsUnit FsUnit.fs
        `,
        packageFileName,
        config,
      );

      expect(result).toBeNull();
    });

    it('return empty deps if no nuget dependencies but the lock file exists', async () => {
      fs.readLocalFile.mockImplementation(
        (filename: string, _encoding: 'utf8') => {
          expect(filename).toEqual(lockFileName);
          return Promise.resolve(lockFileContent);
        },
      );

      const result = await extractPackageFile(
        codeBlock`
          source https://api.nuget.org/v3/index.json

          github forki/FsUnit FsUnit.fs
        `,
        packageFileName,
        config,
      );

      expect(result).toEqual({
        deps: [],
        lockFiles: [lockFileName],
      });
    });

    it('return package name of dependencies file if unknown in lock file', async () => {
      fs.readLocalFile.mockImplementation(
        (filename: string, _encoding: 'utf8') => {
          expect(filename).toEqual(lockFileName);
          return Promise.resolve(codeBlock`
            NUGET
              remote: https://api.nuget.org/v3/index.json
                FSharp.Core (9.0.300)
          `);
        },
      );
      const packageFileContent = codeBlock`
        source https://api.nuget.org/v3/index.json

        nuget Fsharp.Core
        nuget xunit
      `;

      const result = await extractPackageFile(
        packageFileContent,
        packageFileName,
        config,
      );

      expect(result).toEqual({
        deps: [
          {
            depType: 'dependencies',
            depName: 'FSharp.Core',
            datasource: NugetDatasource.id,
            lockedVersion: '9.0.300',
            managerData: { group: 'Main' },
            registryUrls: ['https://api.nuget.org/v3/index.json'],
          },
          {
            depType: 'dependencies',
            depName: 'xunit',
            datasource: NugetDatasource.id,
            managerData: { group: 'Main' },
            registryUrls: ['https://api.nuget.org/v3/index.json'],
            skipReason: 'unspecified-version',
          },
        ],
        lockFiles: [lockFileName],
      });
    });

    it('resolves version when group name case differs (group names are case-insensitive)', async () => {
      fs.readLocalFile.mockImplementation(
        (filename: string, _encoding: 'utf8') => {
          expect(filename).toEqual(lockFileName);
          return Promise.resolve(codeBlock`
            NUGET
              remote: https://api.nuget.org/v3/index.json
            GROUP groupA
            NUGET
              remote: https://api.nuget.org/v3/index.json
                Fake (5.16)
          `);
        },
      );
      const packageFileContent = codeBlock`
        source https://api.nuget.org/v3/index.json

        group GroupA
          source https://api.nuget.org/v3/index.json
          nuget Fake
      `;

      const result = await extractPackageFile(
        packageFileContent,
        packageFileName,
        config,
      );

      expect(result).toEqual({
        deps: [
          {
            depType: 'dependencies',
            depName: 'Fake',
            datasource: NugetDatasource.id,
            lockedVersion: '5.16',
            managerData: { group: 'GroupA' },
            registryUrls: ['https://api.nuget.org/v3/index.json'],
          },
        ],
        lockFiles: [lockFileName],
      });
    });

    it('extracts dependencies with a version constraint', async () => {
      fs.readLocalFile.mockImplementation(
        (filename: string, _encoding: 'utf8') => {
          expect(filename).toEqual(lockFileName);
          return Promise.resolve(codeBlock`
            NUGET
              remote: https://api.nuget.org/v3/index.json
                FSharp.Core (9.0.300)
                Newtonsoft.Json (13.0.3)
                xunit (2.9.3)
          `);
        },
      );
      const packageFileContent = codeBlock`
        nuget Fsharp.Core
        nuget Newtonsoft.Json 13.0.3
        nuget xunit ~> 2.9
      `;

      const result = await extractPackageFile(
        packageFileContent,
        packageFileName,
        config,
      );

      expect(result).toEqual({
        deps: [
          {
            depType: 'dependencies',
            depName: 'FSharp.Core',
            datasource: NugetDatasource.id,
            lockedVersion: '9.0.300',
            managerData: { group: 'Main' },
          },
          {
            depType: 'dependencies',
            depName: 'Newtonsoft.Json',
            currentValue: '13.0.3',
            datasource: NugetDatasource.id,
            lockedVersion: '13.0.3',
            managerData: { group: 'Main' },
          },
          {
            depType: 'dependencies',
            depName: 'xunit',
            currentValue: '~> 2.9',
            datasource: NugetDatasource.id,
            lockedVersion: '2.9.3',
            managerData: { group: 'Main' },
          },
        ],
        lockFiles: [lockFileName],
      });
    });

    it.each`
      toolVersion | sdkVersion   | expected
      ${'9.0.2'}  | ${undefined} | ${{ paket: '9.0.2' }}
      ${'9.0.2'}  | ${'8.0.100'} | ${{ paket: '9.0.2', dotnet: '8.0.100' }}
      ${null}     | ${'8.0.100'} | ${undefined}
      ${null}     | ${undefined} | ${undefined}
    `(
      'extracts constraints $expected for Paket $toolVersion and SDK $sdkVersion',
      async ({ toolVersion, sdkVersion, expected }) => {
        fs.readLocalFile.mockResolvedValue(lockFileContent);
        vi.spyOn(nugetUtil, 'findDotnetToolVersion').mockResolvedValue(
          toolVersion,
        );
        vi.spyOn(nugetUtil, 'findGlobalJson').mockResolvedValue({
          sdk: { version: sdkVersion },
        });

        const result = await extractPackageFile(
          packageFileContent,
          packageFileName,
          config,
        );

        expect(result?.extractedConstraints).toEqual(expected);
      },
    );
  });
});
