import { GitObjectType } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { codeBlock } from 'common-tags';
import { DateTime } from 'luxon';
import { Fixtures } from '~test/fixtures.ts';
import * as httpMock from '~test/http-mock.ts';
import { hostRules, partial, platform } from '~test/util.ts';
import * as azureHelper from '../../../../../modules/platform/azure/azure-helper.ts';
import * as memCache from '../../../../../util/cache/memory/index.ts';
import * as packageCache from '../../../../../util/cache/package/index.ts';
import { clone } from '../../../../../util/clone.ts';
import * as githubGraphql from '../../../../../util/github/graphql/index.ts';
import type { GithubReleaseItem } from '../../../../../util/github/graphql/types.ts';
import * as markdown from '../../../../../util/markdown.ts';
import { toBase64 } from '../../../../../util/string.ts';
import type { Timestamp } from '../../../../../util/timestamp.ts';
import type { BranchUpgradeConfig } from '../../../../types.ts';
import { getChangeLogSourceFor } from './index.ts';
import {
  addReleaseNotes as addReleaseNotesRaw,
  getCachedReleaseList,
  getReleaseList as getReleaseListRaw,
  getReleaseNotesMd as getReleaseNotesMdRaw,
  getReleaseNotes as getReleaseNotesRaw,
  isFreshRelease,
  massageBody,
  massageName,
  releaseNotesCacheMinutes,
  shouldSkipChangelogMd,
} from './release-notes.ts';
import type {
  ChangeLogNotes,
  ChangeLogProject,
  ChangeLogRelease,
  ChangeLogResult,
} from './types.ts';

/**
 * Test helpers that supply the `ChangeLogSource` the production code passes in
 * (derived from `project.type`, mirroring `ChangeLogSource.getChangeLogJSON`).
 */
function getReleaseNotesMd(
  project: ChangeLogProject,
  release: ChangeLogRelease,
): Promise<ChangeLogNotes | null> {
  return getReleaseNotesMdRaw(
    project,
    release,
    getChangeLogSourceFor(project.type)!,
  );
}

function getReleaseList(
  project: ChangeLogProject,
  release: ChangeLogRelease,
): Promise<ChangeLogNotes[]> {
  return getReleaseListRaw(
    project,
    release,
    getChangeLogSourceFor(project.type)!,
  );
}

function getReleaseNotes(
  project: ChangeLogProject,
  release: ChangeLogRelease,
  config: BranchUpgradeConfig,
): Promise<ChangeLogNotes | null> {
  return getReleaseNotesRaw(
    project,
    release,
    config,
    getChangeLogSourceFor(project.type)!,
  );
}

function addReleaseNotes(
  input: ChangeLogResult | null | undefined,
  config: BranchUpgradeConfig,
): Promise<ChangeLogResult | null> {
  return addReleaseNotesRaw(
    input,
    config,
    getChangeLogSourceFor(input?.project?.type ?? 'github')!,
  );
}

const angularJsChangelogMd = Fixtures.get('angular-js.md');
const jestChangelogMd = Fixtures.get('jest.md');
const jsYamlChangelogMd = Fixtures.get('js-yaml.md');
const yargsChangelogMd = Fixtures.get('yargs.md');
const adapterutilsChangelogMd = Fixtures.get('adapter-utils.md');
const gitterWebappChangelogMd = Fixtures.get('gitter-webapp.md');
const releasePlanChangelogMd = `
# release-plan Changelog

## Release (2025-03-13)

* release-plan 0.16.0 (minor)

#### :rocket: Enhancement
* \`release-plan\`
  * [#155](https://github.com/embroider-build/release-plan/pull/155) add ability to set tag per package

## Release (2025-03-03)

* release-plan 0.15.0 (minor)

#### :rocket: Enhancement
* \`release-plan\`
  * [#158](https://github.com/embroider-build/release-plan/pull/158) feat: Display new package versions as list

#### :house: Internal
* \`release-plan\`
  * [#153](https://github.com/embroider-build/release-plan/pull/153) move publish test to mock execa

## Release (2025-03-03)

release-plan 0.14.0 (minor)

#### :rocket: Enhancement
* \`release-plan\`
  * [#131](https://github.com/embroider-build/release-plan/pull/131) add skip npm option
  * [#133](https://github.com/embroider-build/release-plan/pull/133) update execa
  * [#124](https://github.com/embroider-build/release-plan/pull/124) support github enterprise api url via env var

#### :bug: Bug Fix
* \`release-plan\`
  * [#138](https://github.com/embroider-build/release-plan/pull/138) fix readJSONSync import
  * [#107](https://github.com/embroider-build/release-plan/pull/107) Bump chalk from 4.1.2 to 5.4.1

#### :memo: Documentation
* \`release-plan\`
  * [#141](https://github.com/embroider-build/release-plan/pull/141) Add note about creating initial tag

#### :house: Internal
* \`release-plan\`
  * [#146](https://github.com/embroider-build/release-plan/pull/146) add extra test coverage to plan
  * [#152](https://github.com/embroider-build/release-plan/pull/152) remove conditional coverage run
`;

const azureItemsResponse = { objectId: '123abc', path: '/' };

const azureItemsResponseWithSourceDirectory = {
  objectId: '123abc',
  path: '/packages/foo',
};

const azureTreeResponse = {
  objectId: 'tree-id',
  treeEntries: [
    {
      relativePath: 'lib',
      gitObjectType: GitObjectType.Tree,
      objectId: 'lib-object-id',
    },
    {
      relativePath: 'CHANGELOG.md',
      gitObjectType: GitObjectType.Blob,
      objectId: 'changelog-object-id',
    },
    {
      relativePath: 'README.md',
      gitObjectType: GitObjectType.Blob,
      objectId: 'readme-object-id',
    },
  ],
};
const keepAChangelogMd = `# Changelog

## [Unreleased]

- Enhance security when \`dry-run\` is true.

## [1.30.1] - 2026-04-17

- Enhance security against supply chain attacks.

## [1.0.0] - 2021-02-03

Initial release

[Unreleased]: https://github.com/taiki-e/upload-rust-binary-action/compare/v1.30.2...HEAD
[1.30.2]: https://github.com/taiki-e/upload-rust-binary-action/compare/v1.30.1...v1.30.2
[1.30.1]: https://github.com/taiki-e/upload-rust-binary-action/compare/v1.30.0...v1.30.1
[1.0.0]: https://github.com/taiki-e/upload-rust-binary-action/releases/tag/v1.0.0
`;

const bitbucketTreeResponse = {
  values: [
    {
      type: 'commit_directory',
      path: 'lib',
      commit: {
        hash: '1234',
      },
    },
    {
      type: 'commit_file',
      path: 'CHANGELOG',
      commit: {
        hash: 'cdef',
      },
    },
    {
      type: 'commit_file',
      path: 'CHANGELOG.json',
      commit: {
        hash: 'defg',
      },
    },
    {
      type: 'commit_file',
      path: 'CHANGELOG.md',
      commit: {
        hash: 'abcd',
      },
    },
    {
      type: 'commit_file',
      path: 'RELEASE_NOTES.md',
      commit: {
        hash: 'asdf',
      },
    },
  ],
};

const githubTreeResponse = {
  tree: [
    { path: 'lib', type: 'tree' },
    { path: 'CHANGELOG', type: 'blob', sha: 'cdef' },
    { path: 'CHANGELOG.json', type: 'blob', sha: 'bcde' },
    { path: 'CHANGELOG.md', type: 'blob', sha: 'abcd' },
    { path: 'README.md', type: 'blob' },
  ],
};

const gitlabTreeResponse = [
  { path: 'lib', name: 'lib', type: 'tree' },
  { path: 'CHANGELOG', name: 'CHANGELOG', type: 'blob', id: 'cdef' },
  { path: 'CHANGELOG.json', name: 'CHANGELOG.json', type: 'blob', id: 'bcde' },
  { path: 'CHANGELOG.md', name: 'CHANGELOG.md', type: 'blob', id: 'abcd' },
  { path: 'README.md', name: 'README.md', type: 'blob' },
];

const bitbucketProject = partial<ChangeLogProject>({
  type: 'bitbucket',
  apiBaseUrl: 'https://api.bitbucket.org/',
  baseUrl: 'https://bitbucket.org/',
});

const bitbucketServerProject = partial<ChangeLogProject>({
  type: 'bitbucket-server',
  apiBaseUrl: 'https://bitbucket.domain.org/rest/api/1.0/',
  baseUrl: 'https://bitbucket\\.domain.org/',
});

vi.mock('../../../../../util/markdown.ts', { spy: true });

const githubProject = partial<ChangeLogProject>({
  type: 'github',
  apiBaseUrl: 'https://api.github.com/',
  baseUrl: 'https://github.com/',
});

const gitlabProject = partial<ChangeLogProject>({
  type: 'gitlab',
  apiBaseUrl: 'https://gitlab.com/api/v4/',
  baseUrl: 'https://gitlab.com/',
});

const azureProject = partial<ChangeLogProject>({
  type: 'azure',
  apiBaseUrl: 'https://dev.azure.com/some-org/some-project/_apis/',
  baseUrl: 'https://dev.azure.com/some-org/some-project/',
});

