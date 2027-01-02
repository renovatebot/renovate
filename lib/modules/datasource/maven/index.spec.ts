import { Readable } from 'node:stream';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { sdkStreamMixin } from '@smithy/util-stream';
import { mockClient } from 'aws-sdk-client-mock';
import { codeBlock } from 'common-tags';
import { GoogleAuth as _googleAuth } from 'google-auth-library';
import { DateTime } from 'luxon';
import { Fixtures } from '~test/fixtures.ts';
import * as httpMock from '~test/http-mock.ts';
import { GlobalConfig } from '../../../config/global.ts';
import { EXTERNAL_HOST_ERROR } from '../../../constants/error-messages.ts';
import * as packageCache from '../../../util/cache/package/index.ts';
import * as hostRules from '../../../util/host-rules.ts';
import { id as versioning } from '../../versioning/maven/index.ts';
import type { Release, ReleaseResult } from '../index.ts';
import { getPkgReleases } from '../index.ts';
import { postprocessRelease } from '../postprocess-release.ts';
import * as datasourceUtil from '../util.ts';
import { MAVEN_CENTRAL_MIRROR, MAVEN_REPO } from './common.ts';
import { MavenDatasource } from './index.ts';

const googleAuth = vi.mocked(_googleAuth);
vi.mock('google-auth-library');

const datasource = MavenDatasource.id;

const baseUrl = 'https://repo.maven.apache.org/maven2';
const baseUrlCustom = 'https://custom.registry.renovatebot.com';

const arRegistry = 'maven.pkg.dev/some-project/some-repository';
const baseUrlAR = `artifactregistry://${arRegistry}`;
const baseUrlARHttps = `https://${arRegistry}`;

interface SnapshotOpts {
  version: string;
  meta?: string;
}

interface MockOpts {
  dep?: string;
  base?: string;
  meta?: string | null;
  pom?: string | null;
  latest?: string;
  snapshots?: SnapshotOpts[] | null;
}

function mockGenericPackage(opts: MockOpts = {}) {
  const {
    dep = 'org.example:package',
    base = baseUrl,
    latest = '2.0.0',
    snapshots,
  } = opts;
  const meta =
    opts.meta === undefined ? Fixtures.get('metadata.xml') : opts.meta;
  const pom = opts.pom === undefined ? Fixtures.get('pom.xml') : opts.pom;

  const scope = httpMock.scope(base);

  const [group, artifact] = dep.split(':');
  const packagePath = `${group.replace(/\./g, '/')}/${artifact}`;

  if (meta) {
    scope.get(`/${packagePath}/maven-metadata.xml`).reply(200, meta);
  }

  if (pom) {
    if (latest.endsWith('-SNAPSHOT')) {
      const [major, minor, patch] = latest
        .replace('-SNAPSHOT', '')
        .split('.')
        .map((x) => parseInt(x, 10))
        .map((x) => (x < 10 ? `0${x}` : `${x}`));
      scope
        .get(
          `/${packagePath}/${latest}/${artifact}-${latest.replace(
            '-SNAPSHOT',
            '',
          )}-20200101.${major}${minor}${patch}-${parseInt(patch, 10)}.pom`,
        )
        .reply(200, pom);
    } else {
      scope
        .get(`/${packagePath}/${latest}/${artifact}-${latest}.pom`)
        .reply(200, pom);
    }
  }

  if (snapshots) {
    snapshots.forEach((snapshot) => {
      if (snapshot.meta) {
        scope
          .get(`/${packagePath}/${snapshot.version}/maven-metadata.xml`)
          .reply(200, snapshot.meta);
      } else {
        scope
          .get(`/${packagePath}/${snapshot.version}/maven-metadata.xml`)
          .reply(404, '');
      }
    });
  }
}

function get(
  packageName = 'org.example:package',
  ...registryUrls: string[]
): Promise<ReleaseResult | null> {
  const conf = { versioning, datasource, packageName };
  return getPkgReleases(registryUrls ? { ...conf, registryUrls } : conf);
}

