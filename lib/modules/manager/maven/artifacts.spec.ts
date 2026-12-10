import { codeBlock } from 'common-tags';
import upath from 'upath';
import { envMock, mockExecAll } from '~test/exec-util.ts';
import { env, fs, git, partial, scm } from '~test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import type {
  InternalGlobalConfigOptions,
  RepoGlobalConfig,
} from '../../../config/types.ts';
import { TEMPORARY_ERROR } from '../../../constants/error-messages.ts';
import { ExecError } from '../../../util/exec/exec-error.ts';
import type { StatusResult } from '../../../util/git/types.ts';
import type { UpdateArtifact } from '../types.ts';
import {
  findReactorRoot,
  getLockFileProfiles,
  getPluginVersion,
  getPomPluginVersion,
  parseMavenLockfile,
} from './artifacts.ts';
import { updateArtifacts } from './index.ts';

vi.mock('../../../util/fs/index.ts');
vi.mock('../../../util/exec/env.ts');

const adminConfig: RepoGlobalConfig & InternalGlobalConfigOptions = {
  localDir: upath.join('/tmp/github/some/repo'),
  cacheDir: upath.join('/tmp/cache'),
  allowedUnsafeExecutions: ['mavenLockfile'],
  binarySource: 'global',
};

function lockfile(
  config: Record<string, unknown> = { mavenLockfileVersion: '5.18.8' },
): string {
  return JSON.stringify({
    lockFileVersion: 1,
    metaData: {
      environment: { mavenVersion: '3.9.15', javaVersion: '17.0.21' },
      config,
    },
  });
}

function pom(build = '', head = ''): string {
  return `<project xmlns="http://maven.apache.org/POM/4.0.0">${head}<build>${build}</build></project>`;
}

function lockfilePlugin(version?: string): string {
  const versionTag = version ? `<version>${version}</version>` : '';
  return `<plugins><plugin><groupId>io.github.chains-project</groupId><artifactId>maven-lockfile</artifactId>${versionTag}</plugin></plugins>`;
}

function modules(...paths: string[]): string {
  return `<modules>${paths.map((path) => `<module>${path}</module>`).join('')}</modules>`;
}

function reader(poms: Record<string, string>) {
  return (file: string) => Promise.resolve(poms[file] ?? null);
}

function generateCmd(version: string, profiles = ''): string {
  const profileArg = profiles ? `-P${profiles} ` : '';
  return `mvn --batch-mode --no-transfer-progress -Dmaven.repo.local=/tmp/cache/private/maven-repository ${profileArg}io.github.chains-project:maven-lockfile:${version}:generate`;
}

function input(overrides: Partial<UpdateArtifact> = {}): UpdateArtifact {
  return {
    packageFileName: 'pom.xml',
    updatedDeps: [{ depName: 'org.example:lib', newValue: '2.0.0' }],
    newPackageFileContent: '<project/>',
    config: {},
    ...overrides,
  };
}

