import { withCache } from '../../util/cache/package/with-cache.ts';
import { parseUrl } from '../../util/url.ts';
import datasources from './api.ts';
import { AwsMachineImageDatasource } from './aws-machine-image/index.ts';
import { DenoDatasource } from './deno/index.ts';
import { GalaxyCollectionDatasource } from './galaxy-collection/index.ts';
import { GitRefsDatasource } from './git-refs/index.ts';
import { HermitDatasource } from './hermit/index.ts';
import { JenkinsPluginsDatasource } from './jenkins-plugins/index.ts';

vi.mock('../../util/cache/package/with-cache.ts', () => ({
  withCache: vi.fn(),
}));

function getCacheOptions(): { public?: boolean; key: string }[] {
  return vi.mocked(withCache).mock.calls.map(([options]) => options);
}

describe('modules/datasource/cache-privacy', () => {
  beforeEach(() => {
    vi.mocked(withCache).mockResolvedValue({});
  });

  it.each`
    datasource              | registryUrl                                            | isPublic
    ${'bazel'}              | ${undefined}                                           | ${true}
    ${'bazel'}              | ${'https://bcr.example.com'}                           | ${false}
    ${'conan'}              | ${undefined}                                           | ${true}
    ${'conan'}              | ${'https://conan.example.com/'}                        | ${false}
    ${'conda'}              | ${undefined}                                           | ${true}
    ${'conda'}              | ${'https://prefix.dev/private-channel'}                | ${false}
    ${'deno'}               | ${undefined}                                           | ${true}
    ${'deno'}               | ${'https://deno.example.com'}                          | ${false}
    ${'endoflife-date'}     | ${undefined}                                           | ${true}
    ${'endoflife-date'}     | ${'https://eol.example.com/api'}                       | ${false}
    ${'galaxy-collection'}  | ${undefined}                                           | ${true}
    ${'galaxy-collection'}  | ${'https://galaxy.ansible.com/api'}                    | ${true}
    ${'galaxy-collection'}  | ${'https://galaxy.ansible.com/api/content/community/'} | ${true}
    ${'galaxy-collection'}  | ${'https://hub.example.com/api/galaxy/'}               | ${false}
    ${'glasskube-packages'} | ${undefined}                                           | ${true}
    ${'glasskube-packages'} | ${'https://glasskube.example.com/packages'}            | ${false}
    ${'golang-version'}     | ${undefined}                                           | ${true}
    ${'golang-version'}     | ${'https://raw.githubusercontent.com/example/website'} | ${false}
    ${'hexpm-bob'}          | ${undefined}                                           | ${true}
    ${'hexpm-bob'}          | ${'https://builds.example.com'}                        | ${false}
    ${'jenkins-plugins'}    | ${undefined}                                           | ${true}
    ${'jenkins-plugins'}    | ${'https://jenkins.example.com'}                       | ${false}
    ${'node-version'}       | ${undefined}                                           | ${true}
    ${'node-version'}       | ${'https://node.example.com/dist'}                     | ${false}
    ${'pod'}                | ${undefined}                                           | ${true}
    ${'pod'}                | ${'https://github.com/CocoaPods/Specs'}                | ${true}
    ${'pod'}                | ${'https://github.com/example/Specs'}                  | ${false}
    ${'artifactory'}        | ${'https://registry.example.com'}                      | ${false}
    ${'nextcloud'}          | ${'https://registry.example.com'}                      | ${false}
    ${'aws-eks-addon'}      | ${'https://registry.example.com'}                      | ${false}
    ${'aws-rds'}            | ${'https://registry.example.com'}                      | ${false}
    ${'aws-machine-image'}  | ${'https://registry.example.com'}                      | ${false}
    ${'git-refs'}           | ${undefined}                                           | ${false}
    ${'git-tags'}           | ${undefined}                                           | ${false}
    ${'github-digest'}      | ${'https://github.com'}                                | ${false}
    ${'gitlab-packages'}    | ${'https://gitlab.com'}                                | ${false}
    ${'gitlab-releases'}    | ${'https://gitlab.com'}                                | ${false}
    ${'hermit'}             | ${undefined}                                           | ${true}
    ${'hermit'}             | ${'https://github.com/example/hermit-packages'}        | ${false}
  `(
    'caches $datasource releases of $registryUrl as public: $isPublic',
    async ({ datasource, registryUrl, isPublic }) => {
      const ds = datasources.get(datasource)!;

      await ds.getReleases({
        packageName: 'example/package',
        registryUrl:
          registryUrl ?? ds.getDefaultRegistryUrls('example/package')?.[0],
      });

      expect(getCacheOptions()[0].public).toBe(isPublic);
    },
  );

  it.each`
    registryUrl                     | isPublic
    ${'https://center2.conan.io/'}  | ${true}
    ${'https://conan.example.com/'} | ${false}
  `(
    'caches conan digests of $registryUrl as public: $isPublic',
    async ({ registryUrl, isPublic }) => {
      await datasources.get('conan')!.getDigest!(
        { packageName: 'poco/1.0@_/_', registryUrl },
        '1.0',
      );

      expect(getCacheOptions()[0].public).toBe(isPublic);
    },
  );

  it.each`
    url                                                         | isPublic
    ${'https://apiland.deno.dev/v2/modules/postgres'}           | ${true}
    ${'https://apiland.deno.dev.example.com/v2/modules/secret'} | ${false}
  `(
    'caches deno module details of $url as public: $isPublic',
    async ({ url, isPublic }) => {
      await new DenoDatasource().getReleaseResult(url);

      expect(getCacheOptions()[0].public).toBe(isPublic);
    },
  );

  it.each`
    url                                                   | isPublic
    ${'https://galaxy.ansible.com/api/v3/ns/a/versions/'} | ${true}
    ${'https://hub.example.com/api/v3/ns/a/versions/'}    | ${false}
  `(
    'caches galaxy-collection version details of $url as public: $isPublic',
    async ({ url, isPublic }) => {
      await new GalaxyCollectionDatasource().getVersionDetails(url, {
        version: '1.0.0',
      });

      expect(getCacheOptions()[0].public).toBe(isPublic);
    },
  );

  it('does not share jenkins-plugins cache entries between update sites', async () => {
    const jenkins = new JenkinsPluginsDatasource();

    for (const url of [
      'https://updates.jenkins.io/',
      'https://jenkins.example.com/',
    ]) {
      await jenkins.getJenkinsPluginInfo(url);
      await jenkins.getJenkinsPluginVersions(url);
    }

    const options = getCacheOptions();
    expect(options.map((option) => option.public)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(new Set(options.map(({ key }) => key))).toHaveLength(4);
  });

  it('does not cache aws-machine-image lookups as public', async () => {
    const ds = new AwsMachineImageDatasource();

    await ds.getSortedAwsMachineImages('[]');
    await ds.getDigest({ packageName: '[]' }, 'ami-1');

    expect(getCacheOptions().map((option) => option.public)).toEqual([
      false,
      false,
    ]);
  });

  it('does not cache git refs and GitHub digests as public', async () => {
    await new GitRefsDatasource().getRawRefs({
      packageName: 'https://git.example.com/repo',
    });
    await datasources.get('github-digest')!.getDigest!(
      { packageName: 'some/repo' },
      'main',
    );

    expect(getCacheOptions().map((option) => option.public)).toEqual([
      false,
      false,
    ]);
  });

  it.each`
    url                                             | isPublic
    ${'https://github.com/cashapp/hermit-packages'} | ${true}
    ${'https://github.com/example/hermit-packages'} | ${false}
  `(
    'caches the hermit manifest of $url as public: $isPublic',
    async ({ url, isPublic }) => {
      await new HermitDatasource().getHermitSearchManifest(parseUrl(url)!);

      expect(getCacheOptions()[0].public).toBe(isPublic);
    },
  );
});
