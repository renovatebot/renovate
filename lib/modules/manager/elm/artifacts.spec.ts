import * as httpMock from '~test/http-mock.ts';
import type { UpdateArtifact } from '../types.ts';
import { updateArtifacts } from './index.ts';

const elm019 = '0.19.0 <= v < 0.20.0';
const v1 = '1.0.0 <= v < 2.0.0';

function mockPublished(
  name: string,
  version: string,
  dependencies: Record<string, string> = {},
  elmVersion = elm019,
): void {
  httpMock
    .scope('https://package.elm-lang.org')
    .get(`/packages/${name}/${version}/elm.json`)
    .reply(200, {
      type: 'package',
      name,
      version,
      'elm-version': elmVersion,
      dependencies,
      'test-dependencies': {},
    });
}

function mockUnchangedPackages(): void {
  mockPublished('elm/core', '1.0.5');
  mockPublished('elm/bytes', '1.0.8', { 'elm/core': v1 });
  mockPublished('elm/file', '1.0.5', {
    'elm/bytes': v1,
    'elm/core': v1,
    'elm/json': v1,
  });
  mockPublished('elm/json', '1.1.3', { 'elm/core': v1 });
  mockPublished('elm/random', '1.0.0', { 'elm/core': v1, 'elm/time': v1 });
  mockPublished('elm/time', '1.0.0', { 'elm/core': v1 });
}

function applicationElmJson(httpVersion: string): string {
  return JSON.stringify({
    type: 'application',
    'source-directories': ['src'],
    'elm-version': '0.19.1',
    dependencies: {
      direct: {
        'elm/core': '1.0.5',
        'elm/http': httpVersion,
      },
      indirect: {
        'elm/bytes': '1.0.8',
        'elm/file': '1.0.5',
        'elm/json': '1.1.3',
      },
    },
    'test-dependencies': {
      direct: {
        'elm/random': '1.0.0',
      },
      indirect: {
        'elm/time': '1.0.0',
      },
    },
  });
}

function updateArtifact(newPackageFileContent: string): UpdateArtifact {
  return {
    packageFileName: 'elm.json',
    updatedDeps: [{ depName: 'elm/http', depType: 'dependencies:direct' }],
    newPackageFileContent,
    config: {},
  };
}

describe('modules/manager/elm/artifacts', () => {
  describe('updateArtifacts()', () => {
    it('accepts an update which keeps the dependency graph valid', async () => {
      mockUnchangedPackages();
      mockPublished('elm/http', '2.0.1', {
        'elm/bytes': v1,
        'elm/core': '1.0.1 <= v < 2.0.0',
        'elm/file': v1,
        'elm/json': v1,
      });

      const result = await updateArtifacts(
        updateArtifact(applicationElmJson('2.0.1')),
      );

      expect(result).toBeNull();
    });

    it('returns an artifact error when indirect dependencies would need to change', async () => {
      mockUnchangedPackages();
      mockPublished('elm/http', '3.0.0', {
        'elm/bytes': '2.0.0 <= v < 3.0.0',
        'elm/core': v1,
        'elm/file': v1,
        'elm/json': v1,
        'elm/url': v1,
      });

      const result = await updateArtifacts(
        updateArtifact(applicationElmJson('3.0.0')),
      );

      expect(result).toEqual([
        {
          artifactError: {
            fileName: 'elm.json',
            stderr: [
              'The update requires changes to other dependencies, which Renovate cannot resolve for Elm applications.',
              'Update the dependencies manually, for example with `elm-json install`.',
              '',
              '- elm/http 3.0.0 requires elm/bytes 2.0.0 <= v < 3.0.0, but 1.0.8 is listed',
              '- elm/http 3.0.0 requires elm/url 1.0.0 <= v < 2.0.0, but it is not listed',
            ].join('\n'),
          },
        },
      ]);
    });

    it('returns an artifact error when a package does not support the elm version', async () => {
      mockUnchangedPackages();
      mockPublished('elm/http', '2.0.1', {}, '0.20.0 <= v < 0.21.0');

      const result = await updateArtifacts(
        updateArtifact(applicationElmJson('2.0.1')),
      );

      expect(result?.[0].artifactError?.stderr).toContain(
        '- elm/http 2.0.1 requires elm 0.20.0 <= v < 0.21.0, but elm 0.19.1 is used',
      );
    });

    it('returns an artifact error when a dependency is listed with different versions', async () => {
      mockPublished('elm/core', '1.0.5');
      mockPublished('elm/json', '1.1.3', { 'elm/core': v1 });
      const content = JSON.stringify({
        type: 'application',
        'elm-version': '0.19.1',
        dependencies: {
          direct: { 'elm/core': '1.0.5' },
          indirect: { 'elm/json': '1.1.3' },
        },
        'test-dependencies': {
          direct: { 'elm/json': '1.1.4' },
        },
      });

      const result = await updateArtifacts(updateArtifact(content));

      expect(result?.[0].artifactError?.stderr).toContain(
        '- elm/json is listed with different versions (1.1.3 and 1.1.4)',
      );
    });

    it('returns an artifact error when a published elm.json cannot be fetched', async () => {
      mockUnchangedPackages();
      httpMock
        .scope('https://package.elm-lang.org')
        .get('/packages/elm/http/9.9.9/elm.json')
        .reply(404);

      const result = await updateArtifacts(
        updateArtifact(applicationElmJson('9.9.9')),
      );

      expect(result?.[0].artifactError?.stderr).toContain(
        '- could not fetch the published elm.json of elm/http 9.9.9',
      );
    });

    it('encodes the package version in the published elm.json URL', async () => {
      mockUnchangedPackages();
      httpMock
        .scope('https://package.elm-lang.org')
        .get('/packages/elm/http/1.0.0%2F..%2F..%2Fevil/elm.json')
        .reply(404);

      const result = await updateArtifacts(
        updateArtifact(applicationElmJson('1.0.0/../../evil')),
      );

      expect(result?.[0].artifactError?.stderr).toContain(
        '- could not fetch the published elm.json of elm/http 1.0.0/../../evil',
      );
    });

    it('returns null for packages', async () => {
      const content = JSON.stringify({
        type: 'package',
        name: 'author/project',
        version: '1.0.0',
        'elm-version': elm019,
        dependencies: { 'elm/http': '2.0.0 <= v < 3.0.0' },
      });

      const result = await updateArtifacts(updateArtifact(content));

      expect(result).toBeNull();
    });

    it('returns an artifact error for an unparsable elm.json', async () => {
      const result = await updateArtifacts(updateArtifact('not json'));

      expect(result).toEqual([
        {
          artifactError: {
            fileName: 'elm.json',
            stderr: 'Failed to parse the updated elm.json',
          },
        },
      ]);
    });
  });
});