describe('modules/manager/maven/artifacts', () => {
  let lockFiles: Record<string, string>;

  beforeEach(() => {
    env.getChildProcessEnv.mockReturnValue(envMock.basic);
    GlobalConfig.set(adminConfig);
    fs.privateCacheDir.mockReturnValue('/tmp/cache/private');

    lockFiles = { 'lockfile.json': lockfile() };
    scm.getFileList.mockResolvedValue(['pom.xml', 'lockfile.json']);
    fs.readLocalFile.mockImplementation((name: string) =>
      Promise.resolve(lockFiles[name] ?? null),
    );
    git.getFiles.mockResolvedValue({ 'lockfile.json': 'old' });
    git.getRepoStatus.mockResolvedValue(
      partial<StatusResult>({ modified: ['pom.xml', 'lockfile.json'] }),
    );
  });

  describe('parseMavenLockfile', () => {
    it('reads plugin version and hermetic flag', () => {
      expect(
        parseMavenLockfile(
          lockfile({ mavenLockfileVersion: '5.18.8', hermetic: true }),
        ),
      ).toEqual({
        lockFileVersion: 1,
        mavenLockfileVersion: '5.18.8',
        hermetic: true,
      });
    });

    it.each`
      content
      ${null}
      ${'not json'}
      ${'{"lockfileVersion": 1}'}
      ${'{"lockFileVersion": 1, "dependencies": []}'}
    `('rejects $content', ({ content }) => {
      expect(parseMavenLockfile(content)).toBeNull();
    });
  });

  describe('findReactorRoot', () => {
    const files = [
      'pom.xml',
      'lockfile.json',
      'core/pom.xml',
      'core/lockfile.json',
      'core/nested/pom.xml',
      'core/nested/lockfile.json',
      'standalone/pom.xml',
      'standalone/sub/pom.xml',
      'standalone/sub/lockfile.json',
      'extra/pom.xml',
      'extra/lockfile.json',
      'lib.xml/pom.xml',
      'lib.xml/lockfile.json',
      'tools/pom.xml',
      'tools/lockfile.json',
    ];
    const poms = reader({
      'pom.xml': pom(
        '',
        `${modules('core', 'standalone', 'lib.xml')}<profiles><profile>${modules('extra')}</profile></profiles>`,
      ),
      'core/pom.xml': pom('', modules('nested/pom.xml')),
      'standalone/pom.xml': pom('', modules('sub/')),
    });

    it.each`
      packageFile                 | root
      ${'pom.xml'}                | ${'.'}
      ${'core/nested/pom.xml'}    | ${'.'}
      ${'.mvn/extensions.xml'}    | ${'.'}
      ${'standalone/sub/pom.xml'} | ${'.'}
      ${'standalone/sub/x/a.xml'} | ${'.'}
      ${'extra/pom.xml'}          | ${'.'}
      ${'lib.xml/pom.xml'}        | ${'.'}
      ${'tools/pom.xml'}          | ${'tools'}
    `('$packageFile -> $root', async ({ packageFile, root }) => {
      await expect(findReactorRoot(packageFile, files, poms)).resolves.toBe(
        root,
      );
    });

    it('stops at the topmost directory with a lock file', async () => {
      await expect(
        findReactorRoot('standalone/sub/pom.xml', files.slice(2), poms),
      ).resolves.toBe('standalone/sub');
    });

    it('stops following modules that loop or leave the repository', async () => {
      await expect(
        findReactorRoot(
          'app/pom.xml',
          [
            'pom.xml',
            'lockfile.json',
            'lib/pom.xml',
            'app/pom.xml',
            'app/lockfile.json',
          ],
          reader({
            'pom.xml': pom('', modules('lib')),
            'lib/pom.xml': pom('', modules('..', '../../outside')),
          }),
        ),
      ).resolves.toBe('app');
    });

    it('returns null without a lock file', async () => {
      await expect(
        findReactorRoot('pom.xml', ['pom.xml'], poms),
      ).resolves.toBeNull();
    });
  });

  describe('getLockFileProfiles', () => {
    const files = [
      'pom.xml',
      'lockfile.json',
      'a/pom.xml',
      'a/lockfile.json',
      'c/pom.xml',
      'c/lockfile.json',
      'd/pom.xml',
      'd/lockfile.json',
      'x/pom.xml',
      'x/y/pom.xml',
      'x/y/lockfile.json',
      'unlocked/pom.xml',
    ];
    it('names opt-in profiles that reach a lock file, plus the default ones', async () => {
      const poms = reader({
        'pom.xml': codeBlock`
          <project xmlns="http://maven.apache.org/POM/4.0.0">
            <modules>
              <module>a</module> <!-- has a lock file -->
            </modules>
            <profiles>
              <profile>
                <id>extra</id>
                <modules>
                  <module>c</module> <!-- has a lock file -->
                </modules>
              </profile>
              <profile>
                <id>nested</id>
                <modules>
                  <module>x</module> <!-- no lock file, but x/y/ has one -->
                </modules>
              </profile>
              <profile>
                <id>default-d</id>
                <activation>
                  <activeByDefault>true</activeByDefault>
                </activation>
                <modules>
                  <module>d</module> <!-- has a lock file -->
                </modules>
              </profile>
              <profile>
                <id>unlocked</id>
                <modules>
                  <module>unlocked</module> <!-- no lock file -->
                </modules>
              </profile>
              <profile>
                <id>missing</id>
                <modules>
                  <module>missing</module> <!-- no pom.xml -->
                </modules>
              </profile>
            </profiles>
          </project>
        `,
        'x/pom.xml': codeBlock`
          <project xmlns="http://maven.apache.org/POM/4.0.0">
            <modules>
              <module>y</module> <!-- has a lock file -->
              <module>../a</module> <!-- already built without a profile -->
            </modules>
          </project>
        `,
      });
      const profiles = await getLockFileProfiles('.', files, poms);

      expect(profiles).toEqual(['extra', 'nested', 'default-d']);
      expect(profiles).not.toContain('unlocked');
      expect(profiles).not.toContain('missing');
    });

    it('names no profile when default activation reaches every lock file', async () => {
      const poms = reader({
        'pom.xml': codeBlock`
          <project xmlns="http://maven.apache.org/POM/4.0.0">
            <modules>
              <module>a</module> <!-- has a lock file -->
            </modules>
            <profiles>
              <profile>
                <id>default-d</id>
                <activation>
                  <activeByDefault>true</activeByDefault>
                </activation>
                <modules>
                  <module>d</module> <!-- has a lock file -->
                </modules>
              </profile>
              <profile>
                <id>unlocked</id>
                <modules>
                  <module>unlocked</module> <!-- no lock file -->
                </modules>
              </profile>
            </profiles>
          </project>
        `,
      });
      await expect(getLockFileProfiles('.', files, poms)).resolves.toEqual([]);
    });
  });

  describe('getPluginVersion', () => {
    const bump = {
      depName: 'io.github.chains-project:maven-lockfile',
      newValue: '5.19.0',
    };

    it('uses the recorded version when the POM declares none', () => {
      expect(getPluginVersion([{ depName: 'a:b' }], undefined, '5.18.8')).toBe(
        '5.18.8',
      );
    });

    it('prefers the POM version over the recorded one', () => {
      expect(getPluginVersion([{ depName: 'a:b' }], '5.20.0', '5.18.8')).toBe(
        '5.20.0',
      );
    });

    it('prefers the version this update bumps maven-lockfile to', () => {
      expect(getPluginVersion([bump], '5.18.8', '5.18.8')).toBe('5.19.0');
    });

    it('returns undefined without any version', () => {
      expect(getPluginVersion([], undefined, undefined)).toBeUndefined();
    });
  });

  describe('getPomPluginVersion', () => {
    it('reads the version from build plugins', async () => {
      await expect(
        getPomPluginVersion(
          'pom.xml',
          ['pom.xml'],
          reader({ 'pom.xml': pom(lockfilePlugin('5.18.8')) }),
        ),
      ).resolves.toBe('5.18.8');
    });

    it('reads the version from pluginManagement', async () => {
      await expect(
        getPomPluginVersion(
          'pom.xml',
          ['pom.xml'],
          reader({
            'pom.xml': pom(
              `<pluginManagement>${lockfilePlugin('5.18.8')}</pluginManagement>${lockfilePlugin()}`,
            ),
          }),
        ),
      ).resolves.toBe('5.18.8');
    });

    it('resolves a property inherited from a parent in the repository', async () => {
      await expect(
        getPomPluginVersion(
          'pom.xml',
          ['pom.xml', 'parent/pom.xml'],
          reader({
            'pom.xml': pom(
              lockfilePlugin('${lockfile.version}'),
              '<parent><relativePath>parent/pom.xml</relativePath></parent>',
            ),
            'parent/pom.xml': pom(
              '',
              '<properties><lockfile.version>5.19.0</lockfile.version></properties>',
            ),
          }),
        ),
      ).resolves.toBe('5.19.0');
    });

    it('prefers the nearest declaration over the parent one', async () => {
      await expect(
        getPomPluginVersion(
          'pom.xml',
          ['pom.xml', 'parent/pom.xml'],
          reader({
            'pom.xml': pom(
              lockfilePlugin('5.20.0'),
              '<parent><relativePath>parent/pom.xml</relativePath></parent>',
            ),
            'parent/pom.xml': pom(lockfilePlugin('5.18.8')),
          }),
        ),
      ).resolves.toBe('5.20.0');
    });

    it('falls back to a declaration in the parent', async () => {
      await expect(
        getPomPluginVersion(
          'pom.xml',
          ['pom.xml', 'parent/pom.xml'],
          reader({
            'pom.xml': pom(
              '',
              '<parent><relativePath>parent/pom.xml</relativePath></parent>',
            ),
            'parent/pom.xml': pom(lockfilePlugin('5.18.8')),
          }),
        ),
      ).resolves.toBe('5.18.8');
    });

    it('does not follow a parent outside the repository', async () => {
      const readPom = vi.fn(reader({ 'pom.xml': pom('', '<parent/>') }));

      await expect(
        getPomPluginVersion('pom.xml', ['pom.xml'], readPom),
      ).resolves.toBeUndefined();
      expect(readPom).toHaveBeenCalledExactlyOnceWith('pom.xml');
    });

    it('returns undefined for a placeholder it cannot resolve', async () => {
      await expect(
        getPomPluginVersion(
          'pom.xml',
          ['pom.xml'],
          reader({ 'pom.xml': pom(lockfilePlugin('${project.version}')) }),
        ),
      ).resolves.toBeUndefined();
    });

    it('returns undefined for a POM it cannot parse', async () => {
      await expect(
        getPomPluginVersion('pom.xml', ['pom.xml'], reader({})),
      ).resolves.toBeUndefined();
    });
  });

  describe('updateArtifacts', () => {
    it('returns null when the repository has no lock file', async () => {
      scm.getFileList.mockResolvedValue(['pom.xml']);
      const execSnapshots = mockExecAll();

      await expect(updateArtifacts(input())).resolves.toBeNull();
      expect(execSnapshots).toEqual([]);
    });

    it('returns null when lockfile.json is not a maven-lockfile lock file', async () => {
      lockFiles['lockfile.json'] = '{"name": "something else"}';
      const execSnapshots = mockExecAll();

      await expect(updateArtifacts(input())).resolves.toBeNull();
      expect(execSnapshots).toEqual([]);
    });

    it('regenerates with the recorded plugin version', async () => {
      const execSnapshots = mockExecAll();
      fs.readLocalFile.mockImplementation((name: string) =>
        Promise.resolve(
          name === 'lockfile.json' && execSnapshots.length
            ? 'new'
            : (lockFiles[name] ?? null),
        ),
      );

      await expect(updateArtifacts(input())).resolves.toEqual([
        {
          file: { type: 'addition', path: 'lockfile.json', contents: 'new' },
        },
      ]);
      expect(fs.writeLocalFile).toHaveBeenCalledWith('pom.xml', '<project/>');
      expect(execSnapshots).toMatchObject([
        {
          cmd: generateCmd('5.18.8'),
          options: { cwd: '/tmp/github/some/repo' },
        },
      ]);
    });

    it('regenerates every module from the root when a module pom changes', async () => {
      scm.getFileList.mockResolvedValue([
        'pom.xml',
        'lockfile.json',
        'core/pom.xml',
        'core/lockfile.json',
        'other/lockfile.json.bak',
      ]);
      lockFiles['pom.xml'] = pom('', modules('core'));
      git.getFiles.mockResolvedValue({
        'lockfile.json': 'old',
        'core/lockfile.json': 'old',
      });
      git.getRepoStatus.mockResolvedValue(
        partial<StatusResult>({
          modified: ['core/pom.xml', 'lockfile.json', 'core/lockfile.json'],
        }),
      );
      const execSnapshots = mockExecAll();
      fs.readLocalFile.mockImplementation((name: string) =>
        Promise.resolve(
          execSnapshots.length ? `new ${name}` : (lockFiles[name] ?? null),
        ),
      );

      const res = await updateArtifacts(
        input({ packageFileName: 'core/pom.xml' }),
      );

      expect(git.getFiles).toHaveBeenCalledWith([
        'lockfile.json',
        'core/lockfile.json',
      ]);
      expect(res?.map((r) => r.file?.path)).toEqual([
        'lockfile.json',
        'core/lockfile.json',
      ]);
      expect(execSnapshots).toMatchObject([
        { options: { cwd: '/tmp/github/some/repo' } },
      ]);
    });

    it('regenerates a project no ancestor aggregates from its own directory', async () => {
      scm.getFileList.mockResolvedValue([
        'pom.xml',
        'lockfile.json',
        'tools/pom.xml',
        'tools/lockfile.json',
      ]);
      lockFiles['pom.xml'] = pom();
      lockFiles['tools/lockfile.json'] = lockfile();
      git.getFiles.mockResolvedValue({ 'tools/lockfile.json': 'old' });
      git.getRepoStatus.mockResolvedValue(
        partial<StatusResult>({
          modified: ['tools/pom.xml', 'tools/lockfile.json'],
        }),
      );
      const execSnapshots = mockExecAll();
      fs.readLocalFile.mockImplementation((name: string) =>
        Promise.resolve(
          execSnapshots.length ? 'new' : (lockFiles[name] ?? null),
        ),
      );

      await expect(
        updateArtifacts(input({ packageFileName: 'tools/pom.xml' })),
      ).resolves.toEqual([
        {
          file: {
            type: 'addition',
            path: 'tools/lockfile.json',
            contents: 'new',
          },
        },
      ]);
      expect(git.getFiles).toHaveBeenCalledWith(['tools/lockfile.json']);
      expect(execSnapshots).toMatchObject([
        { options: { cwd: '/tmp/github/some/repo/tools' } },
      ]);
    });

    it('activates profiles that list modules with lock files', async () => {
      scm.getFileList.mockResolvedValue([
        'pom.xml',
        'lockfile.json',
        'c/pom.xml',
        'c/lockfile.json',
        'd/pom.xml',
        'd/lockfile.json',
      ]);
      lockFiles['pom.xml'] = codeBlock`
        <project xmlns="http://maven.apache.org/POM/4.0.0">
          <profiles>
            <profile>
              <id>extra</id>
              <modules>
                <module>c</module> <!-- has a lock file -->
              </modules>
            </profile>
            <profile>
              <id>default-d</id>
              <activation>
                <activeByDefault>true</activeByDefault>
              </activation>
              <modules>
                <module>d</module> <!-- has a lock file -->
              </modules>
            </profile>
          </profiles>
        </project>
      `;
      const execSnapshots = mockExecAll();

      await updateArtifacts(input({ packageFileName: 'c/pom.xml' }));

      expect(execSnapshots).toMatchObject([
        {
          cmd: generateCmd('5.18.8', 'extra,default-d'),
          options: { cwd: '/tmp/github/some/repo' },
        },
      ]);
    });

    it('uses the new version when the update bumps maven-lockfile itself', async () => {
      const execSnapshots = mockExecAll();

      await updateArtifacts(
        input({
          updatedDeps: [
            {
              depName: 'io.github.chains-project:maven-lockfile',
              newValue: '5.19.0',
            },
          ],
        }),
      );

      expect(execSnapshots).toMatchObject([{ cmd: generateCmd('5.19.0') }]);
    });

    it('returns null when nothing changed', async () => {
      git.getFiles.mockResolvedValue({ 'lockfile.json': lockfile() });
      mockExecAll();

      await expect(updateArtifacts(input())).resolves.toBeNull();
    });

    it('fails loudly for hermetic lock files', async () => {
      lockFiles['lockfile.json'] = lockfile({
        mavenLockfileVersion: '5.18.8',
        hermetic: true,
      });
      const execSnapshots = mockExecAll();

      await expect(updateArtifacts(input())).resolves.toEqual([
        {
          artifactError: {
            fileName: 'lockfile.json',
            stderr: expect.stringContaining('hermetic'),
          },
        },
      ]);
      expect(execSnapshots).toEqual([]);
    });

    it('uses the version the POM declares over the recorded one', async () => {
      const execSnapshots = mockExecAll();

      await updateArtifacts(
        input({ newPackageFileContent: pom(lockfilePlugin('5.20.0')) }),
      );

      expect(execSnapshots).toMatchObject([{ cmd: generateCmd('5.20.0') }]);
    });

    it('reads the root POM when a module pom changes', async () => {
      scm.getFileList.mockResolvedValue([
        'pom.xml',
        'lockfile.json',
        'core/pom.xml',
        'core/lockfile.json',
      ]);
      lockFiles['pom.xml'] = pom(lockfilePlugin('5.20.0'), modules('core'));
      const execSnapshots = mockExecAll();

      await updateArtifacts(input({ packageFileName: 'core/pom.xml' }));

      expect(execSnapshots).toMatchObject([{ cmd: generateCmd('5.20.0') }]);
    });

    it('skips the update when no version is known', async () => {
      lockFiles['lockfile.json'] = lockfile({});
      const execSnapshots = mockExecAll();

      await expect(updateArtifacts(input())).resolves.toBeNull();
      expect(execSnapshots).toEqual([]);
    });

    it('rejects a version that could change the command', async () => {
      lockFiles['lockfile.json'] = lockfile({
        mavenLockfileVersion: '5.18.8:evil',
      });
      const execSnapshots = mockExecAll();

      await expect(updateArtifacts(input())).resolves.toBeNull();
      expect(execSnapshots).toEqual([]);
    });

    it('does not run mvn unless allowed by allowedUnsafeExecutions', async () => {
      GlobalConfig.set({ ...adminConfig, allowedUnsafeExecutions: [] });
      const execSnapshots = mockExecAll();

      await expect(updateArtifacts(input())).resolves.toBeNull();
      expect(execSnapshots).toEqual([]);
    });

    it('runs lock file maintenance only from the root pom', async () => {
      scm.getFileList.mockResolvedValue([
        'pom.xml',
        'lockfile.json',
        'core/pom.xml',
        'core/lockfile.json',
      ]);
      lockFiles['pom.xml'] = pom('', modules('core'));
      const execSnapshots = mockExecAll();

      await expect(
        updateArtifacts(
          input({
            packageFileName: 'core/pom.xml',
            updatedDeps: [],
            config: { isLockFileMaintenance: true },
          }),
        ),
      ).resolves.toBeNull();
      expect(execSnapshots).toEqual([]);
    });

    it('returns an artifact error when mvn fails', async () => {
      mockExecAll(
        new ExecError('mvn failed', {
          cmd: '',
          stdout: '',
          stderr: '',
          options: {},
        }),
      );

      await expect(updateArtifacts(input())).resolves.toEqual([
        { artifactError: { fileName: 'pom.xml', stderr: 'mvn failed' } },
      ]);
    });

    it('rethrows temporary errors', async () => {
      mockExecAll(new Error(TEMPORARY_ERROR));

      await expect(updateArtifacts(input())).rejects.toThrow(TEMPORARY_ERROR);
    });
  });
});
