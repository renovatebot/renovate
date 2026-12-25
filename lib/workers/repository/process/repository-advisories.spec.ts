import type { Osv } from '@renovatebot/osv-offline';
import * as httpMock from '~test/http-mock.ts';
import { logger, partial } from '~test/util.ts';
import type { RenovateConfig } from '../../../config/types.ts';
import { NpmDatasource } from '../../../modules/datasource/npm/index.ts';
import type {
  PackageDependency,
  PackageFile,
} from '../../../modules/manager/types.ts';
import { get as getVersioning } from '../../../modules/versioning/index.ts';
import * as memCache from '../../../util/cache/memory/index.ts';
import * as packageCache from '../../../util/cache/package/index.ts';
import {
  getRepositoryAdvisoryUrl,
  getRepositoryVulnerabilities,
} from './repository-advisories.ts';

const getNpmReleases = vi.spyOn(NpmDatasource.prototype, 'getReleases');

const packageFileConfig = partial<RenovateConfig & PackageFile>({
  manager: 'npm',
  packageFile: 'package.json',
});
const osvPackage: Osv.Package = { ecosystem: 'npm', name: 'foo' };
const advisoriesPath =
  '/repos/some/repo/security-advisories?state=published&per_page=100';

function advisory(overrides: Record<string, unknown> = {}): object {
  return {
    ghsa_id: 'GHSA-aaaa-bbbb-cccc',
    cve_id: null,
    html_url:
      'https://github.com/some/repo/security/advisories/GHSA-aaaa-bbbb-cccc',
    summary: 'Some summary',
    description: 'Some description',
    severity: 'medium',
    state: 'published',
    published_at: '2026-12-16T18:38:14Z',
    updated_at: '2026-12-16T18:38:15Z',
    withdrawn_at: null,
    cvss_severities: null,
    vulnerabilities: [
      {
        package: { ecosystem: 'npm', name: 'foo' },
        vulnerable_version_range: '>= 1.0.0, < 1.2.3',
        patched_versions: '1.2.3',
      },
    ],
    ...overrides,
  };
}

function affectedPackage(
  range: string | null | undefined,
  patched: string | null | undefined,
  pkg = { ecosystem: 'npm', name: 'foo' },
): object {
  return {
    package: pkg,
    vulnerable_version_range: range,
    patched_versions: patched,
  };
}

function getVulnerabilities(
  dep: Partial<PackageDependency> = {
    sourceUrl: 'https://github.com/some/repo',
  },
  pkg = osvPackage,
  versioning = 'npm',
  known: Osv.Vulnerability[] = [],
): Promise<Osv.Vulnerability[]> {
  return getRepositoryVulnerabilities(
    packageFileConfig,
    { datasource: 'npm', packageName: 'foo', ...dep },
    pkg,
    getVersioning(versioning),
    known,
  );
}