describe('modules/datasource/maven/index', () => {
  beforeEach(() => {
    hostRules.add({
      hostType: datasource,
      matchHost: 'custom.registry.renovatebot.com',
      token: '123test',
    });
  });

  it('returns null when metadata is not found', async () => {
    httpMock
      .scope(baseUrl)
      .get('/org/example/package/maven-metadata.xml')
      .reply(404);

    const res = await get();

    expect(res).toBeNull();
  });

  describe('skips Maven Central for suspected Gradle plugins', () => {
    describe('when in groupId', () => {
      it('when using primary registry URL', async () => {
        const res = await get(
          'io.github.ramanji025.gradle.plugin:typescript-gradle-plugin',
          MAVEN_REPO,
        );

        expect(res).toBeNull();
      });

      it('when using mirror URL', async () => {
        const res = await get(
          'io.github.ramanji025.gradle.plugin:typescript-gradle-plugin',
          MAVEN_CENTRAL_MIRROR,
        );

        expect(res).toBeNull();
      });
    });

    describe('when in artifactId', () => {
      it('when using primary registry URL', async () => {
        const res = await get(
          'org.example:org.example.gradle.plugin',
          MAVEN_REPO,
        );

        expect(res).toBeNull();
      });

      it('when using mirror URL', async () => {
        const res = await get(
          'org.example:org.example.gradle.plugin',
          MAVEN_CENTRAL_MIRROR,
        );

        expect(res).toBeNull();
      });
    });
  });

  it('fetches Gradle plugins from non-Maven-Central registries', async () => {
    mockGenericPackage({
      dep: 'org.example:org.example.gradle.plugin',
      base: baseUrlCustom,
    });

    const res = await get(
      'org.example:org.example.gradle.plugin',
      baseUrlCustom,
    );

    expect(res).not.toBeNull();
  });

  it('returns releases', async () => {
    mockGenericPackage();

    const res = await get();

    expect(res).toMatchObject({
      releases: [
        { version: '0.0.1' },
        { version: '1.0.0' },
        { version: '1.0.1' },
        { version: '1.0.2' },
        { version: '1.0.3-SNAPSHOT' },
        { version: '1.0.4-SNAPSHOT' },
        { version: '1.0.5-SNAPSHOT' },
        { version: '2.0.0' },
      ],
    });
  });

  it('returns releases when only snapshot', async () => {
    const meta = Fixtures.get('metadata-snapshot-version.xml');
    mockGenericPackage({
      meta: Fixtures.get('metadata-snapshot-only.xml'),
      latest: '1.0.3-SNAPSHOT',
      snapshots: [
        {
          version: '1.0.3-SNAPSHOT',
          meta,
        },
      ],
    });

    const res = await get();

    expect(res).toEqual({
      display: 'org.example:package',
      group: 'org.example',
      homepage: 'https://package.example.org/about',
      name: 'package',
      packageScope: 'org.example',
      registryUrl: 'https://repo.maven.apache.org/maven2',
      releases: [{ version: '1.0.3-SNAPSHOT' }],
      respectLatest: false,
      tags: {
        latest: '1.0.3-SNAPSHOT',
        release: '1.0.3-SNAPSHOT',
      },
    });
  });

  it('skips dependency info when no suitable version is found', async () => {
    mockGenericPackage({
      meta: codeBlock`
        <metadata>
          <groupId>org.example</groupId>
          <artifactId>package</artifactId>
          <versioning>
            <versions>
              <version></version>
            </versions>
          </versioning>
        </metadata>
      `,
      pom: null,
    });

    const res = await get();

    expect(res).toMatchObject({ releases: [] });
  });

  it('keeps respectLatest when metadata has no latest tag', async () => {
    mockGenericPackage({
      meta: codeBlock`
        <?xml version="1.0" encoding="UTF-8"?>
        <metadata>
          <groupId>org.example</groupId>
          <artifactId>package</artifactId>
          <versioning>
            <release>2.0.0</release>
            <versions>
              <version>1.0.0</version>
              <version>2.0.0</version>
            </versions>
            <lastUpdated>20210101000000</lastUpdated>
          </versioning>
        </metadata>
      `,
    });

    const res = await get();

    expect(res?.tags).toEqual({ release: '2.0.0' });
    expect(res?.respectLatest).toBeUndefined();
  });

  it('handles invalid snapshot', async () => {
    const meta = Fixtures.get('metadata-snapshot-version-invalid.xml');
    httpMock
      .scope(MAVEN_REPO)
      .get('/org/example/package/1.0.3-SNAPSHOT/package-1.0.3-SNAPSHOT.pom')
      .reply(200, meta);

    mockGenericPackage({
      meta: Fixtures.get('metadata-snapshot-only.xml'),
      pom: null,
      latest: '1.0.3-SNAPSHOT',
      snapshots: [
        {
          version: '1.0.3-SNAPSHOT',
          meta,
        },
      ],
    });

    const res = await get();

    expect(res).toEqual({
      display: 'org.example:package',
      group: 'org.example',
      name: 'package',
      packageScope: 'org.example',
      registryUrl: 'https://repo.maven.apache.org/maven2',
      releases: [{ version: '1.0.3-SNAPSHOT' }],
      respectLatest: false,
      tags: {
        latest: '1.0.3-SNAPSHOT',
        release: '1.0.3-SNAPSHOT',
      },
    });
  });

  it('returns releases from custom repository', async () => {
    mockGenericPackage({ base: baseUrlCustom });

    const res = await get('org.example:package', baseUrlCustom);

    expect(res).toMatchObject({
      registryUrl: 'https://custom.registry.renovatebot.com',
      releases: [
        { version: '0.0.1' },
        { version: '1.0.0' },
        { version: '1.0.1' },
        { version: '1.0.2' },
        { version: '1.0.3-SNAPSHOT' },
        { version: '1.0.4-SNAPSHOT' },
        { version: '1.0.5-SNAPSHOT' },
        { version: '2.0.0' },
      ],
    });
  });

  it('falls back to next registry url', async () => {
    mockGenericPackage();
    httpMock
      .scope('https://failed_repo')
      .get('/org/example/package/maven-metadata.xml')
      .reply(404);
    httpMock
      .scope('https://unauthorized_repo')
      .get('/org/example/package/maven-metadata.xml')
      .reply(403);
    httpMock
      .scope('https://empty_repo')
      .get('/org/example/package/maven-metadata.xml')
      .reply(200, 'non-sense');
    httpMock
      .scope('https://unknown_error')
      .get('/org/example/package/maven-metadata.xml')
      .replyWithError('unknown');

    const res = await get(
      'org.example:package',
      'https://failed_repo/',
      'https://unauthorized_repo/',
      'https://empty_repo',
      'https://unknown_error',
      baseUrl,
    );

    expect(res).toMatchObject({
      registryUrl: 'https://repo.maven.apache.org/maven2',
      releases: [
        { version: '0.0.1' },
        { version: '1.0.0' },
        { version: '1.0.1' },
        { version: '1.0.2' },
        { version: '1.0.3-SNAPSHOT' },
        { version: '1.0.4-SNAPSHOT' },
        { version: '1.0.5-SNAPSHOT' },
        { version: '2.0.0' },
      ],
    });
  });

  it('merges releases from multiple registries', async () => {
    mockGenericPackage();
    mockGenericPackage({
      base: baseUrlCustom,
      meta: Fixtures.get('metadata-extra.xml'),
      latest: '3.0.0',
    });

    const res = await get('org.example:package', baseUrl, baseUrlCustom);

    expect(res).toMatchObject({
      releases: expect.arrayContaining([
        expect.objectContaining({ version: '2.0.0', registryUrl: baseUrl }),
        expect.objectContaining({
          version: '3.0.0',
          registryUrl: baseUrlCustom,
        }),
      ]),
    });
  });

  it('throws EXTERNAL_HOST_ERROR for 50x', async () => {
    httpMock
      .scope(baseUrl)
      .get('/org/example/package/maven-metadata.xml')
      .reply(503);

    await expect(get()).rejects.toThrow(EXTERNAL_HOST_ERROR);
  });

  it('ignores unsupported protocols', async () => {
    const base = baseUrl.replace('https', 'http');
    mockGenericPackage({ base });

    const res = await get(
      'org.example:package',
      'ftp://protocol_error_repo',
      base,
    );

    expect(res?.releases).toEqual([
      {
        version: '0.0.1',
      },
      {
        version: '1.0.0',
      },
      {
        version: '1.0.1',
      },
      {
        version: '1.0.2',
      },
      {
        version: '1.0.3-SNAPSHOT',
      },
      {
        version: '1.0.4-SNAPSHOT',
      },
      {
        version: '1.0.5-SNAPSHOT',
      },
      {
        version: '2.0.0',
      },
    ]);
  });

  it('skips registry with invalid metadata structure', async () => {
    mockGenericPackage();
    httpMock
      .scope('https://invalid_metadata_repo')
      .get('/org/example/package/maven-metadata.xml')
      .reply(200, Fixtures.get('metadata-invalid.xml'));

    const res = await get(
      'org.example:package',
      'https://invalid_metadata_repo',
      baseUrl,
    );

    expect(res).toMatchObject({
      registryUrl: 'https://repo.maven.apache.org/maven2',
      releases: [
        { version: '0.0.1' },
        { version: '1.0.0' },
        { version: '1.0.1' },
        { version: '1.0.2' },
        { version: '1.0.3-SNAPSHOT' },
        { version: '1.0.4-SNAPSHOT' },
        { version: '1.0.5-SNAPSHOT' },
        { version: '2.0.0' },
      ],
    });
  });

  it('skips registry with invalid XML', async () => {
    mockGenericPackage();
    httpMock
      .scope('https://invalid_metadata_repo')
      .get('/org/example/package/maven-metadata.xml')
      .reply(200, '###');

    const res = await get(
      'org.example:package',
      'https://invalid_metadata_repo',
      baseUrl,
    );

    expect(res).toMatchObject({
      registryUrl: 'https://repo.maven.apache.org/maven2',
      releases: [
        { version: '0.0.1' },
        { version: '1.0.0' },
        { version: '1.0.1' },
        { version: '1.0.2' },
        { version: '1.0.3-SNAPSHOT' },
        { version: '1.0.4-SNAPSHOT' },
        { version: '1.0.5-SNAPSHOT' },
        { version: '2.0.0' },
      ],
    });
  });

  it('handles optional slash at the end of registry url', async () => {
    mockGenericPackage();
    const resA = await get('org.example:package', baseUrl.replace(/\/+$/, ''));
    mockGenericPackage();
    const resB = await get('org.example:package', baseUrl.replace(/\/*$/, '/'));
    expect(resA).not.toBeNull();
    expect(resB).not.toBeNull();
    expect(resA?.releases).toEqual(resB?.releases);
  });

  it('returns null for invalid registryUrls', async () => {
    const res = await get(
      'org.example:package',

      '${project.baseUri}../../repository/',
    );
    expect(res).toBeNull();
  });

  it('supports scm.url values prefixed with "scm:"', async () => {
    const pom = Fixtures.get('pom.scm-prefix.xml');
    mockGenericPackage({ pom });

    const res = await get();

    expect(res?.sourceUrl).toBe('https://github.com/example/test');
  });

  describe('supports relocation', () => {
    it('with only groupId present', async () => {
      const pom = codeBlock`
        <project>
          <distributionManagement>
            <relocation>
              <groupId>io.example</groupId>
            </relocation>
          </distributionManagement>
        </project>
      `;
      mockGenericPackage({ pom });

      const res = await get();

      expect(res).toMatchObject({
        replacementName: 'io.example:package',
        replacementVersion: '2.0.0',
      });
    });

    it('with only artifactId present', async () => {
      const pom = codeBlock`
        <project>
          <distributionManagement>
            <relocation>
              <artifactId>foo</artifactId>
            </relocation>
          </distributionManagement>
        </project>
      `;
      mockGenericPackage({ pom });

      const res = await get();

      expect(res).toMatchObject({
        replacementName: 'org.example:foo',
        replacementVersion: '2.0.0',
      });
    });

    it('with all elments present', async () => {
      const pom = codeBlock`
        <project>
          <distributionManagement>
            <relocation>
              <groupId>io.example</groupId>
              <artifactId>foo</artifactId>
              <version>1.2.3</version>
              <message>test relocation</message>
            </relocation>
          </distributionManagement>
        </project>
      `;
      mockGenericPackage({ pom });

      const res = await get();

      expect(res).toMatchObject({
        replacementName: 'io.example:foo',
        replacementVersion: '1.2.3',
        deprecationMessage: 'test relocation',
      });
    });
  });

  it('removes authentication header after redirect', async () => {
    const frontendHost = 'frontend_for_private_s3_repository';
    const frontendUrl = `https://${frontendHost}/maven2`;
    const backendUrl = 'https://private_s3_repository/maven2';
    const metadataPath = '/org/example/package/maven-metadata.xml';
    const pomfilePath = '/org/example/package/2.0.0/package-2.0.0.pom';
    const queryStr = '?X-Amz-Algorithm=AWS4-HMAC-SHA256';

    hostRules.add({
      hostType: datasource,
      matchHost: frontendHost,
      username: 'username',
      password: 'password',
      timeout: 20000,
    });

    httpMock
      .scope(frontendUrl)
      .get(metadataPath)
      .basicAuth({ user: 'username', pass: 'password' })
      .reply(302, '', {
        Location: `${backendUrl}${metadataPath}${queryStr}`,
      })
      .get(pomfilePath)
      .basicAuth({ user: 'username', pass: 'password' })
      .reply(302, '', {
        Location: `${backendUrl}${pomfilePath}${queryStr}`,
      });
    httpMock
      .scope(backendUrl, { badheaders: ['authorization'] })
      .get(`${metadataPath}${queryStr}`)
      .reply(200, Fixtures.get('metadata.xml'))
      .get(`${pomfilePath}${queryStr}`)
      .reply(200, Fixtures.get('pom.xml'));

    const res = await get('org.example:package', frontendUrl);

    expect(res).toMatchObject({
      releases: [
        { version: '0.0.1' },
        { version: '1.0.0' },
        { version: '1.0.1' },
        { version: '1.0.2' },
        { version: '1.0.3-SNAPSHOT' },
        { version: '1.0.4-SNAPSHOT' },
        { version: '1.0.5-SNAPSHOT' },
        { version: '2.0.0' },
      ],
    });
  });

  it('supports artifactregistry urls with auth', async () => {
    const pomfilePath = '/org/example/package/2.0.0/package-2.0.0.pom';
    hostRules.clear();

    httpMock
      .scope(baseUrlARHttps)
      .get('/org/example/package/maven-metadata.xml')
      .matchHeader(
        'authorization',
        'Basic b2F1dGgyYWNjZXNzdG9rZW46c29tZS10b2tlbg==',
      )
      .reply(200, Fixtures.get('metadata.xml'));

    httpMock
      .scope(baseUrlARHttps)
      .get(pomfilePath)
      .matchHeader(
        'authorization',
        'Basic b2F1dGgyYWNjZXNzdG9rZW46c29tZS10b2tlbg==',
      )
      .reply(200, Fixtures.get('pom.xml'));

    googleAuth.mockImplementation(
      // TODO: fix typing
      vi.fn<any>(
        class {
          getAccessToken = vi.fn().mockResolvedValue('some-token');
        },
      ),
    );

    const res = await get('org.example:package', baseUrlAR);

    expect(res).toEqual({
      display: 'org.example:package',
      group: 'org.example',
      homepage: 'https://package.example.org/about',
      name: 'package',
      packageScope: 'org.example',
      registryUrl:
        'artifactregistry://maven.pkg.dev/some-project/some-repository',
      releases: [
        { version: '0.0.1' },
        { version: '1.0.0' },
        { version: '1.0.1' },
        { version: '1.0.2' },
        { version: '1.0.3-SNAPSHOT' },
        { version: '1.0.4-SNAPSHOT' },
        { version: '1.0.5-SNAPSHOT' },
        { version: '2.0.0' },
      ],
      respectLatest: false,
      tags: {
        latest: '2.0.0',
        release: '2.0.0',
      },
      isPrivate: true,
    });
    expect(googleAuth).toHaveBeenCalledTimes(2);
  });

  it('supports artifactregistry urls without auth', async () => {
    const pomfilePath = '/org/example/package/2.0.0/package-2.0.0.pom';
    hostRules.clear();

    httpMock
      .scope(baseUrlARHttps)
      .get('/org/example/package/maven-metadata.xml')
      .reply(200, Fixtures.get('metadata.xml'));

    httpMock
      .scope(baseUrlARHttps)
      .get(pomfilePath)
      .reply(200, Fixtures.get('pom.xml'));

    googleAuth.mockImplementation(
      // TODO: fix typing
      vi.fn<any>(
        class GoogleAuth {
          getAccessToken = vi.fn();
        },
      ),
    );

    const res = await get('org.example:package', baseUrlAR);

    expect(res).toEqual({
      display: 'org.example:package',
      group: 'org.example',
      homepage: 'https://package.example.org/about',
      name: 'package',
      packageScope: 'org.example',
      registryUrl:
        'artifactregistry://maven.pkg.dev/some-project/some-repository',
      releases: [
        { version: '0.0.1' },
        { version: '1.0.0' },
        { version: '1.0.1' },
        { version: '1.0.2' },
        { version: '1.0.3-SNAPSHOT' },
        { version: '1.0.4-SNAPSHOT' },
        { version: '1.0.5-SNAPSHOT' },
        { version: '2.0.0' },
      ],
      respectLatest: false,
      tags: {
        latest: '2.0.0',
        release: '2.0.0',
      },
      isPrivate: true,
    });
    expect(googleAuth).toHaveBeenCalledTimes(2);
  });

  describe('private results', () => {
    it('marks results from the default registry as private when fetched with credentials', async () => {
      hostRules.add({
        hostType: datasource,
        matchHost: 'repo.maven.apache.org',
        token: '123test',
      });
      mockGenericPackage();

      const res = await get('org.example:package', baseUrl);

      expect(res).toMatchObject({ isPrivate: true });
    });

    it('keeps results private when parent POM info is merged in', async () => {
      hostRules.add({
        hostType: datasource,
        matchHost: 'repo.maven.apache.org',
        token: '123test',
      });
      mockGenericPackage({
        meta: Fixtures.get('child-no-info/meta.xml'),
        pom: Fixtures.get('child-no-info/pom.xml'),
        latest: '2.0.0',
      });
      mockGenericPackage({
        dep: 'org.example:parent',
        meta: null,
        pom: Fixtures.get('parent-scm-homepage/pom.xml'),
        latest: '1.0.0',
      });

      const res = await get('org.example:package', baseUrl);

      expect(res).toMatchObject({
        isPrivate: true,
        homepage: 'https://parent-home.example.com',
      });
    });

    it('does not mark anonymous results from the default registry as private', async () => {
      mockGenericPackage();

      const res = await get('org.example:package', baseUrl);

      expect(res).not.toHaveProperty('isPrivate');
    });

    it('marks results from a custom registry as private', async () => {
      mockGenericPackage({ base: baseUrlCustom });

      const res = await get('org.example:package', baseUrlCustom);

      expect(res).toMatchObject({ isPrivate: true });
    });

    it.each`
      registryUrl
      ${'https://anonymous.registry.renovatebot.com'}
      ${'https://repo.maven.apache.org.evil/maven2'}
    `(
      'marks anonymous results from $registryUrl as private',
      async ({ registryUrl }) => {
        mockGenericPackage({ base: registryUrl });

        const res = await get('org.example:package', registryUrl);

        expect(res).toMatchObject({ isPrivate: true });
      },
    );
  });

  describe('fetching parent info', () => {
    const parentPackage = {
      dep: 'org.example:parent',
      meta: null,
      pom: Fixtures.get('parent-scm-homepage/pom.xml'),
      latest: '1.0.0',
    };

    it('should get source and homepage from parent', async () => {
      mockGenericPackage({
        meta: Fixtures.get('child-no-info/meta.xml'),
        pom: Fixtures.get('child-no-info/pom.xml'),
        latest: '2.0.0',
      });
      mockGenericPackage(parentPackage);

      const res = await get();

      expect(res).toMatchObject({
        sourceUrl: 'https://github.com/parent-scm/parent',
        homepage: 'https://parent-home.example.com',
      });
    });

    it('should deal with missing parent fields', async () => {
      mockGenericPackage({
        meta: Fixtures.get('child-empty/meta.xml'),
        pom: Fixtures.get('child-empty/pom.xml'),
        latest: '2.0.0',
      });

      const res = await get();

      expect(res).toMatchObject({
        display: 'org.example:package',
        group: 'org.example',
        name: 'package',
      });
      expect(res).not.toHaveProperty('homepage');
      expect(res).not.toHaveProperty('sourceUrl');
    });

    it('should deal with circular hierarchy', async () => {
      const parentPom = Fixtures.get('child-parent-cycle/parent.pom.xml');
      const parentPomMock = {
        dep: 'org.example:parent',
        meta: null,
        pom: parentPom,
        latest: '2.0.0',
      };

      const childMeta = Fixtures.get('child-parent-cycle/child.meta.xml');
      const childPom = Fixtures.get('child-parent-cycle/child.pom.xml');
      const childPomMock = {
        dep: 'org.example:child',
        meta: null,
        pom: childPom,
        latest: '2.0.0',
      };

      mockGenericPackage({
        ...childPomMock,
        meta: childMeta,
      });
      mockGenericPackage(parentPomMock);
      mockGenericPackage(childPomMock);
      mockGenericPackage(parentPomMock);
      mockGenericPackage(childPomMock);
      mockGenericPackage(parentPomMock);

      const res = await get('org.example:child');

      expect(res).toMatchObject({
        homepage: 'https://parent-home.example.com',
      });
    });

    it('should get source from own pom and homepage from parent', async () => {
      mockGenericPackage({
        meta: Fixtures.get('child-scm/meta.xml'),
        pom: Fixtures.get('child-scm/pom.xml'),
        latest: '2.0.0',
      });
      mockGenericPackage(parentPackage);

      const res = await get();

      expect(res).toMatchObject({
        sourceUrl: 'https://github.com/child-scm/child',
        homepage: 'https://parent-home.example.com',
      });
    });

    it('should get homepage from own pom and source from parent', async () => {
      mockGenericPackage({
        meta: Fixtures.get('child-url/meta.xml'),
        pom: Fixtures.get('child-url/pom.xml'),
        latest: '2.0.0',
      });
      mockGenericPackage(parentPackage);

      const res = await get();

      expect(res).toMatchObject({
        sourceUrl: 'https://github.com/parent-scm/parent',
        homepage: 'https://child-home.example.com',
      });
    });

    it('should get homepage and source from own pom', async () => {
      mockGenericPackage({
        meta: Fixtures.get('child-all-info/meta.xml'),
        pom: Fixtures.get('child-all-info/pom.xml'),
        latest: '2.0.0',
      });

      const res = await get();

      expect(res).toMatchObject({
        sourceUrl: 'https://github.com/child-scm/child',
        homepage: 'https://child-home.example.com',
      });
    });

    it('should be able to detect git@github.com:child-scm as valid sourceUrl', async () => {
      mockGenericPackage({
        meta: Fixtures.get('child-scm-gitatcolon/meta.xml'),
        pom: Fixtures.get('child-scm-gitatcolon/pom.xml'),
        latest: '2.0.0',
      });

      const res = await get();

      expect(res).toMatchObject({
        sourceUrl: 'https://github.com/child-scm/child',
      });
    });

    it('should be able to detect git@github.com/child-scm as valid sourceUrl', async () => {
      mockGenericPackage({
        meta: Fixtures.get('child-scm-gitatslash/meta.xml'),
        pom: Fixtures.get('child-scm-gitatslash/pom.xml'),
        latest: '2.0.0',
      });

      const res = await get();

      expect(res).toMatchObject({
        sourceUrl: 'https://github.com/child-scm/child',
      });
    });

    it('should be able to detect git://@github.com/child-scm as valid sourceUrl', async () => {
      mockGenericPackage({
        meta: Fixtures.get('child-scm-gitprotocol/meta.xml'),
        pom: Fixtures.get('child-scm-gitprotocol/pom.xml'),
        latest: '2.0.0',
      });

      const res = await get();

      expect(res).toMatchObject({
        sourceUrl: 'https://github.com/child-scm/child',
      });
    });

    it('should not inherit parent scm.tag when it is HEAD', async () => {
      const childPom = codeBlock`
        <project>
          <parent>
            <groupId>org.example</groupId>
            <artifactId>parent</artifactId>
            <version>1.0.0</version>
          </parent>
        </project>
      `;
      const parentPom = codeBlock`
        <project>
          <scm>
            <tag>HEAD</tag>
            <url>https://github.com/parent-scm/parent</url>
          </scm>
          <url>https://parent-home.example.com</url>
        </project>
      `;
      mockGenericPackage({ pom: childPom });
      mockGenericPackage({
        dep: 'org.example:parent',
        meta: null,
        pom: parentPom,
        latest: '1.0.0',
      });

      const res = await get();

      expect(res).toMatchObject({
        sourceUrl: 'https://github.com/parent-scm/parent',
        homepage: 'https://parent-home.example.com',
      });
    });
  });

  describe('post-fetch release validation', () => {
    it('returns null for 404', async () => {
      httpMock.scope(MAVEN_REPO).get('/foo/bar/1.2.3/bar-1.2.3.pom').reply(404);

      const res = await postprocessRelease(
        { datasource, packageName: 'foo:bar', registryUrl: MAVEN_REPO },
        { version: '1.2.3' },
      );

      expect(res).toBeNull();
    });

    describe('with urlReplacements', () => {
      beforeEach(() => {
        GlobalConfig.set({
          urlReplacements: [
            {
              matchUrlPrefix: `${MAVEN_REPO}/`,
              replaceUrlPrefix: 'https://mirror.example.com/maven-public/',
            },
          ],
        });
      });

      afterEach(() => {
        GlobalConfig.reset();
      });

      it('caches the rejection of a 404 of the mirror for 15 minutes', async () => {
        const setSpy = vi.spyOn(packageCache, 'set');
        httpMock
          .scope('https://mirror.example.com')
          .get('/maven-public/foo/bar/1.2.3/bar-1.2.3.pom')
          .reply(404);

        const res = await postprocessRelease(
          { datasource, packageName: 'foo:bar', registryUrl: MAVEN_REPO },
          { version: '1.2.3' },
        );

        expect(res).toBeNull();
        expect(setSpy).toHaveBeenCalledWith(
          'datasource-maven:postprocess-reject',
          `postprocessRelease:mirror:https://mirror.example.com/maven-public/:${MAVEN_REPO}:foo:bar::1.2.3`,
          'reject',
          15,
        );
      });

      it('reads the rejection under the mirror key', async () => {
        const getSpy = vi
          .spyOn(packageCache, 'get')
          .mockResolvedValueOnce('reject');

        const res = await postprocessRelease(
          { datasource, packageName: 'foo:bar', registryUrl: MAVEN_REPO },
          { version: '1.2.3' },
        );

        expect(res).toBeNull();
        expect(getSpy).toHaveBeenCalledExactlyOnceWith(
          'datasource-maven:postprocess-reject',
          `postprocessRelease:mirror:https://mirror.example.com/maven-public/:${MAVEN_REPO}:foo:bar::1.2.3`,
        );
      });

      it('reads the rejection under the plain key for a package outside the rule of a partly mirrored registry', async () => {
        GlobalConfig.set({
          urlReplacements: [
            {
              matchUrlPrefix: `${MAVEN_REPO}/org/apache/`,
              replaceUrlPrefix: 'https://mirror.example.com/maven-apache/',
            },
          ],
        });
        const getSpy = vi
          .spyOn(packageCache, 'get')
          .mockResolvedValueOnce('reject');

        const res = await postprocessRelease(
          { datasource, packageName: 'foo:bar', registryUrl: MAVEN_REPO },
          { version: '1.2.3' },
        );

        expect(res).toBeNull();
        expect(getSpy).toHaveBeenCalledExactlyOnceWith(
          'datasource-maven:postprocess-reject',
          `postprocessRelease:${MAVEN_REPO}:foo:bar::1.2.3`,
        );
      });

      it('keeps the plain rejection cache key for the mirror used directly as registry', async () => {
        const setSpy = vi.spyOn(packageCache, 'set');
        const registryUrl = 'https://mirror.example.com/maven-public';
        httpMock
          .scope(registryUrl)
          .get('/foo/bar/1.2.3/bar-1.2.3.pom')
          .reply(404);

        await postprocessRelease(
          { datasource, packageName: 'foo:bar', registryUrl },
          { version: '1.2.3' },
        );

        expect(setSpy).toHaveBeenCalledWith(
          'datasource-maven:postprocess-reject',
          `postprocessRelease:${registryUrl}:foo:bar::1.2.3`,
          'reject',
          24 * 60,
        );
      });

      it('includes the mirror url of a rule below the registry in the rejection cache key', async () => {
        GlobalConfig.set({
          urlReplacements: [
            {
              matchUrlPrefix: `${MAVEN_REPO}/org/apache/`,
              replaceUrlPrefix: 'https://mirror.example.com/maven-apache/',
            },
          ],
        });
        const getSpy = vi.spyOn(packageCache, 'get');
        httpMock
          .scope('https://mirror.example.com')
          .get('/maven-apache/foo/bar/1.2.3/bar-1.2.3.pom')
          .reply(404);

        await postprocessRelease(
          {
            datasource,
            packageName: 'org.apache.foo:bar',
            registryUrl: MAVEN_REPO,
          },
          { version: '1.2.3' },
        );

        expect(getSpy).toHaveBeenCalledWith(
          'datasource-maven:postprocess-reject',
          `postprocessRelease:mirror:https://mirror.example.com/maven-apache/:${MAVEN_REPO}:org.apache.foo:bar::1.2.3`,
        );
        expect(getSpy).not.toHaveBeenCalledWith(
          'datasource-maven:postprocess-reject',
          `postprocessRelease:${MAVEN_REPO}:org.apache.foo:bar::1.2.3`,
        );
      });

      it('keeps the plain rejection cache key for an artifactregistry registry', async () => {
        GlobalConfig.set({
          urlReplacements: [
            {
              matchUrlPrefix: `${baseUrlARHttps}/`,
              replaceUrlPrefix: 'https://mirror.example.com/maven-ar/',
            },
          ],
        });
        hostRules.clear();
        const setSpy = vi.spyOn(packageCache, 'set');
        httpMock
          .scope(baseUrlARHttps)
          .get('/foo/bar/1.2.3/bar-1.2.3.pom')
          .reply(404);

        const res = await postprocessRelease(
          { datasource, packageName: 'foo:bar', registryUrl: baseUrlAR },
          { version: '1.2.3' },
        );

        expect(res).toBeNull();
        expect(setSpy).toHaveBeenCalledWith(
          'datasource-maven:postprocess-reject',
          `postprocessRelease:${baseUrlAR}:foo:bar::1.2.3`,
          'reject',
          24 * 60,
        );
      });

      it('caches the rejection of a 404 of the original host below a mirrored registry under the plain key', async () => {
        const getSpy = vi.spyOn(packageCache, 'get');
        const setSpy = vi.spyOn(packageCache, 'set');
        hostRules.add({
          matchHost: `${MAVEN_REPO}/foo/bar/1.2.3/`,
          token: 'secret',
        });
        httpMock
          .scope(MAVEN_REPO)
          .get('/foo/bar/1.2.3/bar-1.2.3.pom')
          .reply(404);

        const res = await postprocessRelease(
          { datasource, packageName: 'foo:bar', registryUrl: MAVEN_REPO },
          { version: '1.2.3' },
        );

        expect(res).toBeNull();
        expect(getSpy).toHaveBeenCalledWith(
          'datasource-maven:postprocess-reject',
          `postprocessRelease:${MAVEN_REPO}:foo:bar::1.2.3`,
        );
        expect(getSpy).not.toHaveBeenCalledWith(
          'datasource-maven:postprocess-reject',
          `postprocessRelease:mirror:https://mirror.example.com/maven-public/:${MAVEN_REPO}:foo:bar::1.2.3`,
        );
        expect(setSpy).toHaveBeenCalledExactlyOnceWith(
          'datasource-maven:postprocess-reject',
          `postprocessRelease:${MAVEN_REPO}:foo:bar::1.2.3`,
          'reject',
          24 * 60,
        );
      });

      it('caches the rejection of a 404 of the original host for 24 hours', async () => {
        const setSpy = vi.spyOn(packageCache, 'set');
        hostRules.add({ matchHost: 'repo.maven.apache.org', token: 'secret' });
        httpMock
          .scope(MAVEN_REPO)
          .get('/foo/bar/1.2.3/bar-1.2.3.pom')
          .reply(404);

        const res = await postprocessRelease(
          { datasource, packageName: 'foo:bar', registryUrl: MAVEN_REPO },
          { version: '1.2.3' },
        );

        expect(res).toBeNull();
        expect(setSpy).toHaveBeenCalledWith(
          'datasource-maven:postprocess-reject',
          `postprocessRelease:${MAVEN_REPO}:foo:bar::1.2.3`,
          'reject',
          24 * 60,
        );
      });
    });

    it('keeps the rejection cache key without urlReplacements', async () => {
      const getSpy = vi.spyOn(packageCache, 'get');
      httpMock.scope(MAVEN_REPO).get('/foo/bar/1.2.3/bar-1.2.3.pom').reply(404);

      await postprocessRelease(
        { datasource, packageName: 'foo:bar', registryUrl: MAVEN_REPO },
        { version: '1.2.3' },
      );

      expect(getSpy).toHaveBeenCalledWith(
        'datasource-maven:postprocess-reject',
        `postprocessRelease:${MAVEN_REPO}:foo:bar::1.2.3`,
      );
    });

    it('returns original value for unknown error', async () => {
      httpMock
        .scope(MAVEN_REPO)
        .get('/foo/bar/1.2.3/bar-1.2.3.pom')
        .replyWithError('unknown error');

      const releaseOrig: Release = { version: '1.2.3' };
      const res = await postprocessRelease(
        { datasource, packageName: 'foo:bar', registryUrl: MAVEN_REPO },
        releaseOrig,
      );

      expect(res).toBe(releaseOrig);
    });

    it('returns original value for 200 response', async () => {
      httpMock.scope(MAVEN_REPO).get('/foo/bar/1.2.3/bar-1.2.3.pom').reply(200);
      const releaseOrig: Release = { version: '1.2.3' };

      const res = await postprocessRelease(
        { datasource, packageName: 'foo:bar', registryUrl: MAVEN_REPO },
        releaseOrig,
      );

      expect(res).toBe(releaseOrig);
    });

    it('returns original value for 200 response with versionOrig', async () => {
      httpMock.scope(MAVEN_REPO).get('/foo/bar/1.2.3/bar-1.2.3.pom').reply(200);
      const releaseOrig: Release = { version: '1.2', versionOrig: '1.2.3' };

      const res = await postprocessRelease(
        { datasource, packageName: 'foo:bar', registryUrl: MAVEN_REPO },
        releaseOrig,
      );

      expect(res).toBe(releaseOrig);
    });

    it('returns original value for invalid configs', async () => {
      const releaseOrig: Release = { version: '1.2.3' };
      await expect(
        postprocessRelease(
          { datasource, registryUrl: MAVEN_REPO }, // packageName is missing
          releaseOrig,
        ),
      ).resolves.toBe(releaseOrig);
      await expect(
        postprocessRelease(
          { datasource, packageName: 'foo:bar' }, // registryUrl is missing
          releaseOrig,
        ),
      ).resolves.toBe(releaseOrig);
    });

    it('adds releaseTimestamp', async () => {
      httpMock
        .scope(MAVEN_REPO)
        .get('/foo/bar/1.2.3/bar-1.2.3.pom')
        .reply(200, '', { 'Last-Modified': '2024-01-01T00:00:00.000Z' });

      const res = await postprocessRelease(
        { datasource, packageName: 'foo:bar', registryUrl: MAVEN_REPO },
        { version: '1.2.3' },
      );

      expect(res).toEqual({
        version: '1.2.3',
        releaseTimestamp: '2024-01-01T00:00:00.000Z',
      });
    });

    it('extracts gitRef from scm.tag', async () => {
      const pom = codeBlock`
        <project>
          <scm>
            <tag>release/v1.2.3</tag>
          </scm>
        </project>
      `;
      httpMock
        .scope(MAVEN_REPO)
        .get('/foo/bar/1.2.3/bar-1.2.3.pom')
        .reply(200, pom);

      const res = await postprocessRelease(
        { datasource, packageName: 'foo:bar', registryUrl: MAVEN_REPO },
        { version: '1.2.3' },
      );

      expect(res).toEqual({
        version: '1.2.3',
        gitRef: 'release/v1.2.3',
      });
    });

    it('inherits gitRef from parent scm.tag when child scm.tag is missing', async () => {
      const childPom = codeBlock`
        <project>
          <parent>
            <groupId>org.example</groupId>
            <artifactId>parent</artifactId>
            <version>1.0.0</version>
          </parent>
        </project>
      `;
      const parentPom = codeBlock`
        <project>
          <scm>
            <tag>parent-release/1.0.0</tag>
          </scm>
        </project>
      `;
      httpMock
        .scope(MAVEN_REPO)
        .get('/foo/bar/1.2.3/bar-1.2.3.pom')
        .reply(200, childPom)
        .get('/org/example/parent/1.0.0/parent-1.0.0.pom')
        .reply(200, parentPom);

      const res = await postprocessRelease(
        { datasource, packageName: 'foo:bar', registryUrl: MAVEN_REPO },
        { version: '1.2.3' },
      );

      expect(res).toEqual({
        version: '1.2.3',
        gitRef: 'parent-release/1.0.0',
      });
    });

    it('prefers child scm.tag over parent scm.tag', async () => {
      const childPom = codeBlock`
        <project>
          <parent>
            <groupId>org.example</groupId>
            <artifactId>parent</artifactId>
            <version>1.0.0</version>
          </parent>
          <scm>
            <tag>child-release/1.2.3</tag>
          </scm>
        </project>
      `;
      httpMock
        .scope(MAVEN_REPO)
        .get('/foo/bar/1.2.3/bar-1.2.3.pom')
        .reply(200, childPom);

      const res = await postprocessRelease(
        { datasource, packageName: 'foo:bar', registryUrl: MAVEN_REPO },
        { version: '1.2.3' },
      );

      expect(res).toEqual({
        version: '1.2.3',
        gitRef: 'child-release/1.2.3',
      });
    });

    it('does not set gitRef when scm.tag is HEAD', async () => {
      const pom = codeBlock`
        <project>
          <scm>
            <tag>HEAD</tag>
          </scm>
        </project>
      `;
      httpMock
        .scope(MAVEN_REPO)
        .get('/foo/bar/1.2.3/bar-1.2.3.pom')
        .reply(200, pom);

      const res = await postprocessRelease(
        { datasource, packageName: 'foo:bar', registryUrl: MAVEN_REPO },
        { version: '1.2.3' },
      );

      expect(res).not.toHaveProperty('gitRef');
    });

    it('does not set gitRef when scm.tag is missing', async () => {
      const pom = codeBlock`
        <project>
          <scm>
            <url>https://github.com/example/test</url>
          </scm>
        </project>
      `;
      httpMock
        .scope(MAVEN_REPO)
        .get('/foo/bar/1.2.3/bar-1.2.3.pom')
        .reply(200, pom);

      const res = await postprocessRelease(
        { datasource, packageName: 'foo:bar', registryUrl: MAVEN_REPO },
        { version: '1.2.3' },
      );

      expect(res).not.toHaveProperty('gitRef');
    });

    it('does not set gitRef for invalid XML', async () => {
      httpMock
        .scope(MAVEN_REPO)
        .get('/foo/bar/1.2.3/bar-1.2.3.pom')
        .reply(200, 'not xml at all');

      const res = await postprocessRelease(
        { datasource, packageName: 'foo:bar', registryUrl: MAVEN_REPO },
        { version: '1.2.3' },
      );

      expect(res).not.toHaveProperty('gitRef');
    });

    describe('S3', () => {
      const s3mock = mockClient(S3Client);

      afterEach(() => {
        s3mock.reset();
      });

      function body(input: string): ReturnType<typeof sdkStreamMixin> {
        const result = new Readable();
        result.push(input);
        result.push(null);
        return sdkStreamMixin(result);
      }

      it('checks package', async () => {
        s3mock
          .on(GetObjectCommand, {
            Bucket: 'bucket',
            Key: 'foo/bar/1.2.3/bar-1.2.3.pom',
          })
          .resolvesOnce({
            Body: body('foo'),
          });

        const res = await postprocessRelease(
          { datasource, packageName: 'foo:bar', registryUrl: 's3://bucket' },
          { version: '1.2.3' },
        );

        expect(res).toEqual({ version: '1.2.3' });
      });

      it('supports timestamp', async () => {
        s3mock
          .on(GetObjectCommand, {
            Bucket: 'bucket',
            Key: 'foo/bar/1.2.3/bar-1.2.3.pom',
          })
          .resolvesOnce({
            Body: body('foo'),
            LastModified: DateTime.fromISO(
              '2024-01-01T00:00:00.000Z',
            ).toJSDate(),
          });

        const res = await postprocessRelease(
          { datasource, packageName: 'foo:bar', registryUrl: 's3://bucket' },
          { version: '1.2.3' },
        );

        expect(res).toEqual({
          version: '1.2.3',
          releaseTimestamp: '2024-01-01T00:00:00.000Z',
        });
      });

      it('returns null for deleted object', async () => {
        s3mock
          .on(GetObjectCommand, {
            Bucket: 'bucket',
            Key: 'foo/bar/1.2.3/bar-1.2.3.pom',
          })
          .resolvesOnce({ DeleteMarker: true });

        const releaseOrig = { version: '1.2.3' };

        const res = await postprocessRelease(
          { datasource, packageName: 'foo:bar', registryUrl: 's3://bucket' },
          releaseOrig,
        );

        expect(res).toBeNull();
      });

      it('returns null for NotFound response', async () => {
        s3mock
          .on(GetObjectCommand, {
            Bucket: 'bucket',
            Key: 'foo/bar/1.2.3/bar-1.2.3.pom',
          })
          .rejectsOnce('NotFound');

        const releaseOrig = { version: '1.2.3' };

        const res = await postprocessRelease(
          { datasource, packageName: 'foo:bar', registryUrl: 's3://bucket' },
          releaseOrig,
        );

        expect(res).toBeNull();
      });

      it('returns null for NoSuchKey response', async () => {
        s3mock
          .on(GetObjectCommand, {
            Bucket: 'bucket',
            Key: 'foo/bar/1.2.3/bar-1.2.3.pom',
          })
          .rejectsOnce('NoSuchKey');

        const releaseOrig = { version: '1.2.3' };

        const res = await postprocessRelease(
          { datasource, packageName: 'foo:bar', registryUrl: 's3://bucket' },
          releaseOrig,
        );

        expect(res).toBeNull();
      });

      it('returns original value for any other error', async () => {
        s3mock
          .on(GetObjectCommand, {
            Bucket: 'bucket',
            Key: 'foo/bar/1.2.3/bar-1.2.3.pom',
          })
          .rejectsOnce('Unknown');

        const releaseOrig = { version: '1.2.3' };

        const res = await postprocessRelease(
          { datasource, packageName: 'foo:bar', registryUrl: 's3://bucket' },
          releaseOrig,
        );

        expect(res).toBe(releaseOrig);
      });
    });
  });

  describe('releases cache key with urlReplacements', () => {
    const urlReplacements = [
      {
        matchUrlPrefix: `${baseUrl}/`,
        replaceUrlPrefix: 'https://mirror.example.com/maven-public/',
      },
    ];

    afterEach(() => {
      GlobalConfig.reset();
    });

    it('includes the mirror url when the registry is rewritten', async () => {
      GlobalConfig.set({ urlReplacements });
      const getSpy = vi.spyOn(packageCache, 'get');
      httpMock
        .scope('https://mirror.example.com')
        .get('/maven-public/org/example/package/maven-metadata.xml')
        .reply(404);

      await get();

      expect(getSpy).toHaveBeenCalledWith(
        'datasource-releases-maven',
        `mirror:https://mirror.example.com/maven-public/:${baseUrl}:org.example:package`,
      );
      expect(getSpy).toHaveBeenCalledWith(
        'datasource-maven:metadata-not-found',
        'mirror:https://mirror.example.com/maven-public/org/example/package/maven-metadata.xml',
      );
    });

    it('caches a successful lookup through the mirror with the original registry url', async () => {
      GlobalConfig.set({ urlReplacements });
      const setSpy = vi.spyOn(packageCache, 'set');
      mockGenericPackage({ base: 'https://mirror.example.com/maven-public' });

      const res = await get();

      expect(res).toMatchObject({
        registryUrl: baseUrl,
        homepage: 'https://package.example.org/about',
      });
      expect(res?.isPrivate).toBeUndefined();
      expect(setSpy).toHaveBeenCalledWith(
        'datasource-releases-maven',
        `mirror:https://mirror.example.com/maven-public/:${baseUrl}:org.example:package`,
        expect.objectContaining({ registryUrl: baseUrl }),
        15,
      );
    });

    it('fetches snapshot metadata and the pom through the mirror', async () => {
      GlobalConfig.set({ urlReplacements });
      mockGenericPackage({
        base: 'https://mirror.example.com/maven-public',
        meta: Fixtures.get('metadata-snapshot-only.xml'),
        latest: '1.0.3-SNAPSHOT',
        snapshots: [
          {
            version: '1.0.3-SNAPSHOT',
            meta: Fixtures.get('metadata-snapshot-version.xml'),
          },
        ],
      });

      const res = await get();

      expect(res).toMatchObject({
        homepage: 'https://package.example.org/about',
        registryUrl: baseUrl,
        releases: [{ version: '1.0.3-SNAPSHOT' }],
      });
    });

    it.each`
      status
      ${429}
      ${503}
    `(
      'throws EXTERNAL_HOST_ERROR for a $status of a Maven Central mirror',
      async ({ status }) => {
        GlobalConfig.set({ urlReplacements });
        httpMock
          .scope('https://mirror.example.com')
          .get('/maven-public/org/example/package/maven-metadata.xml')
          .reply(status);

        await expect(get()).rejects.toThrow(EXTERNAL_HOST_ERROR);
      },
    );

    it('includes the mirror url of a rule below the registry', async () => {
      GlobalConfig.set({
        urlReplacements: [
          {
            matchUrlPrefix: `${baseUrl}/org/apache/`,
            replaceUrlPrefix: 'https://mirror.example.com/maven-apache/',
          },
        ],
      });
      const getSpy = vi.spyOn(packageCache, 'get');
      httpMock
        .scope(baseUrl)
        .get('/org/example/package/maven-metadata.xml')
        .reply(404);

      await get();

      expect(getSpy).toHaveBeenCalledWith(
        'datasource-releases-maven',
        `mirror:https://mirror.example.com/maven-apache/:${baseUrl}:org.example:package`,
      );
    });

    it('includes the mirror url for a registry url which is not normalized', async () => {
      GlobalConfig.set({ urlReplacements });
      const registryUrl = 'https://Repo.Maven.Apache.org:443/maven2';
      const getSpy = vi.spyOn(packageCache, 'get');
      httpMock
        .scope('https://mirror.example.com')
        .get('/maven-public/org/example/package/maven-metadata.xml')
        .reply(404);

      await get('org.example:package', registryUrl);

      expect(getSpy).toHaveBeenCalledWith(
        'datasource-releases-maven',
        `mirror:https://mirror.example.com/maven-public/:${registryUrl}:org.example:package`,
      );
    });

    it.each`
      auth                 | token
      ${'with a token'}    | ${'some-token'}
      ${'without a token'} | ${null}
    `(
      'keeps the cache keys of an artifactregistry registry $auth',
      async ({ token }) => {
        GlobalConfig.set({
          urlReplacements: [
            {
              matchUrlPrefix: `${baseUrlARHttps}/`,
              replaceUrlPrefix: 'https://mirror.example.com/maven-ar/',
            },
          ],
        });
        hostRules.clear();
        vi.spyOn(datasourceUtil, 'getGoogleAuthToken').mockResolvedValue(token);
        const getSpy = vi.spyOn(packageCache, 'get');
        httpMock
          .scope(baseUrlARHttps)
          .get('/org/example/package/maven-metadata.xml')
          .reply(404);

        await get('org.example:package', baseUrlAR);

        expect(getSpy).toHaveBeenCalledWith(
          'datasource-releases-maven',
          `${baseUrlAR}:org.example:package`,
        );
        expect(getSpy).toHaveBeenCalledWith(
          'datasource-maven:metadata-not-found',
          `${baseUrlARHttps}/org/example/package/maven-metadata.xml`,
        );
      },
    );

    it('does not cache a lookup of the original host below a mirrored registry', async () => {
      GlobalConfig.set({ urlReplacements });
      hostRules.add(
        {
          matchHost: `${baseUrl}/org/example/package/`,
          headers: { 'X-Api-Key': 'secret' },
        },
        { trusted: true },
      );
      const setSpy = vi.spyOn(packageCache, 'set');
      mockGenericPackage();

      const res = await get();

      expect(res).toMatchObject({ registryUrl: baseUrl, isPrivate: true });
      expect(setSpy).not.toHaveBeenCalledWith(
        'datasource-releases-maven',
        expect.anything(),
        expect.anything(),
        expect.anything(),
      );
    });

    it('does not cache a lookup of a mirror below a registry whose prefix is not mirrored', async () => {
      GlobalConfig.set({ urlReplacements });
      hostRules.add({ matchHost: `${baseUrl}/`, enabled: false });
      hostRules.add({
        matchHost: `${baseUrl}/org/example/package/`,
        enabled: true,
      });
      const setSpy = vi.spyOn(packageCache, 'set');
      mockGenericPackage({ base: 'https://mirror.example.com/maven-public' });

      const res = await get();

      expect(res).toMatchObject({ registryUrl: baseUrl, isPrivate: true });
      expect(setSpy).not.toHaveBeenCalledWith(
        'datasource-releases-maven',
        expect.anything(),
        expect.anything(),
        expect.anything(),
      );
    });

    it('keeps the cache keys when the original host has credentials', async () => {
      GlobalConfig.set({ urlReplacements });
      hostRules.add({ matchHost: 'repo.maven.apache.org', token: 'secret' });
      const getSpy = vi.spyOn(packageCache, 'get');
      httpMock
        .scope(baseUrl)
        .get('/org/example/package/maven-metadata.xml')
        .reply(404);

      await get();

      expect(getSpy).toHaveBeenCalledWith(
        'datasource-releases-maven',
        `${baseUrl}:org.example:package`,
      );
      expect(getSpy).toHaveBeenCalledWith(
        'datasource-maven:metadata-not-found',
        `${baseUrl}/org/example/package/maven-metadata.xml`,
      );
    });

    it('keeps the cache keys without urlReplacements', async () => {
      const getSpy = vi.spyOn(packageCache, 'get');
      httpMock
        .scope(baseUrl)
        .get('/org/example/package/maven-metadata.xml')
        .reply(404);

      await get();

      expect(getSpy).toHaveBeenCalledWith(
        'datasource-releases-maven',
        `${baseUrl}:org.example:package`,
      );
      expect(getSpy).not.toHaveBeenCalledWith(
        expect.any(String),
        expect.stringContaining('mirror.example.com'),
      );
    });
  });
});
