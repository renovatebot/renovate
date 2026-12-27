import { withCache } from '../../util/cache/package/with-cache.ts';
import * as hostRules from '../../util/host-rules.ts';
import { parseUrl } from '../../util/url.ts';
import datasources from './api.ts';
import { AwsMachineImageDatasource } from './aws-machine-image/index.ts';
import { DenoDatasource } from './deno/index.ts';
import { DockerDatasource } from './docker/index.ts';
import { GalaxyCollectionDatasource } from './galaxy-collection/index.ts';
import { GitRefsDatasource } from './git-refs/index.ts';
import { HermitDatasource } from './hermit/index.ts';
import { JenkinsPluginsDatasource } from './jenkins-plugins/index.ts';
import { OrbDatasource } from './orb/index.ts';
import { PackagistDatasource } from './packagist/index.ts';
import { SbtPackageDatasource } from './sbt-package/index.ts';
import { TerraformProviderDatasource } from './terraform-provider/index.ts';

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
    ${'orb'}                | ${undefined}                                           | ${true}
    ${'orb'}                | ${'https://circleci.example.com/'}                     | ${false}
    ${'terraform-module'}   | ${undefined}                                           | ${true}
    ${'terraform-module'}   | ${'https://registry.opentofu.org'}                     | ${true}
    ${'terraform-module'}   | ${'https://app.terraform.io'}                          | ${false}
    ${'terraform-provider'} | ${undefined}                                           | ${true}
    ${'terraform-provider'} | ${'https://releases.hashicorp.com'}                    | ${true}
    ${'terraform-provider'} | ${'https://api.opentofu.org'}                          | ${true}
    ${'terraform-provider'} | ${'https://registry.example.com'}                      | ${false}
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

  it('does not cache a private orb as public', async () => {
    vi.spyOn(OrbDatasource.prototype as any, '_getReleases').mockResolvedValue({
      isPrivate: true,
      releases: [],
    });
    const ctx = { public: true, cacheable: true };

    await new OrbDatasource().getReleases({
      packageName: 'example/orb',
      registryUrl: 'https://circleci.com/',
    });
    await vi.mocked(withCache).mock.calls[0][1](ctx);

    expect(ctx.public).toBe(false);
  });

  it.each`
    isPrivate    | isPublic
    ${undefined} | ${true}
    ${true}      | ${false}
  `(
    'caches an sbt-package release with isPrivate=$isPrivate as public: $isPublic',
    async ({ isPrivate, isPublic }) => {
      vi.spyOn(SbtPackageDatasource.prototype, 'getPomInfo').mockResolvedValue({
        isPrivate,
      });
      const ctx = { public: true, cacheable: true };

      await new SbtPackageDatasource().postprocessRelease(
        {
          packageName: 'org.example:example',
          registryUrl: 'https://repo.example.com',
        },
        { version: '1.0.0' },
      );
      await vi.mocked(withCache).mock.calls[0][1](ctx);

      expect(ctx.public).toBe(isPublic);
    },
  );

  it.each`
    registryHost                 | isPublic
    ${'https://index.docker.io'} | ${true}
    ${'https://ghcr.io'}         | ${false}
  `(
    'caches docker image data of $registryHost as public: $isPublic',
    async ({ registryHost, isPublic }) => {
      const docker = new DockerDatasource();

      await docker.getImageConfig(registryHost, 'some/image', 'sha256:abc');
      await docker.getHelmConfig(registryHost, 'some/image', 'sha256:abc');
      await docker.getImageArchitecture(
        registryHost,
        'some/image',
        'sha256:abc',
      );
      await docker.getLabels(registryHost, 'some/image', '1.0.0');
      await docker.getDigest(
        { packageName: 'some/image', registryUrl: registryHost },
        '1.0.0',
      );

      expect(getCacheOptions().map((option) => option.public)).toEqual(
        Array.from({ length: 5 }, () => isPublic),
      );
    },
  );

  it.each`
    password     | isPublic
    ${undefined} | ${true}
    ${'some'}    | ${false}
  `(
    'caches packagist metadata with password=$password as public: $isPublic',
    async ({ password, isPublic }) => {
      const url = 'https://composer.example.com';
      hostRules.add({ matchHost: url, username: 'some', password });
      const packagist = new PackagistDatasource();

      await packagist.getRegistryMeta(url);
      await packagist.packagistV2Lookup(url, '/p2/%package%.json', 'a/b');

      expect(getCacheOptions().map((option) => option.public)).toEqual([
        isPublic,
        isPublic,
      ]);
    },
  );

  it.each`
    registryUrl                        | isPublic
    ${'https://registry.terraform.io'} | ${true}
    ${'https://registry.example.com'}  | ${false}
  `(
    'caches Terraform builds and service discovery of $registryUrl as public: $isPublic',
    async ({ registryUrl, isPublic }) => {
      const terraform = new TerraformProviderDatasource();

      await terraform.getTerraformServiceDiscoveryResult(registryUrl);
      await terraform.getBuilds(registryUrl, 'example/provider', '1.0.0');

      expect(getCacheOptions().map((option) => option.public)).toEqual([
        isPublic,
        isPublic,
      ]);
    },
  );

  it.each`
    url                                              | isPublic
    ${'https://releases.hashicorp.com/a/SHA256SUMS'} | ${true}
    ${'https://github.com/a/b/releases/SHA256SUMS'}  | ${false}
  `(
    'caches Terraform zip hashes of $url as public: $isPublic',
    async ({ url, isPublic }) => {
      await new TerraformProviderDatasource().getZipHashes(url);

      expect(getCacheOptions()[0].public).toBe(isPublic);
    },
  );
});