describe('workers/repository/process/repository-advisories', () => {
  beforeEach(() => {
    memCache.init();
  });

  afterEach(() => {
    memCache.reset();
  });

  it('converts an advisory to an OSV vulnerability', async () => {
    httpMock
      .scope('https://api.github.com')
      .get(advisoriesPath)
      .reply(200, [
        advisory({
          cve_id: 'CVE-2026-1',
          cvss_severities: {
            cvss_v3: { vector_string: 'CVSS:3.1/some', score: 4.7 },
            cvss_v4: { vector_string: 'CVSS:4.0/some', score: 5.1 },
          },
        }),
      ]);

    const res = await getVulnerabilities();

    const url =
      'https://github.com/some/repo/security/advisories/GHSA-aaaa-bbbb-cccc';
    expect(res).toEqual([
      {
        id: 'GHSA-aaaa-bbbb-cccc',
        modified: '2026-12-16T18:38:15Z',
        aliases: ['CVE-2026-1'],
        summary: 'Some summary',
        details: 'Some description',
        severity: [
          { type: 'CVSS_V4', score: 'CVSS:4.0/some' },
          { type: 'CVSS_V3', score: 'CVSS:3.1/some' },
        ],
        affected: [
          {
            package: osvPackage,
            ranges: [
              {
                type: 'ECOSYSTEM',
                events: [{ introduced: '1.0.0' }, { fixed: '1.2.3' }],
              },
            ],
          },
        ],
        references: [{ type: 'ADVISORY', url }],
        database_specific: {
          severity: 'medium',
          repository_advisory_url: url,
        },
      },
    ]);
    expect(getRepositoryAdvisoryUrl(res[0])).toBe(url);
  });

  it('omits absent optional fields', async () => {
    httpMock
      .scope('https://api.github.com')
      .get(advisoriesPath)
      .reply(200, [
        advisory({
          description: null,
          severity: null,
          vulnerabilities: null,
        }),
      ]);

    const [res] = await getVulnerabilities();

    expect(res).not.toHaveProperty('details');
    expect(res.database_specific).not.toHaveProperty('severity');
    expect(res).toMatchObject({ aliases: [], severity: [], affected: [] });
  });

  it.each`
    range                      | patched                           | events
    ${'< 2.19.0'}              | ${'2.19.0'}                       | ${[{ introduced: '0' }, { fixed: '2.19.0' }]}
    ${'<v2'}                   | ${'2.0.0'}                        | ${[{ introduced: '0' }, { fixed: '2.0.0' }]}
    ${'>=1.0.0 <2.1'}          | ${null}                           | ${[{ introduced: '1.0.0' }, { fixed: '2.1.0' }]}
    ${'>= 3.0.0, <= 4.16.2'}   | ${'4.16.3'}                       | ${[{ introduced: '3.0.0' }, { last_affected: '4.16.2' }, { fixed: '4.16.3' }]}
    ${'>= 7.26.0, <= 10.77.0'} | ${'>= 10.77.1, < 11.0.0-alpha.0'} | ${[{ introduced: '7.26.0' }, { last_affected: '10.77.0' }, { fixed: '10.77.1' }]}
    ${'>= 16.0.0, <= 16.5.1'}  | ${'16.5.2, 15.5.31'}              | ${[{ introduced: '16.0.0' }, { last_affected: '16.5.1' }, { fixed: '16.5.2' }]}
    ${'<= 1.0.0'}              | ${'none'}                         | ${[{ introduced: '0' }, { last_affected: '1.0.0' }]}
    ${'> 1.0.0'}               | ${'1.1.0'}                        | ${[{ introduced: '1.0.0' }, { fixed: '1.1.0' }]}
    ${'>= 1.0.0'}              | ${''}                             | ${[{ introduced: '1.0.0' }]}
    ${''}                      | ${'1.1.0'}                        | ${[{ introduced: '0' }, { fixed: '1.1.0' }]}
    ${'>= 9.5.0'}              | ${'15.5.13, 16.1.7'}              | ${[{ introduced: '9.5.0' }, { fixed: '15.5.13' }, { introduced: '16.0.0' }, { fixed: '16.1.7' }]}
    ${'>= 9.5.0'}              | ${'15.4.2, 15.5.1, 15.5.2'}       | ${[{ introduced: '9.5.0' }, { fixed: '15.4.2' }, { introduced: '15.5.0' }, { fixed: '15.5.2' }]}
    ${'2.0.0-beta.1+'}         | ${'2.0.0-rc.2+'}                  | ${[{ introduced: '2.0.0-beta.1' }, { fixed: '2.0.0-rc.2' }]}
  `(
    'converts range "$range" patched in "$patched"',
    async ({ range, patched, events }) => {
      httpMock
        .scope('https://api.github.com')
        .get(advisoriesPath)
        .reply(200, [
          advisory({ vulnerabilities: [affectedPackage(range, patched)] }),
        ]);

      const [res] = await getVulnerabilities();

      expect(res.affected).toEqual([
        { package: osvPackage, ranges: [{ type: 'ECOSYSTEM', events }] },
      ]);
    },
  );

  it('converts exact versions', async () => {
    httpMock
      .scope('https://api.github.com')
      .get(advisoriesPath)
      .reply(200, [
        advisory({
          vulnerabilities: [affectedPackage('= 1.0.0, 1.0.1', '1.0.2')],
        }),
      ]);

    const [res] = await getVulnerabilities();

    expect(res.affected).toEqual([
      {
        package: osvPackage,
        versions: ['1.0.0', '1.0.1'],
        ranges: [{ type: 'ECOSYSTEM', events: [{ fixed: '1.0.2' }] }],
      },
    ]);
  });

  it.each`
    range                               | patched
    ${'>=3.9.0, <=3.9.9; 3.9.9 tested'} | ${'3.9.10'}
    ${'none'}                           | ${'1.0.0'}
    ${'< 1.x'}                          | ${'1.0.0'}
    ${'< 1.0.0 || >= 2.0.0, < 2.1.0'}   | ${'2.1.0'}
    ${'>= 1.0.0, < 1.1.0, >= 2.0.0'}    | ${'2.1.0'}
    ${'< 1.1.0, < 2.0.0'}               | ${'2.0.0'}
    ${'< 1.1.0, 2.0.0'}                 | ${'2.0.1'}
    ${undefined}                        | ${undefined}
  `(
    'skips unsupported range "$range" patched in "$patched"',
    async ({ range, patched }) => {
      httpMock
        .scope('https://api.github.com')
        .get(advisoriesPath)
        .reply(200, [
          advisory({ vulnerabilities: [affectedPackage(range, patched)] }),
        ]);

      const [res] = await getVulnerabilities();

      expect(res.affected).toBeEmptyArray();
      expect(logger.logger.debug).toHaveBeenCalledWith(
        { packageName: 'foo', range, patchedVersions: patched },
        'Skipping unsupported version range of repository advisory GHSA-aaaa-bbbb-cccc',
      );
    },
  );

  it('ignores other packages and ecosystems', async () => {
    httpMock
      .scope('https://api.github.com')
      .get(advisoriesPath)
      .reply(200, [
        advisory({
          vulnerabilities: [
            affectedPackage('< 2.0.0', '2.0.0', {
              ecosystem: 'npm',
              name: 'bar',
            }),
            affectedPackage('< 2.0.0', '2.0.0', {
              ecosystem: 'pip',
              name: 'foo',
            }),
            affectedPackage('< 2.0.0', '2.0.0', {
              ecosystem: 'other',
              name: 'foo',
            }),
          ],
        }),
      ]);

    const [res] = await getVulnerabilities();

    expect(res.affected).toBeEmptyArray();
  });

  it('normalizes Python package names', async () => {
    httpMock
      .scope('https://api.github.com')
      .get(advisoriesPath)
      .reply(200, [
        advisory({
          vulnerabilities: [
            affectedPackage('< 2.0', '2.0', {
              ecosystem: 'pip',
              name: 'Foo_Bar',
            }),
          ],
        }),
      ]);

    const [res] = await getVulnerabilities(
      { sourceUrl: 'https://github.com/some/repo' },
      { ecosystem: 'PyPI', name: 'foo-bar' },
      'pep440',
    );

    expect(res.affected).toMatchObject([
      { ranges: [{ events: [{ introduced: '0' }, { fixed: '2.0' }] }] },
    ]);
  });

  it('skips known, withdrawn, unpublished and malformed advisories', async () => {
    httpMock
      .scope('https://api.github.com')
      .get(advisoriesPath)
      .reply(200, [
        advisory({ ghsa_id: 'GHSA-1' }),
        advisory({ ghsa_id: 'GHSA-2' }),
        advisory({ ghsa_id: 'GHSA-3', cve_id: 'CVE-3' }),
        advisory({ ghsa_id: 'GHSA-4', withdrawn_at: '2026-12-17T00:00:00Z' }),
        advisory({ ghsa_id: 'GHSA-5', state: 'draft' }),
        { ghsa_id: 'GHSA-6' },
        advisory({ ghsa_id: 'GHSA-7' }),
      ]);

    const res = await getVulnerabilities(undefined, undefined, undefined, [
      { id: 'GHSA-1', modified: '' },
      { id: 'GO-1', modified: '', aliases: ['GHSA-2', 'CVE-3'] },
    ]);

    expect(res.map(({ id }) => id)).toEqual(['GHSA-7']);
    expect(logger.logger.debug).toHaveBeenCalledWith(
      { err: expect.anything() },
      'Repository advisories: failed to parse some advisories',
    );
  });

  it('follows pagination', async () => {
    httpMock
      .scope('https://api.github.com')
      .get(advisoriesPath)
      .reply(200, [advisory({ ghsa_id: 'GHSA-1' })], {
        link: `<https://api.github.com${advisoriesPath}&after=abc>; rel="next"`,
      })
      .get(`${advisoriesPath}&after=abc`)
      .reply(200, [advisory({ ghsa_id: 'GHSA-2' })]);

    const res = await getVulnerabilities();

    expect(res.map(({ id }) => id)).toEqual(['GHSA-1', 'GHSA-2']);
  });

  it('looks up the source repository in the registry', async () => {
    getNpmReleases.mockResolvedValueOnce({
      releases: [{ version: '1.0.0' }],
      sourceUrl: 'git+https://github.com/some/repo.git',
    });
    httpMock
      .scope('https://api.github.com')
      .get(advisoriesPath)
      .reply(200, [advisory()]);

    const res = await getVulnerabilities({});

    expect(res).toHaveLength(1);
  });

  it.each`
    sourceUrl
    ${undefined}
    ${'https://gitlab.com/some/repo'}
    ${'https://github.example.com/some/repo'}
  `('returns nothing for source URL $sourceUrl', async ({ sourceUrl }) => {
    getNpmReleases.mockResolvedValueOnce({
      releases: [{ version: '1.0.0' }],
      sourceUrl,
    });

    await expect(getVulnerabilities({})).resolves.toBeEmptyArray();
  });

  it('returns nothing if the package is not found', async () => {
    getNpmReleases.mockResolvedValueOnce(null);

    await expect(getVulnerabilities({})).resolves.toBeEmptyArray();
  });

  it('returns nothing if the repository is not found', async () => {
    httpMock.scope('https://api.github.com').get(advisoriesPath).reply(404);

    await expect(getVulnerabilities()).resolves.toBeEmptyArray();
    expect(logger.logger.warn).not.toHaveBeenCalled();
  });

  it('warns about other errors', async () => {
    httpMock.scope('https://api.github.com').get(advisoriesPath).reply(403);

    await expect(getVulnerabilities()).resolves.toBeEmptyArray();
    expect(logger.logger.warn).toHaveBeenCalledWith(
      { err: expect.any(Error), packageName: 'foo' },
      'Error fetching repository advisories for package',
    );
  });

  it('stops requesting advisories once rate limited', async () => {
    httpMock
      .scope('https://api.github.com')
      .get(advisoriesPath)
      .once()
      .reply(403, { message: 'API rate limit exceeded for user ID 1.' });

    await expect(getVulnerabilities()).resolves.toBeEmptyArray();
    await expect(
      getVulnerabilities({ sourceUrl: 'https://github.com/other/repo' }),
    ).resolves.toBeEmptyArray();

    expect(logger.logger.once.warn).toHaveBeenCalledWith(
      'GitHub rate limit exceeded, skipping the remaining repository advisories',
    );
    expect(logger.logger.warn).not.toHaveBeenCalled();
  });

  it('caches advisories per repository', async () => {
    const cache = new Map<string, unknown>();
    vi.spyOn(packageCache, 'get').mockImplementation((_ns, key) =>
      Promise.resolve(cache.get(key) as never),
    );
    vi.spyOn(packageCache, 'setWithRawTtl').mockImplementation(
      (_ns, key, value) => {
        cache.set(key, value);
        return Promise.resolve();
      },
    );
    httpMock
      .scope('https://api.github.com')
      .get(advisoriesPath)
      .once()
      .reply(200, [advisory()]);

    await getVulnerabilities();
    const res = await getVulnerabilities({
      sourceUrl: 'https://github.com/Some/Repo',
    });

    expect(res).toHaveLength(1);
  });
});
