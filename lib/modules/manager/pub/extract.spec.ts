import { codeBlock } from 'common-tags';
import { fs } from '~test/util.ts';
import { extractPackageFile } from './index.ts';

vi.mock('../../../util/fs/index.ts');

describe('modules/manager/pub/extract', () => {
  describe('extractPackageFile', () => {
    const packageFile = 'pubspec.yaml';

    it('returns null for invalid pubspec file', async () => {
      const content = codeBlock`
        clarly: "invalid" "yaml"
      `;
      const actual = await extractPackageFile(content, packageFile);
      expect(actual).toBeNull();
    });

    it('returns dart sdk only', async () => {
      const content = codeBlock`
        environment:
          sdk: ^3.0.0
      `;
      const actual = await extractPackageFile(content, packageFile);
      expect(actual).toEqual({
        deps: [
          {
            currentValue: '^3.0.0',
            depName: 'dart',
            datasource: 'dart-version',
          },
        ],
        extractedConstraints: {
          dart: '^3.0.0',
        },
      });
    });

    it('returns valid dependencies', async () => {
      const dependenciesDepType = 'dependencies';
      const devDependenciesDepType = 'dev_dependencies';
      const dartDatasource = 'dart';
      const gitRefDatasource = 'git-refs';
      const skipReason = undefined;
      const content = codeBlock`
        environment:
          sdk: ^3.0.0
          flutter: 2.0.0
        dependencies:
          meta: 'something'
          foo: 1.0.0
          transmogrify:
            hosted:
              name: transmogrify
              url: https://some-package-server.com
            version: ^1.4.0
          bar:
            hosted: 'some-url'
            version: 1.1.0
          baz:
            non-sense: true
          qux: false
          path_dep:
            path: path1
          git_package:
            git:
              url: https://github.com/some-url/some-package
          git_package_ref:
            git:
              url: https://github.com/some-url/some-package-ref
              ref: v1.0.0
          git_package_version:
            git:
              url: https://github.com/some-url/some-package-version
            version: ^1.1.0
          git_package_version_git_url:
            git: https://github.com/some-url/some-package-version-url
            version: ^1.1.0
        dev_dependencies:
          test: ^0.1.0
          build:
            version: 0.0.1
          flutter_test:
            sdk: flutter
          path_dev_dep:
            path: path2
      `;
      const actual = await extractPackageFile(content, packageFile);
      expect(actual).toMatchObject({
        extractedConstraints: {
          dart: '^3.0.0',
          flutter: '2.0.0',
        },
      });
      expect(actual).toEqual({
        extractedConstraints: {
          dart: '^3.0.0',
          flutter: '2.0.0',
        },
        deps: [
          {
            currentValue: '1.0.0',
            depName: 'foo',
            depType: dependenciesDepType,
            datasource: dartDatasource,
            skipReason,
          },
          {
            currentValue: '^1.4.0',
            depName: 'transmogrify',
            depType: dependenciesDepType,
            datasource: dartDatasource,
            registryUrls: ['https://some-package-server.com'],
          },
          {
            currentValue: '1.1.0',
            depName: 'bar',
            depType: dependenciesDepType,
            datasource: dartDatasource,
            skipReason,
            registryUrls: ['some-url'],
          },
          {
            currentValue: '',
            depName: 'baz',
            depType: dependenciesDepType,
            datasource: dartDatasource,
            skipReason,
          },
          {
            currentValue: '',
            depName: 'path_dep',
            depType: dependenciesDepType,
            datasource: dartDatasource,
            skipReason: 'path-dependency',
          },
          {
            currentValue: '',
            depName: 'git_package',
            packageName: 'https://github.com/some-url/some-package',
            depType: dependenciesDepType,
            datasource: gitRefDatasource,
            skipReason: 'unspecified-version',
          },
          {
            currentValue: 'v1.0.0',
            depName: 'git_package_ref',
            packageName: 'https://github.com/some-url/some-package-ref',
            depType: dependenciesDepType,
            datasource: gitRefDatasource,
            skipReason,
          },
          {
            currentValue: '^1.1.0',
            depName: 'git_package_version',
            packageName: 'https://github.com/some-url/some-package-version',
            depType: dependenciesDepType,
            datasource: gitRefDatasource,
            skipReason,
          },
          {
            currentValue: '^1.1.0',
            depName: 'git_package_version_git_url',
            packageName: 'https://github.com/some-url/some-package-version-url',
            depType: dependenciesDepType,
            datasource: gitRefDatasource,
            skipReason,
          },
          {
            currentValue: '^0.1.0',
            depName: 'test',
            depType: devDependenciesDepType,
            datasource: dartDatasource,
            skipReason,
          },
          {
            currentValue: '0.0.1',
            depName: 'build',
            depType: devDependenciesDepType,
            datasource: dartDatasource,
            skipReason,
          },
          {
            currentValue: '',
            depName: 'path_dev_dep',
            depType: devDependenciesDepType,
            datasource: dartDatasource,
            skipReason: 'path-dependency',
          },
          {
            currentValue: '^3.0.0',
            depName: 'dart',
            datasource: 'dart-version',
            skipReason,
          },
          {
            currentValue: '2.0.0',
            depName: 'flutter',
            datasource: 'flutter-version',
            skipReason,
          },
        ],
      });
    });

    it('extracts lockedVersion for hosted dependencies from pubspec.lock', async () => {
      const content = codeBlock`
        environment:
          sdk: ^3.0.0
        dependencies:
          archive: ^3.3.0
          unlisted: ^1.0.0
          path_dep:
            path: ../local
          git_dep:
            git:
              url: https://github.com/example/git_dep
              ref: v1.0.0
        dev_dependencies:
          test: ^1.24.0
      `;
      const lockContent = codeBlock`
        packages:
          archive:
            dependency: "direct main"
            source: hosted
            version: "3.3.0"
          path_dep:
            dependency: "direct main"
            source: path
            version: "0.0.1"
          git_dep:
            dependency: "direct main"
            source: git
            version: "1.0.0"
          test:
            dependency: "direct dev"
            source: hosted
            version: "1.25.2"
          transitive_only:
            dependency: transitive
            source: hosted
            version: "2.0.0"
        sdks:
          dart: ">=3.0.0 <4.0.0"
      `;
      fs.localPathExists.mockResolvedValueOnce(true);
      fs.readLocalFile.mockResolvedValueOnce(lockContent);

      const actual = await extractPackageFile(content, packageFile);
      expect(actual).toEqual({
        lockFiles: ['pubspec.lock'],
        extractedConstraints: {
          dart: '^3.0.0',
        },
        deps: [
          {
            currentValue: '^3.3.0',
            lockedVersion: '3.3.0',
            depName: 'archive',
            depType: 'dependencies',
            datasource: 'dart',
            skipReason: undefined,
          },
          {
            currentValue: '^1.0.0',
            depName: 'unlisted',
            depType: 'dependencies',
            datasource: 'dart',
            skipReason: undefined,
          },
          {
            currentValue: '',
            depName: 'path_dep',
            depType: 'dependencies',
            datasource: 'dart',
            skipReason: 'path-dependency',
          },
          {
            currentValue: 'v1.0.0',
            depName: 'git_dep',
            packageName: 'https://github.com/example/git_dep',
            depType: 'dependencies',
            datasource: 'git-refs',
            skipReason: undefined,
          },
          {
            currentValue: '^1.24.0',
            lockedVersion: '1.25.2',
            depName: 'test',
            depType: 'dev_dependencies',
            datasource: 'dart',
            skipReason: undefined,
          },
          {
            currentValue: '^3.0.0',
            depName: 'dart',
            datasource: 'dart-version',
          },
        ],
      });
    });

    it('records lockFiles for valid pubspec.lock without packages', async () => {
      const content = codeBlock`
        environment:
          sdk: ^3.0.0
        dependencies:
          archive: ^3.3.0
      `;
      const lockContent = codeBlock`
        sdks:
          dart: ">=3.0.0 <4.0.0"
      `;
      fs.localPathExists.mockResolvedValueOnce(true);
      fs.readLocalFile.mockResolvedValueOnce(lockContent);

      const actual = await extractPackageFile(content, packageFile);
      expect(actual).toEqual({
        lockFiles: ['pubspec.lock'],
        extractedConstraints: {
          dart: '^3.0.0',
        },
        deps: [
          {
            currentValue: '^3.3.0',
            depName: 'archive',
            depType: 'dependencies',
            datasource: 'dart',
            skipReason: undefined,
          },
          {
            currentValue: '^3.0.0',
            depName: 'dart',
            datasource: 'dart-version',
          },
        ],
      });
    });

    it('ignores invalid pubspec.lock without failing extraction', async () => {
      const content = codeBlock`
        environment:
          sdk: ^3.0.0
        dependencies:
          archive: ^3.3.0
      `;
      fs.localPathExists.mockResolvedValueOnce(true);
      fs.readLocalFile.mockResolvedValueOnce('clearly: invalid');

      const actual = await extractPackageFile(content, packageFile);
      expect(actual).toEqual({
        extractedConstraints: {
          dart: '^3.0.0',
        },
        deps: [
          {
            currentValue: '^3.3.0',
            depName: 'archive',
            depType: 'dependencies',
            datasource: 'dart',
            skipReason: undefined,
          },
          {
            currentValue: '^3.0.0',
            depName: 'dart',
            datasource: 'dart-version',
          },
        ],
      });
    });

    it('ignores unreadable pubspec.lock without failing extraction', async () => {
      const content = codeBlock`
        environment:
          sdk: ^3.0.0
        dependencies:
          archive: ^3.3.0
      `;
      fs.localPathExists.mockResolvedValueOnce(true);
      fs.readLocalFile.mockResolvedValueOnce(null);

      const actual = await extractPackageFile(content, packageFile);
      expect(actual).toEqual({
        extractedConstraints: {
          dart: '^3.0.0',
        },
        deps: [
          {
            currentValue: '^3.3.0',
            depName: 'archive',
            depType: 'dependencies',
            datasource: 'dart',
            skipReason: undefined,
          },
          {
            currentValue: '^3.0.0',
            depName: 'dart',
            datasource: 'dart-version',
          },
        ],
      });
    });

    it('does not read parent pubspec.lock for a nested package without its own lock', async () => {
      const content = codeBlock`
        environment:
          sdk: ^3.6.0
        dependencies:
          archive: ^3.3.0
      `;
      fs.localPathExists.mockResolvedValueOnce(false);

      const actual = await extractPackageFile(
        content,
        'packages/standalone/pubspec.yaml',
      );
      expect(fs.localPathExists).toHaveBeenCalledExactlyOnceWith(
        'packages/standalone/pubspec.lock',
      );
      expect(fs.readLocalFile).not.toHaveBeenCalled();
      expect(actual).toEqual({
        extractedConstraints: {
          dart: '^3.6.0',
        },
        deps: [
          {
            currentValue: '^3.3.0',
            depName: 'archive',
            depType: 'dependencies',
            datasource: 'dart',
            skipReason: undefined,
          },
          {
            currentValue: '^3.6.0',
            depName: 'dart',
            datasource: 'dart-version',
          },
        ],
      });
    });

    it('reads parent workspace pubspec.lock for workspace members', async () => {
      const content = codeBlock`
        environment:
          sdk: ^3.6.0
        resolution: workspace
        dependencies:
          archive: ^3.3.0
      `;
      const rootPubspec = codeBlock`
        environment:
          sdk: ^3.6.0
        workspace:
          - packages/app
      `;
      const lockContent = codeBlock`
        packages:
          archive:
            dependency: "direct main"
            source: hosted
            version: "3.3.0"
        sdks:
          dart: ">=3.6.0 <4.0.0"
      `;
      fs.readLocalFile
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(rootPubspec)
        .mockResolvedValueOnce(lockContent);
      fs.localPathExists.mockResolvedValueOnce(true);

      const actual = await extractPackageFile(
        content,
        'packages/app/pubspec.yaml',
      );
      expect(fs.localPathExists).toHaveBeenCalledExactlyOnceWith(
        'pubspec.lock',
      );
      expect(actual).toEqual({
        lockFiles: ['pubspec.lock'],
        extractedConstraints: {
          dart: '^3.6.0',
        },
        deps: [
          {
            currentValue: '^3.3.0',
            lockedVersion: '3.3.0',
            depName: 'archive',
            depType: 'dependencies',
            datasource: 'dart',
            skipReason: undefined,
          },
          {
            currentValue: '^3.6.0',
            depName: 'dart',
            datasource: 'dart-version',
          },
        ],
      });
    });
  });
});
