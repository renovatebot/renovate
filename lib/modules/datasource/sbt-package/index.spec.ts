import { isString } from '@sindresorhus/is';
import { codeBlock } from 'common-tags';
import { Fixtures } from '~test/fixtures.ts';
import * as httpMock from '~test/http-mock.ts';
import * as _packageCache from '../../../util/cache/package/index.ts';
import * as hostRules from '../../../util/host-rules.ts';
import { regEx } from '../../../util/regex.ts';
import { Result } from '../../../util/result.ts';
import * as urlUtil from '../../../util/url.ts';
import * as mavenVersioning from '../../versioning/maven/index.ts';
import { getPkgReleases } from '../index.ts';
import { MAVEN_REPO } from '../maven/common.ts';
import * as mavenUtil from '../maven/util.ts';
import { SbtPackageDatasource } from './index.ts';
import { extractPageLinks } from './util.ts';

vi.mock('../../../util/cache/package/index.ts');
const packageCache = vi.mocked(_packageCache);

describe('modules/datasource/sbt-package/index', () => {
  it('parses Maven index directory', () => {
    expect(
      extractPageLinks(Fixtures.get(`maven-index.html`), (x) =>
        regEx(/^\.+/).test(x) ? null : x,
      ),
    ).toEqual([
      'autofix-3.0.6_2.11',
      'sbt-scalatest_2.12_1.0',
      'scalatest',
      'scalatest-app_native0.4_3',
      'scalatest_2.12',
      'scalatest_2.13',
      'scalatest_2.13.0-RC1',
      'scalatest_3',
      'scalatest_sjs1.0.0-M7_2.13.0-RC2',
      'test-interface',
    ]);
  });

  it('parses sbt index directory', () => {
    expect(
      extractPageLinks(Fixtures.get(`sbt-plugins-index.html`), (x) =>
        regEx(/^\.+/).test(x) ? null : x,
      ),
    ).toEqual([
      'au.com.onegeek',
      'ch',
      'com.github.DavidPerezIngeniero',
      'org.portable-scala',
      'scalajs-react-interface',
      'uk.co.josephearl',
      'woshilaiceshide',
    ]);
  });

  it('uses proper hostType', () => {
    const ds = new SbtPackageDatasource();
    expect(ds).toMatchObject({
      id: SbtPackageDatasource.id,
      http: { hostType: 'sbt' },
    });
  });

  describe('getPkgReleases', () => {
    it('returns null in case of errors', async () => {
      httpMock
        .scope('https://failed_repo')
        .get('/maven/org/scalatest/')
        .reply(404)
        .get('/maven/org.scalatest/')
        .reply(404)
        .get('/maven/org/scalatest/scalatest/maven-metadata.xml')
        .reply(404);

      const res = await getPkgReleases({
        versioning: mavenVersioning.id,
        datasource: SbtPackageDatasource.id,
        packageName: 'org.scalatest:scalatest',
        registryUrls: ['https://failed_repo/maven'],
      });

      expect(res).toBeNull();
    });

    it('returns null if there is no version', async () => {
      httpMock
        .scope('https://repo.maven.apache.org')
        .get('/maven2/com/example/')
        .reply(
          200,
          codeBlock`
            <a href="empty/">empty_2.12/</a>
            <a href="empty_but_invalid/">???</a>
          `,
        )
        .get('/maven2/com/example/empty_but_invalid/')
        .reply(404, '')
        .get('/maven2/com/example/empty/maven-metadata.xml')
        .reply(404)
        .get('/maven2/com/example/empty/')
        .reply(404);

      const res = await getPkgReleases({
        versioning: mavenVersioning.id,
        datasource: SbtPackageDatasource.id,
        packageName: 'com.example:empty',
        registryUrls: [],
      });

      expect(res).toBeNull();
    });

    it('fetches releases from Maven', async () => {
      httpMock
        .scope('https://repo.maven.apache.org/maven2/')
        .get('/org/example/')
        .reply(
          200,
          codeBlock`
            <a href="../" title='../'>../</a>
            <a href="example/" title='example/'>example_2.12/</a>
            <a href="example_2.12/" title='example_2.12/'>example_2.12/</a>
            <a href="example_native/" title='example_native/'>example_native/</a>
            <a href="example_sjs/" title='example_sjs/'>example_sjs/</a>
          `,
        )
        .get('/org/example/example/')
        .reply(
          200,
          codeBlock`
            <a href='../'>../</a>
            <a href='1.2.0/'>1.2.0/</a>
            `,
        )
        .get('/org/example/example_2.12/')
        .reply(
          200,
          codeBlock`
            <a href='../'>../</a>
            <a href='1.2.3/'>1.2.3/</a>
          `,
        )
        .get('/org/example/example/1.2.3/example-1.2.3.pom')
        .reply(404)
        .get('/org/example/example_2.12/1.2.3/example-1.2.3.pom')
        .reply(404)
        .get('/org/example/example_2.12/1.2.3/example_2.12-1.2.3.pom')
        .reply(404);

      const res = await getPkgReleases({
        versioning: mavenVersioning.id,
        datasource: SbtPackageDatasource.id,
        packageName: 'org.example:example',
        registryUrls: [MAVEN_REPO],
      });

      expect(res).toEqual({
        dependencyUrl: 'https://repo.maven.apache.org/maven2/org/example',
        registryUrl: 'https://repo.maven.apache.org/maven2',
        releases: [{ version: '1.2.0' }, { version: '1.2.3' }],
      });
    });

    it('uses directory listings when metadata for the Scala version is missing', async () => {
      httpMock
        .scope('https://repo.maven.apache.org/maven2/')
        .get('/org/example/example_2.12/maven-metadata.xml')
        .reply(404)
        .get('/org/example/')
        .reply(
          200,
          `<a href="example_2.12/" title='example_2.12/'>example_2.12/</a>`,
        )
        .get('/org/example/example_2.12/')
        .reply(200, `<a href='1.2.3/'>1.2.3/</a>`)
        .get('/org/example/example_2.12/1.2.3/example-1.2.3.pom')
        .reply(404)
        .get('/org/example/example_2.12/1.2.3/example_2.12-1.2.3.pom')
        .reply(404);

      const res = await getPkgReleases({
        versioning: mavenVersioning.id,
        datasource: SbtPackageDatasource.id,
        packageName: 'org.example:example_2.12',
        registryUrls: [],
      });

      expect(res).toEqual({
        dependencyUrl: 'https://repo.maven.apache.org/maven2/org/example',
        registryUrl: 'https://repo.maven.apache.org/maven2',
        releases: [{ version: '1.2.3' }],
      });
    });

    it('fetches releases from Confluent', async () => {
      httpMock
        .scope('https://packages.confluent.io/maven/io/confluent')
        .get('/')
        .reply(
          200,
          '<a href="/maven/io/confluent/kafka-avro-serializer/">kafka-avro-serializer/</a>',
        )
        .get('/kafka-avro-serializer/')
        .reply(
          200,
          '<a href="/maven/io/confluent/kafka-avro-serializer/7.0.1/">7.0.1/</a>',
        )
        .get('/kafka-avro-serializer/7.0.1/kafka-avro-serializer-7.0.1.pom')
        .reply(
          200,
          codeBlock`
            <project xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
            xmlns="http://maven.apache.org/POM/4.0.0"
            xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 http://maven.apache.org/maven-v4_0_0.xsd">z
              <artifactId>kafka-avro-serializer</artifactId>
              <packaging>jar</packaging>
              <name>kafka-avro-serializer</name>
            </project>
          `,
        );

      const res = await getPkgReleases({
        versioning: mavenVersioning.id,
        datasource: SbtPackageDatasource.id,
        packageName: 'io.confluent:kafka-avro-serializer',
        registryUrls: ['https://packages.confluent.io/maven'],
      });
      expect(res).toEqual({
        dependencyUrl: 'https://packages.confluent.io/maven/io/confluent',
        isPrivate: true,
        registryUrl: 'https://packages.confluent.io/maven',
        releases: [{ version: '7.0.1' }],
      });
    });

    it('extracts URL from Maven POM file', async () => {
      httpMock
        .scope('https://repo.maven.apache.org/maven2/')
        .get('/org/example/')
        .reply(200, `<a href="example/" title='example/'>example_2.12/</a>`)
        .get('/org/example/example/')
        .reply(200, `<a href='1.2.3/'>1.2.3/</a>`)
        .get('/org/example/example/1.2.3/example-1.2.3.pom')
        .reply(
          200,
          codeBlock`
            <project>
              <url>https://package.example.org/about</url>
              <scm>
                <url>https://example.org/repo.git</url>
              </scm>
            </project>
          `,
        );

      const res = await getPkgReleases({
        versioning: mavenVersioning.id,
        datasource: SbtPackageDatasource.id,
        packageName: 'org.example:example',
        registryUrls: [MAVEN_REPO],
      });

      expect(res).toMatchObject({
        homepage: 'https://package.example.org/about',
        sourceUrl: 'https://example.org/repo',
        releases: [{ version: '1.2.3' }],
      });
    });

    it('reads Maven metadata directly for an exact Scala coordinate', async () => {
      httpMock
        .scope('https://gitlab.com/api/v4/projects/123/packages/maven/')
        .get('/org/example/example_2.13/maven-metadata.xml')
        .reply(
          200,
          codeBlock`
            <?xml version="1.0" encoding="UTF-8"?>
            <metadata>
              <groupId>org.example</groupId>
              <artifactId>package</artifactId>
              <versioning>
                <latest>1.2.3</latest>
                <release>1.2.3</release>
                <versions>
                  <version>1.2.3</version>
                </versions>
              </versioning>
            </metadata>
          `,
        )
        .get('/org/example/example_2.13/1.2.3/example_2.13-1.2.3.pom')
        .reply(404)
        .get('/org/example/example_2.13/1.2.3/example-1.2.3.pom')
        .reply(200, '<project><url>https://example.org</url></project>');

      const res = await getPkgReleases({
        versioning: mavenVersioning.id,
        datasource: SbtPackageDatasource.id,
        packageName: 'org.example:example_2.13',
        registryUrls: [
          'https://gitlab.com/api/v4/projects/123/packages/maven/',
        ],
      });

      expect(res).toMatchObject({
        dependencyUrl:
          'https://gitlab.com/api/v4/projects/123/packages/maven/org/example',
        homepage: 'https://example.org',
        releases: [{ version: '1.2.3' }],
      });
    });

    it('continues when parseUrl returns null for packageRootUrl', async () => {
      httpMock
        .scope('https://repo.maven.apache.org/maven2/')
        .get('/org/example/example/maven-metadata.xml')
        .reply(404);

      const downloadSpy = vi
        .spyOn(mavenUtil, 'downloadHttpProtocol')
        .mockResolvedValueOnce(
          Result.ok({
            data: `<a href="example/" title='example/'>example/</a>`,
          }),
        )
        .mockResolvedValueOnce(Result.err({ type: 'not-found' })); // dot-separated group URL returns nothing

      const realParseUrl = urlUtil.parseUrl;
      const parseUrlSpy = vi
        .spyOn(urlUtil, 'parseUrl')
        .mockImplementation((url) => {
          if (
            isString(url) &&
            url === 'https://repo.maven.apache.org/maven2/org/example/'
          ) {
            return null;
          }
          return realParseUrl(url);
        });

      const res = await getPkgReleases({
        versioning: mavenVersioning.id,
        datasource: SbtPackageDatasource.id,
        packageName: 'org.example:example',
        registryUrls: [MAVEN_REPO],
      });

      parseUrlSpy.mockRestore();
      downloadSpy.mockRestore();
      expect(res).toBeNull();
    });

    it('skips pkgUrl when parseUrl returns null for it', async () => {
      httpMock
        .scope('https://repo.maven.apache.org/maven2/')
        .get('/org/example/example/maven-metadata.xml')
        .reply(404);

      const downloadSpy = vi
        .spyOn(mavenUtil, 'downloadHttpProtocol')
        .mockResolvedValueOnce(
          Result.ok({
            data: `<a href="example/" title='example/'>example/</a>`,
          }),
        )
        .mockResolvedValueOnce(Result.err({ type: 'not-found' })) // dot-separated group URL returns nothing
        .mockResolvedValueOnce(
          Result.ok({ data: `<a href='1.2.3/'>1.2.3/</a>` }),
        ); // artifact subdir

      const realParseUrl = urlUtil.parseUrl;
      const parseUrlSpy = vi
        .spyOn(urlUtil, 'parseUrl')
        .mockImplementation((url) => {
          if (
            isString(url) &&
            url === 'https://repo.maven.apache.org/maven2/org/example/example/'
          ) {
            return null;
          }
          return realParseUrl(url);
        });

      const res = await getPkgReleases({
        versioning: mavenVersioning.id,
        datasource: SbtPackageDatasource.id,
        packageName: 'org.example:example',
        registryUrls: [MAVEN_REPO],
      });

      parseUrlSpy.mockRestore();
      downloadSpy.mockRestore();
      expect(res).toBeNull();
    });
  });

  describe('private results', () => {
    function mockListing(base: string): void {
      httpMock
        .scope(base)
        .get('/org/example/example_2.12/maven-metadata.xml')
        .reply(404)
        .get('/org/example/')
        .reply(200, `<a href="example_2.12/">example_2.12/</a>`)
        .get('/org/example/example_2.12/')
        .reply(200, `<a href='1.2.3/'>1.2.3/</a>`)
        .get('/org/example/example_2.12/1.2.3/example_2.12-1.2.3.pom')
        .reply(404)
        .get('/org/example/example_2.12/1.2.3/example-1.2.3.pom')
        .reply(404);
    }

    function get(registryUrl: string) {
      return getPkgReleases({
        versioning: mavenVersioning.id,
        datasource: SbtPackageDatasource.id,
        packageName: 'org.example:example_2.12',
        registryUrls: [registryUrl],
      });
    }

    it('does not mark anonymous results from the default registry as private', async () => {
      mockListing('https://repo.maven.apache.org/maven2');

      const res = await get(MAVEN_REPO);

      expect(res).not.toBeNull();
      expect(res).not.toHaveProperty('isPrivate');
    });

    it('marks results from a custom registry as private', async () => {
      mockListing('https://custom.registry.renovatebot.com');

      const res = await get('https://custom.registry.renovatebot.com');

      expect(res).toMatchObject({ isPrivate: true });
    });

    it('marks results from the default registry as private when fetched with credentials', async () => {
      hostRules.add({
        hostType: 'sbt',
        matchHost: 'repo.maven.apache.org',
        token: '123test',
      });
      mockListing('https://repo.maven.apache.org/maven2');

      const res = await get(MAVEN_REPO);

      expect(res).toMatchObject({ isPrivate: true });
    });

    it('marks results as private when only the POM was fetched with credentials', async () => {
      httpMock
        .scope(MAVEN_REPO)
        .get('/org/example/example_2.12/maven-metadata.xml')
        .reply(404);
      const spy = vi
        .spyOn(mavenUtil, 'downloadHttpProtocol')
        .mockResolvedValueOnce(
          Result.ok({
            data: `<a href="example_2.12/">example_2.12/</a>`,
            isCacheable: true,
          }),
        )
        .mockResolvedValueOnce(
          Result.ok({
            data: `<a href='1.2.3/'>1.2.3/</a>`,
            isCacheable: true,
          }),
        )
        .mockResolvedValueOnce(
          Result.ok({
            data: '<project><url>https://example.org</url></project>',
            isCacheable: false,
          }),
        );

      const res = await get(MAVEN_REPO);

      spy.mockRestore();
      expect(res).toMatchObject({
        homepage: 'https://example.org',
        isPrivate: true,
      });
    });
  });

  describe('postprocessRelease', () => {
    const datasource = new SbtPackageDatasource();

    it('extracts URL from Maven POM file', async () => {
      const registryUrl = 'https://repo.maven.apache.org/maven2/';
      const packageName = 'org.example:example';
      packageCache.get.mockImplementation((ns: string, k: string) =>
        ns === 'datasource-sbt-package' &&
        k === `package-urls:${registryUrl}:${packageName}`
          ? Promise.resolve([`${registryUrl}org/example/`])
          : Promise.resolve(undefined),
      );

      httpMock
        .scope(registryUrl)
        .get('/org/example/1.2.3/example-1.2.3.pom')
        .reply(200, codeBlock`<project></project>`, {
          'last-modified': 'Wed, 21 Oct 2015 07:28:00 GMT',
        });

      const res = await datasource.postprocessRelease(
        { packageName, registryUrl },
        { version: '1.2.3' },
      );

      expect(res).toEqual({
        version: '1.2.3',
        releaseTimestamp: '2015-10-21T07:28:00.000Z',
      });
    });
  });
});
