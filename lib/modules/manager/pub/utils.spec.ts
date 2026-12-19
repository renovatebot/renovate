import { codeBlock } from 'common-tags';
import type { DirectoryResult } from 'tmp-promise';
import tmp from 'tmp-promise';
import { GlobalConfig } from '../../../config/global.ts';
import { writeLocalFile } from '../../../util/fs/index.ts';
import {
  findPubspecLockFile,
  parsePubspec,
  parsePubspecLock,
} from './utils.ts';

describe('modules/manager/pub/utils', () => {
  const fileName = 'fileName';
  const invalidYaml = codeBlock`
    clearly: "invalid" "yaml"
  `;
  const invalidSchema = codeBlock`
    clearly: invalid
  `;

  describe('parsePubspec', () => {
    it('load and parse successfully', () => {
      const fileContent = codeBlock`
        environment:
          sdk: ">=3.0.0 <4.0.0"
          flutter: ">=3.10.0"
        resolution: workspace
        workspace:
          - packages/app
        dependencies:
          dep1: 1.0.0
        dev_dependencies:
          dep2: 1.0.1
      `;
      const actual = parsePubspec(fileName, fileContent);
      expect(actual).toMatchObject({
        environment: { sdk: '>=3.0.0 <4.0.0', flutter: '>=3.10.0' },
        resolution: 'workspace',
        workspace: ['packages/app'],
        dependencies: { dep1: '1.0.0' },
        dev_dependencies: { dep2: '1.0.1' },
      });
    });

    it('accepts null resolution and workspace values', () => {
      const fileContent = codeBlock`
        environment:
          sdk: ^3.6.0
        resolution:
        workspace:
      `;
      const actual = parsePubspec(fileName, fileContent);
      expect(actual).toEqual({
        environment: { sdk: '^3.6.0' },
        resolution: undefined,
        workspace: undefined,
      });
    });

    it('invalid yaml', () => {
      const actual = parsePubspec(fileName, invalidYaml);
      expect(actual).toBeNull();
    });

    it('invalid schema', () => {
      const actual = parsePubspec(fileName, invalidSchema);
      expect(actual).toBeNull();
    });
  });

  describe('parsePubspecLock', () => {
    it('load and parse successfully', () => {
      const pubspecLock = codeBlock`
        packages:
          http:
            dependency: "direct main"
            source: hosted
            version: "1.2.1"
        sdks:
          dart: ">=3.0.0 <4.0.0"
          flutter: ">=3.10.0"
      `;
      const actual = parsePubspecLock(fileName, pubspecLock);
      expect(actual).toMatchObject({
        packages: {
          http: { source: 'hosted', version: '1.2.1' },
        },
        sdks: { dart: '>=3.0.0 <4.0.0', flutter: '>=3.10.0' },
      });
    });

    it('load and parse successfully without packages', () => {
      const pubspecLock = codeBlock`
        sdks:
          dart: ">=3.0.0 <4.0.0"
          flutter: ">=3.10.0"
      `;
      const actual = parsePubspecLock(fileName, pubspecLock);
      expect(actual).toMatchObject({
        sdks: { dart: '>=3.0.0 <4.0.0', flutter: '>=3.10.0' },
      });
    });

    it('invalid yaml', () => {
      const actual = parsePubspecLock(fileName, invalidYaml);
      expect(actual).toBeNull();
    });

    it('invalid schema', () => {
      const actual = parsePubspecLock(fileName, invalidSchema);
      expect(actual).toBeNull();
    });
  });

  describe('findPubspecLockFile', () => {
    let localDirResult: DirectoryResult;

    const standalonePubspec = parsePubspec(
      'pubspec.yaml',
      codeBlock`
        environment:
          sdk: ^3.6.0
      `,
    )!;
    const workspaceMemberPubspec = parsePubspec(
      'packages/app/pubspec.yaml',
      codeBlock`
        environment:
          sdk: ^3.6.0
        resolution: workspace
      `,
    )!;
    const workspaceRootYaml = codeBlock`
      environment:
        sdk: ^3.6.0
      workspace:
        - packages/app
    `;

    beforeEach(async () => {
      localDirResult = await tmp.dir({ unsafeCleanup: true });
      GlobalConfig.set({ localDir: localDirResult.path });
    });

    afterEach(async () => {
      await localDirResult?.cleanup();
    });

    it('returns null for absolute paths', async () => {
      await expect(
        findPubspecLockFile('/etc/pubspec.yaml', standalonePubspec),
      ).resolves.toBeNull();
    });

    it('resolves sibling pubspec.lock for standalone packages', async () => {
      await expect(
        findPubspecLockFile('pubspec.yaml', standalonePubspec),
      ).resolves.toBeNull();

      await writeLocalFile('pubspec.lock', '');
      await expect(
        findPubspecLockFile('pubspec.yaml', standalonePubspec),
      ).resolves.toBe('pubspec.lock');
      await expect(findPubspecLockFile('pubspec.yaml', null)).resolves.toBe(
        'pubspec.lock',
      );
    });

    it('does not walk parents for a nested standalone package without its own lock', async () => {
      await writeLocalFile('pubspec.yaml', workspaceRootYaml);
      await writeLocalFile('pubspec.lock', '');
      await writeLocalFile(
        'packages/standalone/pubspec.yaml',
        codeBlock`
          environment:
            sdk: ^3.6.0
        `,
      );

      await expect(
        findPubspecLockFile(
          'packages/standalone/pubspec.yaml',
          standalonePubspec,
        ),
      ).resolves.toBeNull();

      await writeLocalFile('packages/standalone/pubspec.lock', '');
      await expect(
        findPubspecLockFile(
          'packages/standalone/pubspec.yaml',
          standalonePubspec,
        ),
      ).resolves.toBe('packages/standalone/pubspec.lock');
    });

    it('resolves enclosing workspace root pubspec.lock for workspace members and ignores stray locks', async () => {
      await writeLocalFile('pubspec.yaml', workspaceRootYaml);
      await writeLocalFile('pubspec.lock', '');
      await writeLocalFile('packages/pubspec.lock', '');
      await writeLocalFile('packages/app/pubspec.lock', '');

      await expect(
        findPubspecLockFile(
          'packages/app/pubspec.yaml',
          workspaceMemberPubspec,
        ),
      ).resolves.toBe('pubspec.lock');
    });

    it('walks through intermediate nested workspace packages to the workspace root', async () => {
      await writeLocalFile(
        'root/pubspec.yaml',
        codeBlock`
          environment:
            sdk: ^3.6.0
          workspace:
            - sub
        `,
      );
      await writeLocalFile('root/pubspec.lock', '');
      await writeLocalFile(
        'root/sub/pubspec.yaml',
        codeBlock`
          environment:
            sdk: ^3.6.0
          resolution: workspace
          workspace:
            - leaf
        `,
      );

      await expect(
        findPubspecLockFile(
          'root/sub/leaf/pubspec.yaml',
          workspaceMemberPubspec,
        ),
      ).resolves.toBe('root/pubspec.lock');
    });

    it('stops at the nearest workspace root when it has no pubspec.lock', async () => {
      await writeLocalFile('pubspec.yaml', workspaceRootYaml);
      await writeLocalFile('pubspec.lock', '');
      await writeLocalFile('sub/pubspec.yaml', workspaceRootYaml);

      await expect(
        findPubspecLockFile(
          'sub/packages/app/pubspec.yaml',
          workspaceMemberPubspec,
        ),
      ).resolves.toBeNull();
    });

    it('returns null when the nearest ancestor pubspec is not a workspace root', async () => {
      await writeLocalFile(
        'pubspec.yaml',
        codeBlock`
          environment:
            sdk: ^3.6.0
        `,
      );
      await writeLocalFile('pubspec.lock', '');

      await expect(
        findPubspecLockFile(
          'packages/app/pubspec.yaml',
          workspaceMemberPubspec,
        ),
      ).resolves.toBeNull();
    });

    it('returns null when an ancestor pubspec is invalid', async () => {
      await writeLocalFile('pubspec.yaml', invalidSchema);
      await writeLocalFile('pubspec.lock', '');

      await expect(
        findPubspecLockFile(
          'packages/app/pubspec.yaml',
          workspaceMemberPubspec,
        ),
      ).resolves.toBeNull();
    });

    it('returns null when no enclosing workspace root exists', async () => {
      await writeLocalFile('pubspec.lock', '');

      await expect(
        findPubspecLockFile('pubspec.yaml', workspaceMemberPubspec),
      ).resolves.toBeNull();
      await expect(
        findPubspecLockFile(
          'packages/app/pubspec.yaml',
          workspaceMemberPubspec,
        ),
      ).resolves.toBeNull();
    });
  });
});