describe('workers/repository/update/pr/changelog/release-notes', () => {
  const githubReleasesMock = vi.spyOn(githubGraphql, 'queryReleases');

  describe('releaseNotesCacheMinutes', () => {
    const now = DateTime.local();

    it.each([
      [now, 55],
      [now.minus({ weeks: 2 }), 1435],
      [now.minus({ years: 1 }), 14495],
    ])('works with string date (%s, %i)', (date, minutes) => {
      expect(releaseNotesCacheMinutes(date.toISO())).toEqual(minutes);
    });

    it('handles date object', () => {
      expect(releaseNotesCacheMinutes(new Date())).toBe(55);
    });

    it.each([null, undefined, 'fake', 123])('handles invalid: %s', (date) => {
      expect(releaseNotesCacheMinutes(date as never)).toBe(55);
    });

    it.each`
      date                          | compareOnly | minutes
      ${now.minus({ minutes: 30 })} | ${true}     | ${5}
      ${now.minus({ minutes: 30 })} | ${false}    | ${55}
      ${now.minus({ hours: 2 })}    | ${true}     | ${55}
      ${now.minus({ years: 1 })}    | ${true}     | ${14495}
    `(
      'returns $minutes for compareOnly=$compareOnly',
      ({ date, compareOnly, minutes }) => {
        expect(releaseNotesCacheMinutes(date.toISO(), compareOnly)).toBe(
          minutes,
        );
      },
    );
  });

  describe('isFreshRelease()', () => {
    beforeEach(() => {
      vi.useFakeTimers({ now: new Date('2026-10-19T12:00:00Z') });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it.each`
      releaseDate                         | expected
      ${'2026-10-19T11:30:00Z'}           | ${true}
      ${new Date('2026-10-19T11:30:00Z')} | ${true}
      ${'2026-10-19T11:00:00Z'}           | ${false}
      ${'2026-10-18T11:30:00Z'}           | ${false}
      ${'not a date'}                     | ${false}
      ${undefined}                        | ${false}
      ${null}                             | ${false}
    `(
      'isFreshRelease($releaseDate) === $expected',
      ({ releaseDate, expected }) => {
        expect(isFreshRelease(releaseDate)).toBe(expected);
      },
    );
  });

  describe('massageName()', () => {
    it('strips a leading version', () => {
      expect(massageName('Release v1.2.3 some title', '1.2.3')).toBe(
        'some title',
      );
    });

    it('leaves the name alone when there is no version', () => {
      expect(massageName('v1.2.3 some title', undefined)).toBe(
        'v1.2.3 some title',
      );
    });

    it('returns undefined for a name that is left empty', () => {
      expect(massageName('1.2.3', '1.2.3')).toBeUndefined();
      expect(massageName(null, undefined)).toBeUndefined();
    });
  });

  describe('addReleaseNotes()', () => {
    it('returns null if input is null/undefined', async () => {
      await expect(
        addReleaseNotes(null, partial<BranchUpgradeConfig>()),
      ).resolves.toBeNull();
      await expect(
        addReleaseNotes(undefined, partial<BranchUpgradeConfig>()),
      ).resolves.toBeNull();
    });

    it('returns input if invalid', async () => {
      const input = { a: 1 };
      await expect(
        addReleaseNotes(input as never, partial<BranchUpgradeConfig>()),
      ).resolves.toEqual(input);
      await expect(
        addReleaseNotes(null, partial<BranchUpgradeConfig>()),
      ).resolves.toBeNull();
      await expect(
        addReleaseNotes({ versions: [] }, partial<BranchUpgradeConfig>()),
      ).resolves.toStrictEqual({ versions: [] });
    });

    it('returns ChangeLogResult', async () => {
      const input = {
        project: {
          type: 'github',
          repository: 'https://github.com/nodeca/js-yaml',
        },
        versions: [{ version: '3.10.0', compare: { url: '' } }],
      };
      await expect(
        addReleaseNotes(input as never, partial<BranchUpgradeConfig>()),
      ).resolves.toEqual({
        hasReleaseNotes: false,
        project: {
          repository: 'https://github.com/nodeca/js-yaml',
          type: 'github',
        },
        versions: [
          {
            compare: {
              url: '',
            },
            releaseNotes: null,
            version: '3.10.0',
          },
        ],
      });
    });

    it('uses gitRef in cache key', async () => {
      githubReleasesMock.mockResolvedValue([
        {
          id: 123,
          version: 'custom-a/1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'https://example.com/custom-a',
          description: 'release a',
          name: 'release-a',
        },
        {
          id: 456,
          version: 'custom-b/1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'https://example.com/custom-b',
          description: 'release b',
          name: 'release-b',
        },
      ]);

      const firstInput = {
        project: partial<ChangeLogProject>({
          type: 'github',
          repository: 'react/react-native',
          packageName: 'unrelated-package',
          apiBaseUrl: 'https://api.github.com/',
          baseUrl: 'https://github.com/',
        }),
        versions: [
          partial<ChangeLogRelease>({
            version: '1.0.0',
            gitRef: 'custom-a/1.0.0',
            compare: { url: '' },
          }),
        ],
      } satisfies ChangeLogResult;

      const secondInput = {
        project: partial<ChangeLogProject>({
          type: 'github',
          repository: 'react/react-native',
          packageName: 'unrelated-package',
          apiBaseUrl: 'https://api.github.com/',
          baseUrl: 'https://github.com/',
        }),
        versions: [
          partial<ChangeLogRelease>({
            version: '1.0.0',
            gitRef: 'custom-b/1.0.0',
            compare: { url: '' },
          }),
        ],
      } satisfies ChangeLogResult;

      const firstRes = await addReleaseNotes(
        firstInput,
        partial<BranchUpgradeConfig>(),
      );
      const secondRes = await addReleaseNotes(
        secondInput,
        partial<BranchUpgradeConfig>(),
      );

      expect(firstRes?.versions?.[0]?.releaseNotes?.url).toBe(
        'https://example.com/custom-a',
      );
      expect(secondRes?.versions?.[0]?.releaseNotes?.url).toBe(
        'https://example.com/custom-b',
      );
    });

    it('keeps empty cache key parts when sourceDirectory and gitRef are not set', async () => {
      const packageCacheGetSpy = vi.spyOn(packageCache, 'get');
      githubReleasesMock.mockResolvedValueOnce([
        {
          id: 123,
          version: 'v1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'https://example.com/v1.0.0',
          description: 'release',
          name: 'release',
        },
      ]);

      const input = {
        project: partial<ChangeLogProject>({
          type: 'github',
          repository: 'react/react-native',
          packageName: 'unrelated-package',
          apiBaseUrl: 'https://api.github.com/',
          baseUrl: 'https://github.com/',
        }),
        versions: [
          partial<ChangeLogRelease>({
            version: '1.0.0',
            compare: { url: '' },
          }),
        ],
      } satisfies ChangeLogResult;

      await addReleaseNotes(input, partial<BranchUpgradeConfig>());

      expect(packageCacheGetSpy).toHaveBeenCalledWith(
        'changelog-github-notes@v2',
        'react/react-native::1.0.0:',
      );
    });

    it('does not write back cached release notes', async () => {
      const cached = { url: 'https://example.com/compare', notesSourceUrl: '' };
      vi.spyOn(packageCache, 'get').mockResolvedValueOnce(cached);
      const packageCacheSetSpy = vi.spyOn(packageCache, 'set');

      const input = {
        project: partial<ChangeLogProject>({
          type: 'github',
          repository: 'react/react-native',
          apiBaseUrl: 'https://api.github.com/',
          baseUrl: 'https://github.com/',
        }),
        versions: [
          partial<ChangeLogRelease>({
            version: '1.0.0',
            compare: { url: 'https://example.com/compare' },
          }),
        ],
      } satisfies ChangeLogResult;

      const res = await addReleaseNotes(input, partial<BranchUpgradeConfig>());

      expect(res?.versions?.[0]?.releaseNotes).toEqual(cached);
      expect(githubReleasesMock).not.toHaveBeenCalled();
      expect(packageCacheSetSpy).not.toHaveBeenCalled();
    });

    it('uses changelog file notes without fetching releases', async () => {
      httpMock
        .scope('https://api.github.com')
        .get('/repos/angular/angular.js')
        .reply(200)
        .get('/repos/angular/angular.js/git/trees/HEAD')
        .reply(200, githubTreeResponse)
        .get('/repos/angular/angular.js/git/blobs/abcd')
        .reply(200, {
          content: toBase64(angularJsChangelogMd),
        });

      const input = {
        project: partial<ChangeLogProject>({
          ...githubProject,
          repository: 'angular/angular.js',
        }),
        versions: [
          partial<ChangeLogRelease>({
            version: '1.6.9',
            gitRef: '1.6.9',
            compare: { url: '' },
          }),
        ],
      } satisfies ChangeLogResult;

      const res = await addReleaseNotes(input, partial<BranchUpgradeConfig>());

      expect(res?.versions?.[0]?.releaseNotes?.url).toBe(
        'https://github.com/angular/angular.js/blob/HEAD/CHANGELOG.md#169-fiery-basilisk-2018-02-02',
      );
      expect(githubReleasesMock).not.toHaveBeenCalled();
    });

    it('caches the compare url when no release notes are found', async () => {
      const packageCacheSetSpy = vi.spyOn(packageCache, 'set');
      githubReleasesMock.mockResolvedValueOnce([]);

      const input = {
        project: partial<ChangeLogProject>({
          type: 'github',
          repository: 'react/react-native',
          apiBaseUrl: 'https://api.github.com/',
          baseUrl: 'https://github.com/',
        }),
        versions: [
          partial<ChangeLogRelease>({
            version: '1.0.0',
            compare: { url: 'https://example.com/compare' },
          }),
        ],
      } satisfies ChangeLogResult;

      await addReleaseNotes(input, partial<BranchUpgradeConfig>());

      expect(packageCacheSetSpy).toHaveBeenCalledExactlyOnceWith(
        'changelog-github-notes@v2',
        'react/react-native::1.0.0:',
        { url: 'https://example.com/compare', notesSourceUrl: '' },
        55,
      );
    });

    it('caches the compare url briefly for a fresh release', async () => {
      const packageCacheSetSpy = vi.spyOn(packageCache, 'set');
      githubReleasesMock.mockResolvedValue([]);
      httpMock
        .scope('https://api.github.com/')
        .get('/repos/react/react-native/releases?per_page=100')
        .reply(200, []);

      const input = {
        project: partial<ChangeLogProject>({
          type: 'github',
          repository: 'react/react-native',
          apiBaseUrl: 'https://api.github.com/',
          baseUrl: 'https://github.com/',
        }),
        versions: [
          partial<ChangeLogRelease>({
            version: '1.0.0',
            date: DateTime.now().toISO(),
            compare: { url: 'https://example.com/compare' },
          }),
        ],
      } satisfies ChangeLogResult;

      await addReleaseNotes(input, partial<BranchUpgradeConfig>());

      expect(packageCacheSetSpy).toHaveBeenCalledExactlyOnceWith(
        'changelog-github-notes@v2',
        'react/react-native::1.0.0:',
        { url: 'https://example.com/compare', notesSourceUrl: '' },
        5,
      );
    });

    it('includes sourceDirectory and gitRef in cache key', async () => {
      const packageCacheGetSpy = vi.spyOn(packageCache, 'get');
      githubReleasesMock.mockResolvedValueOnce([
        {
          id: 123,
          version: 'custom-a/1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'https://example.com/custom-a',
          description: 'release a',
          name: 'release-a',
        },
      ]);

      const input = {
        project: partial<ChangeLogProject>({
          type: 'github',
          repository: 'react/react-native',
          sourceDirectory: 'packages/core',
          packageName: 'unrelated-package',
          apiBaseUrl: 'https://api.github.com/',
          baseUrl: 'https://github.com/',
        }),
        versions: [
          partial<ChangeLogRelease>({
            version: '1.0.0',
            gitRef: 'custom-a/1.0.0',
            compare: { url: '' },
          }),
        ],
      } satisfies ChangeLogResult;

      await addReleaseNotes(input, partial<BranchUpgradeConfig>());

      expect(packageCacheGetSpy).toHaveBeenCalledWith(
        'changelog-github-notes@v2',
        'react/react-native:packages/core:1.0.0:custom-a/1.0.0',
      );
    });

    it('isolates Azure notes across projects and organizations and reuses same-source notes', async () => {
      const cache = new Map<string, unknown>();
      vi.spyOn(packageCache, 'get').mockImplementation((_namespace, key) =>
        Promise.resolve(cache.get(key)),
      );
      vi.spyOn(packageCache, 'set').mockImplementation(
        (_namespace, key, value) => {
          cache.set(key, value);
          return Promise.resolve();
        },
      );
      const source = getChangeLogSourceFor('azure')!;
      const fetch = vi
        .spyOn(source, 'getReleaseNotesMd')
        .mockResolvedValueOnce({
          changelogFile: '/CHANGELOG.md',
          changelogMd: '# 1.2.3\nProject A\n# 1.0.0\nOld',
        })
        .mockResolvedValueOnce({
          changelogFile: '/CHANGELOG.md',
          changelogMd: '# 1.2.3\nProject B\n# 1.0.0\nOld',
        })
        .mockResolvedValueOnce({
          changelogFile: '/CHANGELOG.md',
          changelogMd: '# 1.2.3\nOther org\n# 1.0.0\nOld',
        });
      const inputs = [
        'https://dev.azure.com/org/project-A/',
        'https://dev.azure.com/org/project-B/',
        'https://dev.azure.com/other/project-A/',
      ].map((baseUrl) => ({
        project: partial<ChangeLogProject>({
          type: 'azure',
          repository: 'common',
          sourceDirectory: '/docs',
          baseUrl,
          apiBaseUrl: `${baseUrl}_apis/`,
          sourceUrl: `${baseUrl}_git/common`,
        }),
        versions: [
          partial<ChangeLogRelease>({
            version: '1.2.3',
            gitRef: 'refs/tags/1.2.3',
            compare: { url: '' },
          }),
        ],
      }));

      const first = await addReleaseNotes(
        inputs[0],
        partial<BranchUpgradeConfig>(),
      );
      const second = await addReleaseNotes(
        inputs[1],
        partial<BranchUpgradeConfig>(),
      );
      const third = await addReleaseNotes(
        inputs[2],
        partial<BranchUpgradeConfig>(),
      );
      const repeated = await addReleaseNotes(
        inputs[0],
        partial<BranchUpgradeConfig>(),
      );

      expect(first?.versions?.[0].releaseNotes?.body).toContain('Project A');
      expect(second?.versions?.[0].releaseNotes?.body).toContain('Project B');
      expect(third?.versions?.[0].releaseNotes?.body).toContain('Other org');
      expect(repeated).toEqual(first);
      expect(fetch).toHaveBeenCalledTimes(3);
    });

    it('matches release notes using gitRef when the tag differs from the version', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          id: 123,
          version: 'random-prefix-1.0.1',
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'https://example.com/wrong',
          description: 'wrong body',
          name: 'some/dep',
        },
        {
          id: 456,
          version: 'my-custom-tag/1.0.1',
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'https://example.com/correct',
          description: 'correct body',
          name: 'some/dep',
        },
      ]);

      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'exampleDep',
        },
        partial<ChangeLogRelease>({
          version: '1.0.1',
          gitRef: 'my-custom-tag/1.0.1',
        }),
        partial<BranchUpgradeConfig>(),
      );

      expect(res).toEqual({
        url: 'https://example.com/correct',
        notesSourceUrl:
          'https://api.github.com/repos/some/other-repository/releases',
        id: 456,
        tag: 'my-custom-tag/1.0.1',
        name: 'some/dep',
        body: 'correct body\n',
      });
    });

    it('returns ChangeLogResult without release notes', async () => {
      httpMock
        .scope(
          'https://gitlab.com/api/v4/projects/gitlab-org%2Fgitter%2Fwebapp',
        )
        .get('/repository/tree?per_page=100&path=lib')
        .reply(200, [])
        .get('/releases?per_page=100')
        .reply(200, []);
      const input = {
        project: partial<ChangeLogProject>({
          type: 'gitlab',
          repository: 'gitlab-org/gitter/webapp',
          sourceDirectory: 'lib',
          apiBaseUrl: 'https://gitlab.com/api/v4/',
          baseUrl: 'https://gitlab.com/',
        }),
        versions: [
          partial<ChangeLogRelease>({
            version: '20.26.0',
            compare: { url: '' },
          }),
        ],
      } satisfies ChangeLogResult;
      await expect(
        addReleaseNotes(input, partial<BranchUpgradeConfig>()),
      ).resolves.toEqual({
        hasReleaseNotes: false,
        project: {
          repository: 'gitlab-org/gitter/webapp',
          type: 'gitlab',
          sourceDirectory: 'lib',
          apiBaseUrl: 'https://gitlab.com/api/v4/',
          baseUrl: 'https://gitlab.com/',
        },
        versions: [
          {
            compare: {
              url: '',
            },
            releaseNotes: null,
            version: '20.26.0',
          },
        ],
      });
    });

    it('stops fetching further release notes once the platform PR body limit is reached for fetchChangeLogs=pr', async () => {
      platform.maxBodyLength.mockReturnValue(50);
      githubReleasesMock.mockResolvedValueOnce([
        {
          id: 1,
          version: '2.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'https://example.com/2.0.0',
          description: 'a'.repeat(100),
          name: 'release',
        },
      ]);
      const packageCacheGetSpy = vi.spyOn(packageCache, 'get');

      const input = {
        project: partial<ChangeLogProject>({
          type: 'github',
          // Using a `repositoriesToSkipMdFetching` repository avoids the need
          // to mock the changelog markdown-file lookup for this test.
          repository: 'react/react-native',
          packageName: 'react-native',
          apiBaseUrl: 'https://api.github.com/',
          baseUrl: 'https://github.com/',
        }),
        versions: [
          partial<ChangeLogRelease>({
            version: '2.0.0',
            compare: {
              url: 'https://github.com/react/react-native/compare/1.0.0...2.0.0',
            },
          }),
          partial<ChangeLogRelease>({
            version: '1.0.0',
            compare: {
              url: 'https://github.com/react/react-native/compare/0.9.0...1.0.0',
            },
          }),
        ],
      } satisfies ChangeLogResult;

      const res = await addReleaseNotes(
        input,
        partial<BranchUpgradeConfig>({ fetchChangeLogs: 'pr' }),
      );

      expect(res?.hasReleaseNotes).toBeTrue();
      expect(res?.versions?.[0]?.releaseNotes?.body).toContain('a'.repeat(100));
      expect(res?.versions?.[1]?.releaseNotes).toEqual({
        url: 'https://github.com/react/react-native/compare/0.9.0...1.0.0',
        notesSourceUrl: '',
      });
      expect(packageCacheGetSpy).toHaveBeenCalledWith(
        'changelog-github-notes@v2',
        'react/react-native::2.0.0:',
      );
      expect(packageCacheGetSpy).not.toHaveBeenCalledWith(
        'changelog-github-notes@v2',
        'react/react-native::1.0.0:',
      );
    });

    it('skips versions without release notes once over the platform PR body limit, without a compare URL fallback', async () => {
      memCache.reset();
      platform.maxBodyLength.mockReturnValue(30);
      githubReleasesMock.mockResolvedValue([
        {
          id: 1,
          version: '2.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'https://example.com/2.0.0',
          description: 'a'.repeat(40),
          name: 'release',
        },
      ]);

      const input = {
        project: partial<ChangeLogProject>({
          type: 'github',
          repository: 'react/react-native',
          packageName: 'react-native',
          apiBaseUrl: 'https://api.github.com/',
          baseUrl: 'https://github.com/',
        }),
        versions: [
          partial<ChangeLogRelease>({
            // No release notes and no compare URL - still under budget, so
            // this shouldn't stop further versions being fetched.
            version: '3.0.0',
            compare: {},
          }),
          partial<ChangeLogRelease>({
            // Pushes us over the platform's body limit.
            version: '2.0.0',
            compare: {
              url: 'https://github.com/react/react-native/compare/1.0.0...2.0.0',
            },
          }),
          partial<ChangeLogRelease>({
            // Already over budget, and has no compare URL to fall back to.
            version: '1.0.0',
            compare: {},
          }),
        ],
      } satisfies ChangeLogResult;

      const res = await addReleaseNotes(
        input,
        partial<BranchUpgradeConfig>({ fetchChangeLogs: 'pr' }),
      );

      // Fetched (we were still under budget), but no match was found.
      expect(res?.versions?.[0]?.releaseNotes).toBeNull();
      expect(res?.versions?.[1]?.releaseNotes?.body).toContain('a'.repeat(40));
      // Skipped entirely (already over budget), so never even assigned.
      expect(res?.versions?.[2]?.releaseNotes).toBeUndefined();
    });

    it('does not cap fetching by the platform PR body limit for fetchChangeLogs=branch', async () => {
      platform.maxBodyLength.mockReturnValue(50);
      githubReleasesMock.mockResolvedValue([
        {
          id: 1,
          version: '2.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'https://example.com/2.0.0',
          description: 'a'.repeat(100),
          name: 'release',
        },
        {
          id: 2,
          version: '1.0.0',
          releaseTimestamp: '2019-01-01' as Timestamp,
          url: 'https://example.com/1.0.0',
          description: 'b'.repeat(100),
          name: 'release',
        },
      ]);

      const input = {
        project: partial<ChangeLogProject>({
          type: 'github',
          // A different `repositoriesToSkipMdFetching` repository to the
          // previous test, so its cached release list isn't reused here.
          repository: 'facebook/react-native',
          packageName: 'react-native',
          apiBaseUrl: 'https://api.github.com/',
          baseUrl: 'https://github.com/',
        }),
        versions: [
          partial<ChangeLogRelease>({
            version: '2.0.0',
            compare: {
              url: 'https://github.com/facebook/react-native/compare/1.0.0...2.0.0',
            },
          }),
          partial<ChangeLogRelease>({
            version: '1.0.0',
            compare: {
              url: 'https://github.com/facebook/react-native/compare/0.9.0...1.0.0',
            },
          }),
        ],
      } satisfies ChangeLogResult;

      const res = await addReleaseNotes(
        input,
        partial<BranchUpgradeConfig>({ fetchChangeLogs: 'branch' }),
      );

      expect(res?.versions?.[0]?.releaseNotes?.body).toContain('a'.repeat(100));
      expect(res?.versions?.[1]?.releaseNotes?.body).toContain('b'.repeat(100));
    });
  });

  describe('getReleaseList()', () => {
    it('should return release list for github repo', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          version: `v1.0.0`,
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 1,
          url: 'https://example.com',
          name: 'some/dep',
          description: 'some body',
        },
        {
          version: `v1.0.1`,
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 1,
          url: 'https://example.com',
          name: 'some/dep',
          description:
            'some body #123, [#124](https://github.com/some/yet-other-repository/issues/124)',
        },
      ]);
      const res = await getReleaseList(
        {
          ...githubProject,
          repository: 'some/yet-other-repository',
        },
        partial<ChangeLogRelease>(),
      );
      expect(res).toMatchObject([
        {
          notesSourceUrl:
            'https://api.github.com/repos/some/yet-other-repository/releases',
          tag: 'v1.0.0',
        },
        {
          body: 'some body #123, [#124](https://github.com/some/yet-other-repository/issues/124)',
          notesSourceUrl:
            'https://api.github.com/repos/some/yet-other-repository/releases',
          tag: 'v1.0.1',
        },
      ]);
    });

    it('should return release list for gitlab.com project', async () => {
      httpMock
        .scope('https://gitlab.com/')
        .get(
          '/api/v4/projects/some%2Fyet-other-repository/releases?per_page=100',
        )
        .reply(200, [
          { tag_name: `v1.0.0` },
          {
            tag_name: `v1.0.1`,
            body: 'some body #123, [#124](https://gitlab.com/some/yet-other-repository/issues/124)',
          },
        ]);
      const res = await getReleaseList(
        {
          ...gitlabProject,
          repository: 'some/yet-other-repository',
        },
        partial<ChangeLogRelease>(),
      );
      expect(res).toMatchObject([
        {
          notesSourceUrl:
            'https://gitlab.com/api/v4/projects/some%2Fyet-other-repository/releases',
          tag: 'v1.0.0',
          url: 'https://gitlab.com/some/yet-other-repository/-/releases/v1.0.0',
        },
        {
          notesSourceUrl:
            'https://gitlab.com/api/v4/projects/some%2Fyet-other-repository/releases',
          tag: 'v1.0.1',
          url: 'https://gitlab.com/some/yet-other-repository/-/releases/v1.0.1',
        },
      ]);
    });

    it('should return release list for self hosted gitlab project', async () => {
      hostRules.add({ token: 'some-token' });
      httpMock
        .scope('https://my.custom.domain/')
        .get(
          '/api/v4/projects/some%2Fyet-other-repository/releases?per_page=100',
        )
        .reply(200, [
          { tag_name: `v1.0.0` },
          {
            tag_name: `v1.0.1`,
            body: 'some body #123, [#124](https://my.custom.domain/some/yet-other-repository/issues/124)',
          },
        ]);
      const res = await getReleaseList(
        {
          ...gitlabProject,
          repository: 'some/yet-other-repository',
          apiBaseUrl: 'https://my.custom.domain/api/v4/',
          baseUrl: 'https://my.custom.domain/',
        },
        partial<ChangeLogRelease>(),
      );
      expect(res).toMatchObject([
        {
          notesSourceUrl:
            'https://my.custom.domain/api/v4/projects/some%2Fyet-other-repository/releases',
          tag: 'v1.0.0',
          url: 'https://my.custom.domain/some/yet-other-repository/-/releases/v1.0.0',
        },
        {
          notesSourceUrl:
            'https://my.custom.domain/api/v4/projects/some%2Fyet-other-repository/releases',
          tag: 'v1.0.1',
          url: 'https://my.custom.domain/some/yet-other-repository/-/releases/v1.0.1',
        },
      ]);
    });

    it('should return empty release list for self-hosted bitbucket-server', async () => {
      const res = await getReleaseList(
        {
          ...bitbucketServerProject,
          repository: 'some/yet-other-repository',
        },
        partial<ChangeLogRelease>(),
      );
      expect(res).toBeEmptyArray();
    });
    it('should return empty array for dev.azure.com project', async () => {
      const res = await getReleaseList(
        partial<ChangeLogProject>({
          ...azureProject,
        }),
        partial<ChangeLogRelease>({}),
      );
      expect(res).toBeEmptyArray();
    });
  });

  describe('getReleaseNotes()', () => {
    describe('fresh releases', () => {
      const freshRelease = partial<ChangeLogRelease>({
        version: '1.0.1',
        gitRef: '1.0.1',
        date: DateTime.now().toISO(),
      });

      it('refetches the release list when the release is missing', async () => {
        githubReleasesMock.mockResolvedValueOnce([]);
        httpMock
          .scope('https://api.github.com/')
          .get('/repos/some/other-repository/releases?per_page=100')
          .reply(200, [
            {
              id: 2,
              tag_name: '1.0.1',
              html_url:
                'https://github.com/some/other-repository/releases/1.0.1',
              name: 'some/dep',
              body: 'some body',
            },
          ]);

        const res = await getReleaseNotes(
          {
            ...githubProject,
            repository: 'some/other-repository',
            packageName: 'other',
          },
          freshRelease,
          partial<BranchUpgradeConfig>(),
        );

        expect(res).toMatchObject({
          tag: '1.0.1',
          url: 'https://github.com/some/other-repository/releases/1.0.1',
        });
      });

      it('returns null when refetching the release list fails', async () => {
        githubReleasesMock.mockResolvedValueOnce([]);
        httpMock
          .scope('https://api.github.com/')
          .get('/repos/some/other-repository/releases?per_page=100')
          .reply(404);

        const res = await getReleaseNotes(
          {
            ...githubProject,
            repository: 'some/other-repository',
            packageName: 'other',
          },
          freshRelease,
          partial<BranchUpgradeConfig>(),
        );

        expect(res).toBeNull();
      });

      it('does not refetch when the platform does not support it', async () => {
        httpMock
          .scope('https://api.gitlab.com/')
          .get('/projects/some%2Fother-repository/releases?per_page=100')
          .reply(200, []);

        const res = await getReleaseNotes(
          {
            ...gitlabProject,
            repository: 'some/other-repository',
            packageName: 'other',
            apiBaseUrl: 'https://api.gitlab.com/',
          },
          freshRelease,
          partial<BranchUpgradeConfig>(),
        );

        expect(res).toBeNull();
      });
    });

    it('should return null for release notes without body and name', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          version: '1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 1,
          url: 'https://github.com/some/other-repository/releases/1.0.0',
          name: '',
          description: '',
        },
        {
          version: '1.0.1',
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 2,
          url: 'https://github.com/some/other-repository/releases/1.0.1',
          name: '',
          description: '',
        },
      ]);
      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/repository',
          packageName: 'some',
        },
        partial<ChangeLogRelease>({
          version: '1.0.0',
          gitRef: '1.0.0',
        }),
        partial<BranchUpgradeConfig>(),
      );
      expect(res).toBeNull();
    });

    it('gets release notes with body ""', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          version: '1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 1,
          url: 'https://github.com/some/other-repository/releases/1.0.0',
          name: 'some/dep',
          description: 'some body',
        },
        {
          version: '1.0.1',
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 2,
          url: 'https://github.com/some/other-repository/releases/1.0.1',
          name: 'some/dep',
          description:
            'some body #123, [#124](https://github.com/some/yet-other-repository/issues/124)',
        },
      ]);
      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'other',
        },
        partial<ChangeLogRelease>({
          version: '1.0.1',
          gitRef: '1.0.1',
        }),
        partial<BranchUpgradeConfig>(),
      );
      expect(res).toEqual({
        body: 'some body [#123](https://github.com/some/other-repository/issues/123), [#124](https://github.com/some/yet-other-repository/issues/124)\n',
        id: 2,
        name: 'some/dep',
        notesSourceUrl:
          'https://api.github.com/repos/some/other-repository/releases',
        tag: '1.0.1',
        url: 'https://github.com/some/other-repository/releases/1.0.1',
      });
    });

    it('does not mutate the cached release list across lookups', async () => {
      memCache.init();
      try {
        const description = codeBlock`
        ## Features

        - some feature
      `;
        githubReleasesMock.mockResolvedValueOnce([
          {
            version: '1.0.1',
            releaseTimestamp: '2020-01-01' as Timestamp,
            id: 2,
            url: 'https://github.com/some/other-repository/releases/1.0.1',
            name: 'some release name',
            description,
          },
        ]);
        const project = {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'other',
        };
        const release = partial<ChangeLogRelease>({
          version: '1.0.1',
          gitRef: '1.0.1',
        });

        const first = await getReleaseNotes(
          project,
          release,
          partial<BranchUpgradeConfig>(),
        );
        const second = await getReleaseNotes(
          project,
          release,
          partial<BranchUpgradeConfig>(),
        );

        expect(first?.body).toBe('#### Features\n\n- some feature\n');
        expect(second).toEqual(first);
        expect(githubReleasesMock).toHaveBeenCalledOnce();

        const [cachedRelease] = await getCachedReleaseList(
          project,
          release,
          getChangeLogSourceFor(project.type)!,
        );
        expect(cachedRelease.body).toBe(description);
      } finally {
        memCache.reset();
      }
    });

    it('gets release notes with name ""', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          version: '1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 1,
          url: 'https://github.com/some/other-repository/releases/1.0.0',
          name: 'some/dep',
          description: '',
        },
        {
          version: '1.0.1',
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 2,
          url: 'https://github.com/some/other-repository/releases/1.0.1',
          name: 'some release name',
          description: '',
        },
      ]);
      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'other',
        },
        partial<ChangeLogRelease>({
          version: '1.0.1',
          gitRef: '1.0.1',
        }),
        partial<BranchUpgradeConfig>(),
      );
      expect(res).toEqual({
        body: '',
        id: 2,
        name: 'some release name',
        notesSourceUrl:
          'https://api.github.com/repos/some/other-repository/releases',
        tag: '1.0.1',
        url: 'https://github.com/some/other-repository/releases/1.0.1',
      });
    });

    it('filters release note name when same as version', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          version: '1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 1,
          url: 'https://github.com/some/other-repository/releases/1.0.0',
          name: 'Release v1.0.0',
          description: 'some body',
        },
        {
          version: '1.0.1',
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 2,
          url: 'https://github.com/some/other-repository/releases/1.0.1',
          name: '1.0.1',
          description: 'some body',
        },
      ]);
      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'other',
        },
        partial<ChangeLogRelease>({
          version: '1.0.1',
          gitRef: '1.0.1',
        }),
        partial<BranchUpgradeConfig>(),
      );
      expect(res).toEqual({
        body: 'some body\n',
        id: 2,
        name: undefined,
        notesSourceUrl:
          'https://api.github.com/repos/some/other-repository/releases',
        tag: '1.0.1',
        url: 'https://github.com/some/other-repository/releases/1.0.1',
      });
    });

    it('strips release note with version prefixed name', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          version: '1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 1,
          url: 'https://github.com/some/other-repository/releases/1.0.1',
          name: 'some/dep',
          description: 'some body',
        },
        {
          version: '1.0.1',
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 2,
          url: 'https://github.com/some/other-repository/releases/1.0.1',
          name: 'v1.0.1 some release',
          description: 'some body',
        },
      ]);
      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'other',
        },
        partial<ChangeLogRelease>({
          version: '1.0.1',
          gitRef: '1.0.1',
        }),
        partial<BranchUpgradeConfig>(),
      );
      expect(res).toEqual({
        body: 'some body\n',
        id: 2,
        name: 'some release',
        notesSourceUrl:
          'https://api.github.com/repos/some/other-repository/releases',
        tag: '1.0.1',
        url: 'https://github.com/some/other-repository/releases/1.0.1',
      });
    });

    it('release notes without body and name that matches version tag returns null', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          version: '1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 1,
          url: 'correct/url/tag.com',
          name: 'some/dep',
          description: '',
        },
        {
          version: '1.0.1',
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 2,
          url: 'correct/url/tag.com',
          name: '1.0.1',
          description: '',
        },
      ]);
      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'other',
        },
        partial<ChangeLogRelease>({
          version: '1.0.1',
          gitRef: '1.0.1',
        }),
        partial<BranchUpgradeConfig>(),
      );
      expect(res).toBeNull();
    });

    it('gets release notes with body "v"', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          version: 'v1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 1,
          url: 'https://github.com/some/other-repository/releases/v1.0.0',
          name: 'some/dep',
          description: 'some body',
        },
        {
          version: 'v1.0.1',
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 2,
          url: 'https://github.com/some/other-repository/releases/v1.0.1',
          name: 'some/dep',
          description:
            'some body #123, [#124](https://github.com/some/yet-other-repository/issues/124)',
        },
      ]);
      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'other',
        },
        partial<ChangeLogRelease>({
          version: '1.0.1',
          gitRef: '1.0.1',
        }),
        partial<BranchUpgradeConfig>(),
      );
      expect(res).toEqual({
        body: 'some body [#123](https://github.com/some/other-repository/issues/123), [#124](https://github.com/some/yet-other-repository/issues/124)\n',
        id: 2,
        name: 'some/dep',
        notesSourceUrl:
          'https://api.github.com/repos/some/other-repository/releases',
        tag: 'v1.0.1',
        url: 'https://github.com/some/other-repository/releases/v1.0.1',
      });
    });

    it('gets release notes with body "other-" (packageName)', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          version: 'other-1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 1,
          url: 'https://github.com/some/other-repository/releases/other-1.0.0',
          name: 'some/dep',
          description: 'some body',
        },
        {
          version: 'other-1.0.1',
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 2,
          url: 'https://github.com/some/other-repository/releases/other-1.0.1',
          name: 'some/dep',
          description:
            'some body #123, [#124](https://github.com/some/yet-other-repository/issues/124)',
        },
      ]);

      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'other',
        },
        partial<ChangeLogRelease>({
          version: '1.0.1',
          gitRef: '1.0.1',
        }),
        partial<BranchUpgradeConfig>(),
      );
      expect(res).toEqual({
        body: 'some body [#123](https://github.com/some/other-repository/issues/123), [#124](https://github.com/some/yet-other-repository/issues/124)\n',
        id: 2,
        name: 'some/dep',
        notesSourceUrl:
          'https://api.github.com/repos/some/other-repository/releases',
        tag: 'other-1.0.1',
        url: 'https://github.com/some/other-repository/releases/other-1.0.1',
      });
    });

    it('gets release notes with body "other-" (depName)', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          version: 'other-1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 1,
          url: 'https://github.com/some/other-repository/releases/other-1.0.0',
          name: 'some/dep',
          description: 'some body',
        },
        {
          version: 'other-1.0.1',
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 2,
          url: 'https://github.com/some/other-repository/releases/other-1.0.1',
          name: 'some/dep',
          description:
            'some body #123, [#124](https://github.com/some/yet-other-repository/issues/124)',
        },
      ]);

      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'some.registry/some/other',
          depName: 'other',
        },
        partial<ChangeLogRelease>({
          version: '1.0.1',
          gitRef: '1.0.1',
        }),
        partial<BranchUpgradeConfig>(),
      );
      expect(res).toEqual({
        body: 'some body [#123](https://github.com/some/other-repository/issues/123), [#124](https://github.com/some/yet-other-repository/issues/124)\n',
        id: 2,
        name: 'some/dep',
        notesSourceUrl:
          'https://api.github.com/repos/some/other-repository/releases',
        tag: 'other-1.0.1',
        url: 'https://github.com/some/other-repository/releases/other-1.0.1',
      });
    });

    it('gets release notes with body "other_v"', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          version: 'other_v1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 1,
          url: 'https://github.com/some/other-repository/releases/other_v1.0.0',
          name: 'some/dep',
          description: 'some body',
        },
        {
          version: 'other_v1.0.1',
          releaseTimestamp: '2020-01-01' as Timestamp,
          id: 2,
          url: 'https://github.com/some/other-repository/releases/other_v1.0.1',
          name: 'some/dep',
          description:
            'some body #123, [#124](https://github.com/some/yet-other-repository/issues/124)',
        },
      ]);

      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'other',
        },
        partial<ChangeLogRelease>({
          version: '1.0.1',
          gitRef: '1.0.1',
        }),
        partial<BranchUpgradeConfig>(),
      );
      expect(res).toEqual({
        body: 'some body [#123](https://github.com/some/other-repository/issues/123), [#124](https://github.com/some/yet-other-repository/issues/124)\n',
        id: 2,
        name: 'some/dep',
        notesSourceUrl:
          'https://api.github.com/repos/some/other-repository/releases',
        tag: 'other_v1.0.1',
        url: 'https://github.com/some/other-repository/releases/other_v1.0.1',
      });
    });

    it('gets release notes with body "other@"', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          version: 'other@1.0.0',
          id: 1,
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'https://github.com/some/other-repository/releases/other@1.0.0',
          name: 'some/dep',
          description: 'some body',
        },
        {
          version: 'other@1.0.1',
          description:
            'some body #123, [#124](https://github.com/some/yet-other-repository/issues/124)',
          id: 2,
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'https://github.com/some/other-repository/releases/other@1.0.1',
          name: 'some/dep',
        },
      ] satisfies GithubReleaseItem[]);
      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'other',
        },
        partial<ChangeLogRelease>({
          version: '1.0.1',
          gitRef: '1.0.1',
        }),
        partial<BranchUpgradeConfig>(),
      );
      expect(res).toEqual({
        body: 'some body [#123](https://github.com/some/other-repository/issues/123), [#124](https://github.com/some/yet-other-repository/issues/124)\n',
        id: 2,
        name: 'some/dep',
        notesSourceUrl:
          'https://api.github.com/repos/some/other-repository/releases',
        tag: 'other@1.0.1',
        url: 'https://github.com/some/other-repository/releases/other@1.0.1',
      });
    });

    it('gets release notes with body "other/"', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          version: 'other/1.0.0',
          id: 1,
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'https://github.com/some/other-repository/releases/other/1.0.0',
          name: 'some/dep',
          description: 'some body',
        },
        {
          version: 'other/1.0.1',
          description:
            'some body #123, [#124](https://github.com/some/yet-other-repository/issues/124)',
          id: 2,
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'https://github.com/some/other-repository/releases/other/1.0.1',
          name: 'some/dep',
        },
      ] satisfies GithubReleaseItem[]);
      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'other',
        },
        partial<ChangeLogRelease>({
          version: '1.0.1',
          gitRef: '1.0.1',
        }),
        partial<BranchUpgradeConfig>(),
      );
      expect(res).toEqual({
        body: 'some body [#123](https://github.com/some/other-repository/issues/123), [#124](https://github.com/some/yet-other-repository/issues/124)\n',
        id: 2,
        name: 'some/dep',
        notesSourceUrl:
          'https://api.github.com/repos/some/other-repository/releases',
        tag: 'other/1.0.1',
        url: 'https://github.com/some/other-repository/releases/other/1.0.1',
      });
    });

    it('gets release notes with body "other/v"', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          version: 'other/v1.0.0',
          id: 1,
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'https://github.com/some/other-repository/releases/other/v1.0.0',
          name: 'some/dep',
          description: 'some body',
        },
        {
          version: 'other/v1.0.1',
          description:
            'some body #123, [#124](https://github.com/some/yet-other-repository/issues/124)',
          id: 2,
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'https://github.com/some/other-repository/releases/other/v1.0.1',
          name: 'some/dep',
        },
      ] satisfies GithubReleaseItem[]);
      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'other',
        },
        partial<ChangeLogRelease>({
          version: '1.0.1',
          gitRef: '1.0.1',
        }),
        partial<BranchUpgradeConfig>(),
      );
      expect(res).toEqual({
        body: 'some body [#123](https://github.com/some/other-repository/issues/123), [#124](https://github.com/some/yet-other-repository/issues/124)\n',
        id: 2,
        name: 'some/dep',
        notesSourceUrl:
          'https://api.github.com/repos/some/other-repository/releases',
        tag: 'other/v1.0.1',
        url: 'https://github.com/some/other-repository/releases/other/v1.0.1',
      });
    });

    it('gets release notes with body from gitlab repo ""', async () => {
      const prefix = '';
      httpMock
        .scope('https://api.gitlab.com/')
        .get('/projects/some%2Fother-repository/releases?per_page=100')
        .reply(200, [
          { tag_name: `${prefix}1.0.0` },
          {
            tag_name: `${prefix}1.0.1`,
            description:
              'some body #123, [#124](https://gitlab.com/some/yet-other-repository/issues/124)',
          },
        ]);

      const res = await getReleaseNotes(
        {
          ...gitlabProject,
          repository: 'some/other-repository',
          packageName: 'other',
          apiBaseUrl: 'https://api.gitlab.com/',
        },
        partial<ChangeLogRelease>({
          version: '1.0.1',
          gitRef: '1.0.1',
        }),
        partial<BranchUpgradeConfig>(),
      );
      expect(res).toEqual({
        body: 'some body #123, [#124](https://gitlab.com/some/yet-other-repository/issues/124)',
        name: undefined,
        notesSourceUrl:
          'https://api.gitlab.com/projects/some%2Fother-repository/releases',
        tag: '1.0.1',
        url: 'https://gitlab.com/some/other-repository/tags/1.0.1',
      });
    });

    it('gets release notes with body from gitlab repo "v"', async () => {
      const prefix = 'v';
      httpMock
        .scope('https://api.gitlab.com/')
        .get('/projects/some%2Fother-repository/releases?per_page=100')
        .reply(200, [
          { tag_name: `${prefix}1.0.0` },
          {
            tag_name: `${prefix}1.0.1`,
            description:
              'some body #123, [#124](https://gitlab.com/some/yet-other-repository/issues/124)',
          },
        ]);

      const res = await getReleaseNotes(
        {
          ...gitlabProject,
          repository: 'some/other-repository',
          packageName: 'other',
          apiBaseUrl: 'https://api.gitlab.com/',
        },
        partial<ChangeLogRelease>({
          version: '1.0.1',
          gitRef: '1.0.1',
        }),
        partial<BranchUpgradeConfig>(),
      );
      expect(res).toEqual({
        body: 'some body #123, [#124](https://gitlab.com/some/yet-other-repository/issues/124)',
        name: undefined,
        notesSourceUrl:
          'https://api.gitlab.com/projects/some%2Fother-repository/releases',
        tag: 'v1.0.1',
        url: 'https://gitlab.com/some/other-repository/tags/v1.0.1',
      });
    });

    it('gets release notes with body from gitlab repo "other-"', async () => {
      const prefix = 'other-';
      httpMock
        .scope('https://api.gitlab.com/')
        .get('/projects/some%2Fother-repository/releases?per_page=100')
        .reply(200, [
          { tag_name: `${prefix}1.0.0` },
          {
            tag_name: `${prefix}1.0.1`,
            description:
              'some body #123, [#124](https://gitlab.com/some/yet-other-repository/issues/124)',
          },
        ]);

      const res = await getReleaseNotes(
        {
          ...gitlabProject,
          repository: 'some/other-repository',
          packageName: 'other',
          apiBaseUrl: 'https://api.gitlab.com/',
        },
        partial<ChangeLogRelease>({
          version: '1.0.1',
          gitRef: '1.0.1',
        }),
        partial<BranchUpgradeConfig>(),
      );
      expect(res).toEqual({
        body: 'some body #123, [#124](https://gitlab.com/some/yet-other-repository/issues/124)',
        name: undefined,
        notesSourceUrl:
          'https://api.gitlab.com/projects/some%2Fother-repository/releases',
        tag: 'other-1.0.1',
        url: 'https://gitlab.com/some/other-repository/tags/other-1.0.1',
      });
    });

    it('gets null from repository without gitlab/github in domain', async () => {
      const res = await getReleaseNotes(
        partial<ChangeLogProject>({
          repository: 'some/repository',
          packageName: 'other',
          apiBaseUrl: 'https://api.lol.lol/',
          baseUrl: 'https://lol.lol/',
        }),
        partial<ChangeLogRelease>({
          version: '1.0.1',
          gitRef: '1.0.1',
        }),
        partial<BranchUpgradeConfig>(),
      );
      expect(res).toBeNull();
    });

    it('handles same version but different repo releases', async () => {
      const packageName = 'correctTagPrefix/exampleDep';
      githubReleasesMock.mockResolvedValueOnce([
        {
          id: 1,
          version: `${packageName}@1.0.0`,
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'correct/url/tag.com',
          name: 'some/dep',
          description: 'some body',
        },
        {
          id: 2,
          version: `someOtherRelease1/exampleDep_1.0.0`,
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'correct/url/tag.com',
          name: 'some/dep',
          description: 'some body',
        },
        {
          id: 3,
          version: `someOtherRelease2/exampleDep-1.0.0`,
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'correct/url/tag.com',
          name: 'some/dep',
          description: 'some body',
        },
      ]);
      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'exampleDep',
        },
        partial<ChangeLogRelease>({
          version: '1.0.0',
          gitRef: '1.0.0',
        }),
        partial<BranchUpgradeConfig>(),
      );
      expect(res).toEqual({
        url: 'correct/url/tag.com',
        notesSourceUrl:
          'https://api.github.com/repos/some/other-repository/releases',
        id: 1,
        tag: 'correctTagPrefix/exampleDep@1.0.0',
        name: 'some/dep',
        body: 'some body\n',
      });
    });

    it('matches a host-qualified name on its trailing name', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          id: 1,
          version: 'exampleChart-1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'wrong/url/tag.com',
          name: 'some/dep',
          description: 'some old body',
        },
        {
          id: 2,
          version: 'exampleChart-1.0.1',
          releaseTimestamp: '2020-01-02' as Timestamp,
          url: 'correct/url/tag.com',
          name: 'some/dep',
          description: 'some body',
        },
      ]);

      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'some.registry/some/charts/exampleChart',
          depName: 'some.registry/some/charts/exampleChart',
        },
        partial<ChangeLogRelease>({
          version: '1.0.1',
          gitRef: '1.0.1',
        }),
        partial<BranchUpgradeConfig>(),
      );

      expect(res).toEqual({
        url: 'correct/url/tag.com',
        notesSourceUrl:
          'https://api.github.com/repos/some/other-repository/releases',
        id: 2,
        tag: 'exampleChart-1.0.1',
        name: 'some/dep',
        body: 'some body\n',
      });
    });

    it('matches a host-qualified name on its unqualified name', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          id: 1,
          version: 'charts/podinfo-1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'correct/url/tag.com',
          name: 'some/dep',
          description: 'some body',
        },
      ]);

      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'ghcr.io/charts/podinfo',
        },
        partial<ChangeLogRelease>({
          version: '1.0.0',
          gitRef: '1.0.0',
        }),
        partial<BranchUpgradeConfig>(),
      );

      expect(res).toEqual({
        url: 'correct/url/tag.com',
        notesSourceUrl:
          'https://api.github.com/repos/some/other-repository/releases',
        id: 1,
        tag: 'charts/podinfo-1.0.0',
        name: 'some/dep',
        body: 'some body\n',
      });
    });

    it('matches a host-qualified name with a port', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          id: 1,
          version: 'exampleChart-1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'correct/url/tag.com',
          name: 'some/dep',
          description: 'some body',
        },
      ]);

      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'some.registry:5000/some/charts/exampleChart',
        },
        partial<ChangeLogRelease>({
          version: '1.0.0',
          gitRef: '1.0.0',
        }),
        partial<BranchUpgradeConfig>(),
      );

      expect(res).toEqual({
        url: 'correct/url/tag.com',
        notesSourceUrl:
          'https://api.github.com/repos/some/other-repository/releases',
        id: 1,
        tag: 'exampleChart-1.0.0',
        name: 'some/dep',
        body: 'some body\n',
      });
    });

    it('matches a localhost-qualified name with a port', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          id: 1,
          version: 'exampleChart-1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'correct/url/tag.com',
          name: 'some/dep',
          description: 'some body',
        },
      ]);

      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'localhost:5000/charts/exampleChart',
        },
        partial<ChangeLogRelease>({
          version: '1.0.0',
          gitRef: '1.0.0',
        }),
        partial<BranchUpgradeConfig>(),
      );

      expect(res).toEqual({
        url: 'correct/url/tag.com',
        notesSourceUrl:
          'https://api.github.com/repos/some/other-repository/releases',
        id: 1,
        tag: 'exampleChart-1.0.0',
        name: 'some/dep',
        body: 'some body\n',
      });
    });

    it('does not match an unrelated tag for a name with a trailing slash', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          id: 1,
          version: '_1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'wrong/url/tag.com',
          name: 'some/dep',
          description: 'some body',
        },
      ]);

      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'some.registry/charts/exampleChart/',
        },
        partial<ChangeLogRelease>({
          version: '1.0.0',
          gitRef: '1.0.0',
        }),
        partial<BranchUpgradeConfig>(),
      );

      expect(res).toBeNull();
    });

    it('does not match a scoped npm package on its trailing name', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          id: 1,
          version: 'node-1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'wrong/url/tag.com',
          name: 'some/dep',
          description: 'some body',
        },
      ]);

      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: '@types/node',
        },
        partial<ChangeLogRelease>({
          version: '1.0.0',
          gitRef: '1.0.0',
        }),
        partial<BranchUpgradeConfig>(),
      );

      expect(res).toBeNull();
    });

    it('does not treat regex characters in the name as wildcards', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          id: 1,
          version: 'depXjs-1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'wrong/url/tag.com',
          name: 'some/dep',
          description: 'some body',
        },
      ]);

      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'dep.js',
        },
        partial<ChangeLogRelease>({
          version: '1.0.0',
          gitRef: '1.0.0',
        }),
        partial<BranchUpgradeConfig>(),
      );

      expect(res).toBeNull();
    });

    it('returns null when neither packageName nor depName is set', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          id: 1,
          version: 'dep-1.0.0',
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'wrong/url/tag.com',
          name: 'some/dep',
          description: 'some body',
        },
      ]);

      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
        },
        partial<ChangeLogRelease>({
          version: '1.0.0',
          gitRef: '1.0.0',
        }),
        partial<BranchUpgradeConfig>(),
      );

      expect(res).toBeNull();
    });

    it('fallback to extractVersion', async () => {
      githubReleasesMock.mockResolvedValueOnce([
        {
          id: 123,
          version: `app-1.0.0`,
          releaseTimestamp: '2020-01-01' as Timestamp,
          url: 'correct/url/tag.com',
          description: 'some body',
          name: 'some/dep',
        },
      ]);
      const res = await getReleaseNotes(
        {
          ...githubProject,
          repository: 'some/other-repository',
          packageName: 'exampleDep',
        },
        partial<ChangeLogRelease>({
          version: '1.0.0',
          gitRef: '1.0.0',
        }),
        partial<BranchUpgradeConfig>({
          extractVersion: 'app-(?<version>[0-9.]*)',
        }),
      );
      expect(res).toEqual({
        url: 'correct/url/tag.com',
        notesSourceUrl:
          'https://api.github.com/repos/some/other-repository/releases',
        id: 123,
        tag: 'app-1.0.0',
        name: 'some/dep',
        body: 'some body\n',
      });
    });
  });

  describe('getReleaseNotesMd()', () => {
    it('handles not found', async () => {
      httpMock.scope('https://api.github.com').get('/repos/chalk').reply(404);
      const res = await getReleaseNotesMd(
        {
          ...githubProject,
          repository: 'chalk',
        },
        partial<ChangeLogRelease>({
          version: '2.0.0',
          gitRef: '2.0.0',
        }),
      );
      expect(res).toBeNull();
    });

    it('handles files mismatch', async () => {
      httpMock
        .scope('https://api.github.com')
        .get('/repos/chalk')
        .reply(200)
        .get('/repos/chalk/git/trees/HEAD')
        .reply(200, {
          tree: [
            { name: 'lib', type: 'tree' },
            { name: 'README.md', type: 'blob' },
          ],
        });
      const res = await getReleaseNotesMd(
        {
          ...githubProject,
          repository: 'chalk',
        },
        partial<ChangeLogRelease>({
          version: '2.0.0',
          gitRef: '2.0.0',
        }),
      );
      expect(res).toBeNull();
    });

    it('handles files mismatch for Azure', async () => {
      vi.spyOn(azureHelper, 'getItem').mockResolvedValue(azureItemsResponse);

      vi.spyOn(azureHelper, 'getTrees').mockResolvedValue({
        treeEntries: [
          { relativePath: 'lib', gitObjectType: GitObjectType.Tree },
          { relativePath: 'README.md', gitObjectType: GitObjectType.Blob },
        ],
      });

      const res = await getReleaseNotesMd(
        {
          ...azureProject,
          repository: 'some-repo',
        },
        partial<ChangeLogRelease>({
          version: '2.0.0',
          gitRef: '2.0.0',
        }),
      );
      expect(res).toBeNull();
    });

    it('handles wrong format', async () => {
      httpMock
        .scope('https://api.github.com')
        .get('/repos/some/repository1')
        .reply(200)
        .get('/repos/some/repository1/git/trees/HEAD')
        .reply(200, githubTreeResponse)
        .get('/repos/some/repository1/git/blobs/abcd')
        .reply(200, {
          content: toBase64('not really markdown'),
        });
      const res = await getReleaseNotesMd(
        {
          ...githubProject,
          repository: 'some/repository1',
        },
        partial<ChangeLogRelease>({
          version: '1.0.0',
          gitRef: '1.0.0',
        }),
      );
      expect(res).toBeNull();
    });

    it('handles bad markdown', async () => {
      httpMock
        .scope('https://api.github.com')
        .get('/repos/some/repository2')
        .reply(200)
        .get('/repos/some/repository2/git/trees/HEAD')
        .reply(200, githubTreeResponse)
        .get('/repos/some/repository2/git/blobs/abcd')
        .reply(200, {
          content: toBase64(`#\nha\nha\n#\nha\nha`),
        });
      const res = await getReleaseNotesMd(
        {
          ...githubProject,
          repository: 'some/repository2',
        },
        partial<ChangeLogRelease>({
          version: '1.0.0',
          gitRef: '1.0.0',
        }),
      );
      expect(res).toBeNull();
    });

    it('handles bitbucket release notes link', async () => {
      httpMock
        .scope('https://api.bitbucket.org')
        .get('/2.0/repositories/some-org/some-repo/src/HEAD?pagelen=100')
        .reply(200, bitbucketTreeResponse)
        .get('/2.0/repositories/some-org/some-repo/src/abcd/CHANGELOG.md')
        .reply(200, angularJsChangelogMd);

      const res = await getReleaseNotesMd(
        {
          ...bitbucketProject,
          repository: 'some-org/some-repo',
        },
        partial<ChangeLogRelease>({
          version: '1.6.9',
          gitRef: '1.6.9',
        }),
      );
      expect(res).toMatchObject({
        notesSourceUrl:
          'https://bitbucket.org/some-org/some-repo/src/HEAD/CHANGELOG.md',
        url: 'https://bitbucket.org/some-org/some-repo/src/HEAD/CHANGELOG.md#169-fiery-basilisk-2018-02-02',
      });
    });

    it('handles bitbucket-server release notes link', async () => {
      httpMock
        .scope(bitbucketServerProject.apiBaseUrl)
        .get('/projects/some-org/repos/some-repo/files?limit=100')
        .reply(200, {
          isLastPage: true,
          values: ['CHANGELOG.md'],
        })
        .get('/projects/some-org/repos/some-repo/raw/CHANGELOG.md')
        .reply(200, angularJsChangelogMd);

      const res = await getReleaseNotesMd(
        {
          ...bitbucketServerProject,
          repository: 'some-org/some-repo',
        },
        partial<ChangeLogRelease>({
          version: '1.6.9',
          gitRef: '1.6.9',
        }),
      );

      const notesSourceUrl = `${bitbucketServerProject.baseUrl}projects/some-org/repos/some-repo/browse/CHANGELOG.md?at=HEAD`;
      expect(res).toMatchObject({
        notesSourceUrl,
        url: `${notesSourceUrl}#169-fiery-basilisk-2018-02-02`,
      });
    });

    it('parses angular.js', async () => {
      httpMock
        .scope('https://api.github.com')
        .get('/repos/angular/angular.js')
        .reply(200)
        .get('/repos/angular/angular.js/git/trees/HEAD')
        .reply(200, githubTreeResponse)
        .get('/repos/angular/angular.js/git/blobs/abcd')
        .reply(200, {
          content: toBase64(angularJsChangelogMd),
        });
      const res = await getReleaseNotesMd(
        {
          ...githubProject,
          repository: 'angular/angular.js',
        },
        partial<ChangeLogRelease>({
          version: '1.6.9',
          gitRef: '1.6.9',
        }),
      );
      expect(res).toMatchObject({
        notesSourceUrl:
          'https://github.com/angular/angular.js/blob/HEAD/CHANGELOG.md',
        url: 'https://github.com/angular/angular.js/blob/HEAD/CHANGELOG.md#169-fiery-basilisk-2018-02-02',
      });
      expect(res?.body).toStartWith('#### Bug Fixes\n');
      expect(res?.body).toContain('#### New Features');
      expect(res?.body).toEndWith(
        '[#15105](https://github.com/angular/angular.js/issues/15105))\n',
      );
      // the neighboring 1.6.8 section must not leak in
      expect(res?.body).not.toContain('beneficial-tincture');
      expect(res?.body).not.toContain('always decode special chars');
    });

    it('parses gitlab.com/gitlab-org/gitter/webapp', async () => {
      httpMock
        .scope('https://api.gitlab.com/')
        .get(
          '/projects/gitlab-org%2Fgitter%2Fwebapp/repository/tree?per_page=100',
        )
        .reply(200, gitlabTreeResponse)
        .get('/projects/gitlab-org%2Fgitter%2Fwebapp/repository/blobs/abcd/raw')
        .reply(200, gitterWebappChangelogMd);
      const res = await getReleaseNotesMd(
        {
          ...gitlabProject,
          repository: 'gitlab-org/gitter/webapp',
          apiBaseUrl: 'https://api.gitlab.com/',
        },
        partial<ChangeLogRelease>({
          version: '20.26.0',
          gitRef: '20.26.0',
        }),
      );

      expect(res).toMatchObject({
        notesSourceUrl:
          'https://gitlab.com/gitlab-org/gitter/webapp/blob/HEAD/CHANGELOG.md',
        url: 'https://gitlab.com/gitlab-org/gitter/webapp/blob/HEAD/CHANGELOG.md#20260---2020-05-18',
      });

      expect(res?.body).toStartWith(
        '- Removing markup from a part of the French translation, <https://gitlab.com/gitlab-org/gitter/webapp/-/merge_requests/1878>\n',
      );
      expect(res?.body).toContain('- Add GitLab branding to the left-menu,');
      expect(res?.body).toEndWith(
        '- Thanks to [@biesiad](https://gitlab.com/biesiad) for the contribution\n',
      );
      // the neighboring 20.26.1 and 20.25.0 sections must not leak in
      expect(res?.body).not.toContain(
        'Optimizing MongoDB query for chat archive',
      );
      expect(res?.body).not.toContain(
        'Fix collaborators view by listening on room id change',
      );
    });

    it('parses self hosted gitlab', async () => {
      hostRules.add({ token: 'some-token' });
      httpMock
        .scope('https://my.custom.domain/')
        .get(
          '/projects/gitlab-org%2Fgitter%2Fwebapp/repository/tree?per_page=100',
        )
        .reply(200, gitlabTreeResponse)
        .get('/projects/gitlab-org%2Fgitter%2Fwebapp/repository/blobs/abcd/raw')
        .reply(200, gitterWebappChangelogMd);
      const res = await getReleaseNotesMd(
        {
          ...gitlabProject,
          repository: 'gitlab-org/gitter/webapp',
          apiBaseUrl: 'https://my.custom.domain/',
          baseUrl: 'https://my.custom.domain/',
        },
        partial<ChangeLogRelease>({
          version: '20.26.0',
          gitRef: '20.26.0',
        }),
      );

      expect(res).toMatchObject({
        notesSourceUrl:
          'https://my.custom.domain/gitlab-org/gitter/webapp/blob/HEAD/CHANGELOG.md',
        url: 'https://my.custom.domain/gitlab-org/gitter/webapp/blob/HEAD/CHANGELOG.md#20260---2020-05-18',
      });

      expect(res?.body).toStartWith(
        '- Removing markup from a part of the French translation, <https://gitlab.com/gitlab-org/gitter/webapp/-/merge_requests/1878>\n',
      );
      expect(res?.body).toContain('- Add GitLab branding to the left-menu,');
      expect(res?.body).toEndWith(
        '- Thanks to [@biesiad](https://gitlab.com/biesiad) for the contribution\n',
      );
      // the neighboring 20.26.1 and 20.25.0 sections must not leak in
      expect(res?.body).not.toContain(
        'Optimizing MongoDB query for chat archive',
      );
      expect(res?.body).not.toContain(
        'Fix collaborators view by listening on room id change',
      );
    });

    it('parses jest', async () => {
      httpMock
        .scope('https://api.github.com')
        .get('/repos/facebook/jest')
        .reply(200)
        .get('/repos/facebook/jest/git/trees/HEAD')
        .reply(200, githubTreeResponse)
        .get('/repos/facebook/jest/git/blobs/abcd')
        .reply(200, {
          content: toBase64(jestChangelogMd),
        });
      const res = await getReleaseNotesMd(
        {
          ...githubProject,
          repository: 'facebook/jest',
        },
        partial<ChangeLogRelease>({
          version: '22.0.0',
          gitRef: '22.0.0',
        }),
      );

      expect(res).toMatchObject({
        notesSourceUrl:
          'https://github.com/facebook/jest/blob/HEAD/CHANGELOG.md',
        url: 'https://github.com/facebook/jest/blob/HEAD/CHANGELOG.md#jest-2200',
      });
      expect(res?.body).toStartWith('##### Fixes\n');
      expect(res?.body).toContain('##### Features');
      expect(res?.body).toContain('##### Chore & Maintenance');
      expect(res?.body).toContain('Add Global Setup/Teardown options');
      expect(res?.body).toEndWith(
        '([#5007](https://github.com/facebook/jest/pull/5007))\n',
      );
      // the neighboring jest 22.0.1 and jest 21.2.1 sections must not leak in
      expect(res?.body).not.toContain(
        'fix error for test files providing coverage',
      );
      expect(res?.body).not.toContain('Fix watchAll not running tests on save');
    });

    it('handles github sourceDirectory', async () => {
      const sourceDirectory = 'packages/foo';
      const subdirTree = clone(githubTreeResponse);
      for (const file of subdirTree.tree) {
        file.path = `${sourceDirectory}/${file.path}`;
      }
      httpMock
        .scope('https://api.github.com')
        .get('/repos/nodeca/js-yaml')
        .reply(200)
        .get('/repos/nodeca/js-yaml/git/trees/HEAD?recursive=1')
        .reply(200, subdirTree)
        .get('/repos/nodeca/js-yaml/git/blobs/abcd')
        .reply(200, {
          content: toBase64(jsYamlChangelogMd),
        });
      const res = await getReleaseNotesMd(
        {
          ...githubProject,
          repository: 'nodeca/js-yaml',
          sourceDirectory,
        },
        partial<ChangeLogRelease>({
          version: '3.10.0',
          gitRef: '3.10.0',
        }),
      );

      expect(res).toMatchObject({
        notesSourceUrl:
          'https://github.com/nodeca/js-yaml/blob/HEAD/packages/foo/CHANGELOG.md',
        url: 'https://github.com/nodeca/js-yaml/blob/HEAD/packages/foo/CHANGELOG.md#3100--2017-09-10',
      });

      expect(res?.body).toStartWith(
        '- Fix `condenseFlow` output (quote keys for sure, instead of spaces), [#371](https://github.com/nodeca/js-yaml/issues/371), [#370](https://github.com/nodeca/js-yaml/issues/370).\n',
      );
      expect(res?.body).toEndWith(
        '- Dump astrals as codepoints instead of surrogate pair, [#368](https://github.com/nodeca/js-yaml/issues/368).\n',
      );
      // the neighboring 3.11.0 and 3.9.1 sections must not leak in
      expect(res?.body).not.toContain('Fix dump in bin/octal/hex formats');
      expect(res?.body).not.toContain(
        'Ensure stack is present for custom errors',
      );
    });

    it('handles azure sourceDirectory', async () => {
      const sourceDirectory = '/packages/foo';

      vi.spyOn(azureHelper, 'getItem').mockResolvedValueOnce(
        azureItemsResponseWithSourceDirectory,
      );

      vi.spyOn(azureHelper, 'getTrees').mockResolvedValue(azureTreeResponse);

      vi.spyOn(azureHelper, 'getItem').mockResolvedValue({
        content: adapterutilsChangelogMd,
      });

      // t/_apis/git/repositories/some-repo/items?path=CHANGELOG.md&includeContent=true&api-version=7.0
      const res = await getReleaseNotesMd(
        {
          ...azureProject,
          repository: 'some-repo',
          sourceDirectory,
        },
        partial<ChangeLogRelease>({
          version: '4.33.0',
          gitRef: '4.33.0',
        }),
      );

      expect(res).toMatchObject({
        notesSourceUrl: `https://dev.azure.com/some-org/some-project/_git/some-repo?path=${sourceDirectory}/CHANGELOG.md`,
        url: `https://dev.azure.com/some-org/some-project/_git/some-repo?path=${sourceDirectory}/CHANGELOG.md&anchor=4.33.0-%5B05-15-2020%5D`,
      });
    });

    it('handles azure sourceDirectory without leading slash', async () => {
      const sourceDirectory = 'packages/foo';

      vi.spyOn(azureHelper, 'getItem').mockResolvedValueOnce(
        azureItemsResponseWithSourceDirectory,
      );

      vi.spyOn(azureHelper, 'getTrees').mockResolvedValue(azureTreeResponse);

      vi.spyOn(azureHelper, 'getItem').mockResolvedValue({
        content: adapterutilsChangelogMd,
      });

      // t/_apis/git/repositories/some-repo/items?path=CHANGELOG.md&includeContent=true&api-version=7.0
      const res = await getReleaseNotesMd(
        {
          ...azureProject,
          repository: 'some-repo',
          sourceDirectory,
        },
        partial<ChangeLogRelease>({
          version: '4.33.0',
          gitRef: '4.33.0',
        }),
      );

      expect(res).toMatchObject({
        notesSourceUrl: `https://dev.azure.com/some-org/some-project/_git/some-repo?path=/${sourceDirectory}/CHANGELOG.md`,
        url: `https://dev.azure.com/some-org/some-project/_git/some-repo?path=/${sourceDirectory}/CHANGELOG.md&anchor=4.33.0-%5B05-15-2020%5D`,
      });
    });

    it('parses js-yaml', async () => {
      httpMock
        .scope('https://api.github.com')
        .get('/repos/nodeca/js-yaml')
        .reply(200)
        .get('/repos/nodeca/js-yaml/git/trees/HEAD')
        .reply(200, githubTreeResponse)
        .get('/repos/nodeca/js-yaml/git/blobs/abcd')
        .reply(200, {
          content: toBase64(jsYamlChangelogMd),
        });
      const res = await getReleaseNotesMd(
        {
          ...githubProject,
          repository: 'nodeca/js-yaml',
        },
        partial<ChangeLogRelease>({
          version: '3.10.0',
          gitRef: '3.10.0',
        }),
      );

      expect(res).toMatchObject({
        notesSourceUrl:
          'https://github.com/nodeca/js-yaml/blob/HEAD/CHANGELOG.md',
        url: 'https://github.com/nodeca/js-yaml/blob/HEAD/CHANGELOG.md#3100--2017-09-10',
      });

      expect(res?.body).toStartWith(
        '- Fix `condenseFlow` output (quote keys for sure, instead of spaces), [#371](https://github.com/nodeca/js-yaml/issues/371), [#370](https://github.com/nodeca/js-yaml/issues/370).\n',
      );
      expect(res?.body).toEndWith(
        '- Dump astrals as codepoints instead of surrogate pair, [#368](https://github.com/nodeca/js-yaml/issues/368).\n',
      );
      // the neighboring 3.11.0 and 3.9.1 sections must not leak in
      expect(res?.body).not.toContain('Fix dump in bin/octal/hex formats');
      expect(res?.body).not.toContain(
        'Ensure stack is present for custom errors',
      );
    });

    it('ignores invalid', async () => {
      const res = await getReleaseNotesMd(
        partial<ChangeLogProject>({
          repository: 'nodeca/js-yaml',
        }),
        partial<ChangeLogRelease>({
          version: '3.10.0',
          gitRef: '3.10.0',
        }),
      );
      expect(res).toBeNull();
    });

    describe('ReleaseNotes Correctness', () => {
      let versionOneNotes: ChangeLogNotes;
      let versionTwoNotes: ChangeLogNotes;

      it('parses yargs 15.3.0', async () => {
        httpMock
          .scope('https://api.github.com')
          .get('/repos/yargs/yargs')
          .reply(200, { default_branch: 'main' })
          .get('/repos/yargs/yargs/git/trees/main')
          .reply(200, githubTreeResponse)
          .get('/repos/yargs/yargs/git/blobs/abcd')
          .reply(200, {
            content: toBase64(yargsChangelogMd),
          });
        const res = await getReleaseNotesMd(
          {
            ...githubProject,
            repository: 'yargs/yargs',
          },
          partial<ChangeLogRelease>({
            version: '15.3.0',
            gitRef: '15.3.0',
          }),
        );
        versionOneNotes = res!;

        expect(res).toMatchObject({
          notesSourceUrl:
            'https://github.com/yargs/yargs/blob/HEAD/CHANGELOG.md',
          url: 'https://github.com/yargs/yargs/blob/HEAD/CHANGELOG.md#1530-2020-03-08',
        });
        expect(res?.body).toStartWith('##### Features\n');
        expect(res?.body).toContain(
          '- add usage for single-digit boolean aliases',
        );
        expect(res?.body).toContain('##### Bug Fixes');
        expect(res?.body).toEndWith(
          '([a5edc32](https://www.github.com/yargs/yargs/commit/a5edc328ecb3f90d1ba09cfe70a0040f68adf50a))\n',
        );
        // the neighboring 15.3.1 and 15.2.0 sections must not leak in
        expect(res?.body).not.toContain('prototype pollution vulnerability');
        expect(res?.body).not.toContain('BREAKING CHANGES');
      });

      it('parses yargs 15.2.0', async () => {
        httpMock
          .scope('https://api.github.com')
          .get('/repos/yargs/yargs')
          .reply(200, { default_branch: 'main' })
          .get('/repos/yargs/yargs/git/trees/main')
          .reply(200, githubTreeResponse)
          .get('/repos/yargs/yargs/git/blobs/abcd')
          .reply(200, {
            content: toBase64(yargsChangelogMd),
          });
        const res = await getReleaseNotesMd(
          {
            ...githubProject,
            repository: 'yargs/yargs',
          },
          partial<ChangeLogRelease>({
            version: '15.2.0',
            gitRef: '15.2.0',
          }),
        );
        versionTwoNotes = res!;

        expect(res).toMatchObject({
          notesSourceUrl:
            'https://github.com/yargs/yargs/blob/HEAD/CHANGELOG.md',
          url: 'https://github.com/yargs/yargs/blob/HEAD/CHANGELOG.md#1520-2020-03-01',
        });
        expect(res?.body).toStartWith('##### ⚠ BREAKING CHANGES\n');
        expect(res?.body).toContain('##### Features');
        expect(res?.body).toContain('- deprecateOption');
        expect(res?.body).toContain('##### Bug Fixes');
        expect(res?.body).toEndWith(
          '([a0b61ac](https://www.github.com/yargs/yargs/commit/a0b61ac21e2b554aa73dbf1a66d4a7af94047c2f))\n',
        );
        // the neighboring 15.3.0 and 15.1.0 sections must not leak in
        expect(res?.body).not.toContain('address ambiguity between nargs of 1');
        expect(res?.body).not.toContain('add Finnish localization');
      });

      it('parses adapter-utils 4.33.0', async () => {
        httpMock
          .scope('https://gitlab.com/')
          .get(
            '/api/v4/projects/itentialopensource%2Fadapter-utils/repository/tree?per_page=100',
          )
          .reply(200, gitlabTreeResponse)
          .get(
            '/api/v4/projects/itentialopensource%2Fadapter-utils/repository/blobs/abcd/raw',
          )
          .reply(200, adapterutilsChangelogMd);
        const res = await getReleaseNotesMd(
          {
            ...gitlabProject,
            repository: 'itentialopensource/adapter-utils',
          },
          partial<ChangeLogRelease>({
            version: '4.33.0',
            gitRef: '4.33.0',
          }),
        );
        versionTwoNotes = res!;

        expect(res).toMatchObject({
          notesSourceUrl:
            'https://gitlab.com/itentialopensource/adapter-utils/blob/HEAD/CHANGELOG.md',
          url: 'https://gitlab.com/itentialopensource/adapter-utils/blob/HEAD/CHANGELOG.md#4330-05-15-2020',
        });

        expect(res?.body).toStartWith(
          '- add new auth, fix accept header and base path in mock\n',
        );
        expect(res?.body).toContain('Closes ADAPT-207');
        expect(res?.body).toContain(
          'See merge request itentialopensource/adapter-utils!177',
        );
        expect(res?.body).toEndWith('***\n');
        // the neighboring 4.32.3 section must not leak in
        expect(res?.body).not.toContain('ADAPT-198');
        expect(res?.body).not.toContain(
          'set username and password in token entitypath',
        );
      });

      it('parses when version contained in the body 0.14.0', async () => {
        httpMock
          .scope('https://api.github.com')
          .get('/repos/embroider-build/release-plan')
          .reply(200, { default_branch: 'main' })
          .get('/repos/embroider-build/release-plan/git/trees/main')
          .reply(200, githubTreeResponse)
          .get('/repos/embroider-build/release-plan/git/blobs/abcd')
          .reply(200, {
            content: toBase64(releasePlanChangelogMd),
          });
        const res = await getReleaseNotesMd(
          {
            ...githubProject,
            repository: 'embroider-build/release-plan',
            packageName: 'release-plan',
          },
          partial<ChangeLogRelease>({
            version: '0.14.0',
            gitRef: '0.14.0',
          }),
        );
        versionTwoNotes = res!;

        expect(res?.notesSourceUrl).toStrictEqual(
          'https://github.com/embroider-build/release-plan/blob/HEAD/CHANGELOG.md',
        );
        expect(res?.url).toStrictEqual(
          'https://github.com/embroider-build/release-plan/blob/HEAD/CHANGELOG.md#Release-2025-03-03',
        );
      });

      it('ignores trailing link reference definitions when searching body', async () => {
        httpMock
          .scope('https://api.github.com')
          .get('/repos/taiki-e/upload-rust-binary-action')
          .reply(200, { default_branch: 'main' })
          .get('/repos/taiki-e/upload-rust-binary-action/git/trees/main')
          .reply(200, githubTreeResponse)
          .get('/repos/taiki-e/upload-rust-binary-action/git/blobs/abcd')
          .reply(200, {
            content: toBase64(keepAChangelogMd),
          });
        const res = await getReleaseNotesMd(
          {
            ...githubProject,
            repository: 'taiki-e/upload-rust-binary-action',
            packageName: 'taiki-e/upload-rust-binary-action',
          },
          partial<ChangeLogRelease>({
            version: '1.30.2',
            gitRef: '1.30.2',
          }),
        );

        expect(res).toBeNull();
      });

      it('does not match a predecessor version named only in a stub release compare link', async () => {
        httpMock
          .scope('https://api.github.com')
          .get('/repos/laravel/horizon')
          .reply(200, { default_branch: 'main' })
          .get('/repos/laravel/horizon/git/trees/main')
          .reply(200, githubTreeResponse)
          .get('/repos/laravel/horizon/git/blobs/abcd')
          .reply(200, {
            content: toBase64(codeBlock`
              # Release Notes

              ## [v5.48.1](https://github.com/laravel/horizon/compare/v5.48.0...v5.48.1) - 2026-07-20

              **Full Changelog**: https://github.com/laravel/horizon/compare/v5.48.0...v5.48.1

              ## [v5.48.0](https://github.com/laravel/horizon/compare/v5.47.2...v5.48.0) - 2026-07-17

              - Add option to set a CSP nonce for use with style and script tags

              ## [v5.47.2](https://github.com/laravel/horizon/compare/v5.47.1...v5.47.2) - 2026-06-03

              - Fix metric clearing with PhpRedis scan prefix
            `),
          });
        const res = await getReleaseNotesMd(
          {
            ...githubProject,
            repository: 'laravel/horizon',
            packageName: 'laravel/horizon',
          },
          partial<ChangeLogRelease>({
            version: '5.48.0',
            gitRef: '5.48.0',
          }),
        );

        // Must resolve to the real v5.48.0 section, not the v5.48.1 stub whose
        // "Full Changelog" compare link embeds "v5.48.0".
        expect(res?.url).toBe(
          'https://github.com/laravel/horizon/blob/HEAD/CHANGELOG.md#v5480---2026-07-17',
        );
        expect(res?.body).toContain('CSP nonce');
      });

      it('handles gitlab sourceDirectory', async () => {
        const sourceDirectory = 'packages/foo';
        const response = clone(gitlabTreeResponse).map((file) => ({
          ...file,
          path: `${sourceDirectory}/${file.path}`,
        }));
        httpMock
          .scope('https://gitlab.com/')
          .get(
            `/api/v4/projects/itentialopensource%2Fadapter-utils/repository/tree?per_page=100&path=${sourceDirectory}`,
          )
          .reply(200, response)
          .get(
            '/api/v4/projects/itentialopensource%2Fadapter-utils/repository/blobs/abcd/raw',
          )
          .reply(200, adapterutilsChangelogMd);
        const res = await getReleaseNotesMd(
          {
            ...gitlabProject,
            repository: 'itentialopensource/adapter-utils',
            sourceDirectory,
          },
          partial<ChangeLogRelease>({
            version: '4.33.0',
            gitRef: '4.33.0',
          }),
        );
        versionTwoNotes = res!;

        expect(res).toMatchObject({
          notesSourceUrl:
            'https://gitlab.com/itentialopensource/adapter-utils/blob/HEAD/packages/foo/CHANGELOG.md',
          url: 'https://gitlab.com/itentialopensource/adapter-utils/blob/HEAD/packages/foo/CHANGELOG.md#4330-05-15-2020',
        });

        expect(res?.body).toStartWith(
          '- add new auth, fix accept header and base path in mock\n',
        );
        expect(res?.body).toContain('Closes ADAPT-207');
        expect(res?.body).toContain(
          'See merge request itentialopensource/adapter-utils!177',
        );
        expect(res?.body).toEndWith('***\n');
        // the neighboring 4.32.3 section must not leak in
        expect(res?.body).not.toContain('ADAPT-198');
        expect(res?.body).not.toContain(
          'set username and password in token entitypath',
        );
      });

      it('handles skipped packages', async () => {
        const res = await getReleaseNotesMd(
          {
            ...githubProject,
            repository: 'react/react-native',
          },
          partial<ChangeLogRelease>({
            version: '0.72.3',
            gitRef: '0.72.3',
          }),
        );
        expect(res).toBeNull();
      });

      it('isUrl', () => {
        expect(versionOneNotes).not.toMatchObject(versionTwoNotes);
      });

      it('15.3.0 is not equal to 15.2.0', () => {
        expect(versionOneNotes).not.toMatchObject(versionTwoNotes);
      });
    });

    it('returns empty body when changelog section has no content', async () => {
      httpMock
        .scope('https://api.github.com')
        .get('/repos/some/repository1')
        .reply(200)
        .get('/repos/some/repository1/git/trees/HEAD')
        .reply(200, githubTreeResponse)
        .get('/repos/some/repository1/git/blobs/abcd')
        .reply(200, {
          content: toBase64('## 1.0.0\n\n## 0.9.0\nSome old content\n'),
        });
      const res = await getReleaseNotesMd(
        {
          ...githubProject,
          repository: 'some/repository1',
        },
        partial<ChangeLogRelease>({
          version: '1.0.0',
          gitRef: '1.0.0',
        }),
      );
      expect(res).toMatchObject({ body: '' });
    });

    describe('shouldSkipChangelogMd', () => {
      it.each(['facebook/react-native', 'react/react-native'])(
        'should skip for flagged repository %s',
        (repo: string) => {
          expect(shouldSkipChangelogMd(repo)).toBeTrue();
        },
      );

      it('should continue for other repository', () => {
        expect(shouldSkipChangelogMd('some/repo')).toBeFalse();
      });
    });
  });

  describe('error handling', () => {
    const release = partial<ChangeLogRelease>({
      version: '1.6.9',
      gitRef: '1.6.9',
    });

    function mockAngularChangelog(): void {
      httpMock
        .scope('https://api.github.com')
        .get('/repos/angular/angular.js')
        .reply(200)
        .get('/repos/angular/angular.js/git/trees/HEAD')
        .reply(200, githubTreeResponse)
        .get('/repos/angular/angular.js/git/blobs/abcd')
        .reply(200, { content: toBase64(angularJsChangelogMd) });
    }

    describe('getReleaseList()', () => {
      it.each([
        ['not found', { statusCode: 404 }],
        ['other errors', new Error('boom')],
      ])('returns an empty list on %s', async (_, err) => {
        githubReleasesMock.mockRejectedValueOnce(err);

        const res = await getReleaseList(
          { ...githubProject, repository: 'some/repository' },
          partial(),
        );

        expect(res).toEqual([]);
      });
    });

    describe('getReleaseNotesMd()', () => {
      it.each([404, 500])(
        'returns null when fetching the changelog fails with %s',
        async (statusCode) => {
          httpMock
            .scope('https://api.github.com')
            .get('/repos/chalk')
            .reply(statusCode);

          const res = await getReleaseNotesMd(
            { ...githubProject, repository: 'chalk' },
            release,
          );

          expect(res).toBeNull();
        },
      );

      it('returns null when parsing the changelog fails', async () => {
        mockAngularChangelog();
        const project = { ...githubProject, repository: 'angular/angular.js' };
        const source = getChangeLogSourceFor(project.type)!;

        const anchorUrl = vi
          .spyOn(source, 'getReleaseNotesMdAnchorUrl')
          .mockImplementation(() => {
            throw new Error('boom');
          });

        const res = await getReleaseNotesMdRaw(project, release, source);

        anchorUrl.mockRestore();
        expect(res).toBeNull();
      });

      it('keeps the body when linkifying fails', async () => {
        mockAngularChangelog();
        vi.mocked(markdown.linkify).mockRejectedValueOnce(new Error('boom'));

        const res = await getReleaseNotesMd(
          { ...githubProject, repository: 'angular/angular.js' },
          release,
        );

        expect(res?.body).toStartWith('#### Bug Fixes\n');
      });
    });

    describe('getReleaseNotes()', () => {
      it('keeps the body when linkifying fails', async () => {
        githubReleasesMock.mockResolvedValueOnce([
          {
            version: '1.0.0',
            releaseTimestamp: '2020-01-01' as Timestamp,
            id: 1,
            url: 'https://github.com/some/other-repository/releases/1.0.0',
            name: 'some/dep',
            description: 'some body',
          },
        ]);
        vi.mocked(markdown.linkify).mockRejectedValueOnce(new Error('boom'));

        const res = await getReleaseNotes(
          {
            ...githubProject,
            repository: 'some/repository',
            packageName: 'some',
          },
          partial<ChangeLogRelease>({ version: '1.0.0', gitRef: '1.0.0' }),
          partial<BranchUpgradeConfig>(),
        );

        expect(res?.body).toBe('some body');
      });
    });
  });

  describe('massageBody()', () => {
    it('does not modify # inside codeblocks', () => {
      const str =
        '  # Version 3.2.0' +
        '\n' +
        '* [Chore]: always publish build scans on CI. Optionally publish them locally.' +
        '\n' +
        '\n' +
        'To publish build scans, add the following, as indicated:' +
        '```' +
        '\n' +
        '# ~/.gradle/gradle.properties' +
        '\n' +
        'dependency.analysis.scans.publish=true' +
        '```';
      expect(massageBody(str, 'https://github.com/foo/bar/')).toBe(
        str.replace('  # Version 3.2.0', '### Version 3.2.0'),
      );
    });
  });
});
