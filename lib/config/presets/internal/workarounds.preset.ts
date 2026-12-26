import type { Preset } from '../types.ts';

export const presets: Record<string, Preset> = {
  all: {
    extends: [
      'workarounds:mavenCommonsAncientVersion',
      'workarounds:ignoreSpringCloudNumeric',
      'workarounds:ignoreWeb3jCoreWithOldReleaseTimestamp',
      'workarounds:ignoreHttp4sDigestMilestones',
      'workarounds:typesNodeVersioning',
      'workarounds:nodeDockerVersioning',
      'workarounds:doNotUpgradeFromAlpineStableToEdge',
      'workarounds:supportRedHatImageVersion',
      'workarounds:javaLTSVersions',
      'workarounds:disableEclipseLifecycleMapping',
      'workarounds:disableGradleReplacements',
      'workarounds:disableMavenParentRoot',
      'workarounds:containerbase',
      'workarounds:bitnamiDockerImageVersioning',
      'workarounds:clamavDockerImageVersioning',
      'workarounds:grafanaDockerImageVersioning',
      'workarounds:k3sKubernetesVersioning',
      'workarounds:rke2KubernetesVersioning',
      'workarounds:libericaJdkDockerVersioning',
      'workarounds:ubuntuDockerVersioning',
      'workarounds:groupings',
      'workarounds:helmDocs',
      'workarounds:guavaVariants',
      'workarounds:aospTagVersioning',
      'workarounds:mendRenovateSelfHostedImageVersioning',
      'workarounds:zigCodeberg',
    ],
    overrideDescription: [
      'Apply crowd-sourced workarounds for known problems with packages.',
    ],
  },
  aospTagVersioning: {
    description: 'Use regex versioning for AOSP submodule tags.',
    packageRules: [
      {
        matchDatasources: ['git-refs'],
        matchManagers: ['git-submodules'],
        matchSourceUrls: ['https://android.googlesource.com/**'],
        versioning:
          'regex:^android-(?<major>\\d+)\\.(?<minor>\\d+)\\.(?<patch>\\d+)_r(?<build>\\d+)$',
      },
    ],
  },
  bitnamiDockerImageVersioning: {
    description: 'Use custom regex versioning for bitnami images',
    packageRules: [
      {
        matchCurrentValue:
          '/^(?<major>\\d+)(?:\\.(?<minor>\\d+)(?:\\.(?<patch>\\d+))?)?-(?<compatibility>.+)-(?<build>\\d+)(?:-r(?<revision>\\d+))?$/',
        matchDatasources: ['docker'],
        matchPackageNames: [
          'bitnami/**',
          'docker.io/bitnami/**',
          'gcr.io/bitnami-containers/**',
          '*-docker.pkg.dev/vmw-app-catalog/**',
        ],
        versioning:
          'regex:^(?<major>\\d+)(?:\\.(?<minor>\\d+)(?:\\.(?<patch>\\d+))?)?(:?-(?<compatibility>.+)-(?<build>\\d+)(?:-r(?<revision>\\d+))?)?$',
      },
    ],
  },
  clamavDockerImageVersioning: {
    description: 'Use custom regex versioning for ClamAV images',
    packageRules: [
      {
        matchDatasources: ['docker'],
        matchPackageNames: ['clamav/clamav', 'clamav/clamav-debian'],
        versioning:
          'regex:^(?<major>\\d+)\\.(?<minor>\\d+)(\\.(?<patch>\\d+))?(-(?<build>\\d+))?(_(?<compatibility>.+))?$',
      },
    ],
  },
  containerbase: {
    description: 'Add some containerbase overrides.',
    packageRules: [
      {
        description:
          'Use node versioning for `(containerbase|renovate)/node` images',
        matchDatasources: ['docker'],
        matchPackageNames: [
          '/^(?:(?:docker|ghcr)\\.io/)?(?:containerbase|renovate)/node$/',
        ],
        versioning: 'node',
      },
    ],
  },
  disableEclipseLifecycleMapping: {
    description: 'Disable Eclipse m2e lifecycle-mapping placeholder package.',
    packageRules: [
      {
        enabled: false,
        matchDatasources: ['maven'],
        matchPackageNames: ['org.eclipse.m2e:lifecycle-mapping'],
      },
    ],
  },
  disableGradleReplacements: {
    description: 'Disable package replacement updates for gradle dependencies.',
    packageRules: [
      {
        enabled: false,
        matchManagers: ['gradle'],
        matchUpdateTypes: ['replacement'],
      },
    ],
  },
  disableMavenParentRoot: {
    description:
      'Avoid version fetching for Maven packages detected as project root.',
    packageRules: [
      {
        enabled: false,
        matchDepTypes: ['parent-root'],
        matchManagers: ['maven'],
      },
    ],
  },
  doNotUpgradeFromAlpineStableToEdge: {
    description: 'Do not upgrade from Alpine stable to edge.',
    packageRules: [
      {
        allowedVersions: '<20000000',
        matchCurrentVersion: '!/^\\d{8}$/',
        matchDatasources: ['docker'],
        matchDepNames: ['alpine'],
      },
      {
        allowedVersions: '<20000000',
        matchCurrentVersion: '!/^\\d{8}$/',
        matchDatasources: ['docker'],
        matchPackageNames: ['alpine'],
      },
    ],
  },
  grafanaDockerImageVersioning: {
    description: 'Support security releases on Grafana (product) images',
    packageRules: [
      {
        matchDatasources: ['docker'],
        matchPackageNames: [
          'grafana/grafana',
          'docker.io/grafana/grafana',
          'grafana/grafana-enterprise',
          'docker.io/grafana/grafana-enterprise',
        ],
        versioning:
          'regex:^(?<major>\\d+)\\.(?<minor>\\d+)\\.(?<patch>\\d+)(?:-security-(?<build>\\d+))?(?:-(?<compatibility>.*))?$',
      },
    ],
  },
  groupings: {
    description: 'Groupings for specific package updates.',
    packageRules: [
      {
        description:
          'Group commander major updates, they depend on each other.',
        groupName: 'commander',
        matchDatasources: ['npm'],
        matchPackageNames: ['@commander-js/extra-typings', 'commander'],
        matchUpdateTypes: ['major'],
      },
      {
        description:
          'Group SimpleWebAuthn major updates to keep browser and server compatible.',
        groupName: 'SimpleWebAuthn',
        matchDatasources: ['npm'],
        matchPackageNames: [
          '@simplewebauthn/browser',
          '@simplewebauthn/server',
        ],
        matchUpdateTypes: ['major'],
      },
    ],
  },
  guavaVariants: {
    description: 'Keep Guava on its `-jre` or `-android` variant.',
    packageRules: [
      {
        matchDatasources: ['maven', 'sbt-package'],
        matchPackageNames: ['com.google.guava:guava'],
        versionCompatibility: '^(?<version>.+)-(?<compatibility>jre|android)$',
      },
    ],
  },
  helmDocs: {
    description: 'Block helm-docs calver-like versions from 2019',
    packageRules: [
      {
        allowedVersions: '!/^19\\.(0614|0110)$/',
        matchPackageNames: ['norwoodj/helm-docs'],
      },
    ],
  },
  ignoreHttp4sDigestMilestones: {
    description: 'Ignore `http4s` digest-based `1.x` milestones.',
    packageRules: [
      {
        allowedVersions: `!/^1\\.0-\\d+-[a-fA-F0-9]{7}$/`,
        matchManagers: ['sbt'],
        matchPackageNames: ['org.http4s:**'],
      },
    ],
  },
  ignoreSpringCloudNumeric: {
    description: 'Ignore spring cloud `1.x` releases.',
    packageRules: [
      {
        allowedVersions: '/^[A-Z]/',
        matchDatasources: ['maven'],
        matchPackageNames: [
          'org.springframework.cloud:spring-cloud-starter-parent',
        ],
      },
    ],
  },
  ignoreWeb3jCoreWithOldReleaseTimestamp: {
    description: 'Ignore `web3j` `5.0.0` release.',
    packageRules: [
      {
        allowedVersions: '!/^5\\.0\\.0/',
        matchDatasources: ['maven'],
        matchPackageNames: ['org.web3j:core'],
      },
    ],
  },
  javaLTSVersions: {
    description: 'Limit Java runtime versions to LTS releases.',
    packageRules: [
      {
        allowedVersions: '/^(?:8|11|17|21|25)(?:\\.|-|$)/',
        description:
          'Limit Java runtime versions to LTS releases. To receive all major releases add `workarounds:javaLTSVersions` to the `ignorePresets` array.',
        matchDatasources: ['docker', 'java-version'],
        matchPackageNames: [
          'eclipse-temurin',
          'amazoncorretto',
          'adoptopenjdk',
          'openjdk',
          'java',
          'java-jdk',
          'java-jre',
          '/^temurin-j(?:dk|re)(?:\\?|$)/',
          'sapmachine',
          '/^azul/zulu-openjdk/',
          '/^bellsoft/liberica-openj(dk|re)-/',
          '/^cimg/openjdk/',
        ],
        versioning:
          'regex:^(?<major>\\d+)?(\\.(?<minor>\\d+))?(\\.(?<patch>\\d+))?([\\._+](?<build>(\\d\\.?)+)(LTS)?)?(-(?<compatibility>.*))?$',
      },
      {
        allowedVersions: '/^(?:8|11|17|21|25)(?:\\.|-|$)/',
        description:
          'Limit Java runtime versions to LTS releases. To receive all major releases add `workarounds:javaLTSVersions` to the `ignorePresets` array.',
        matchDatasources: ['docker', 'java-version'],
        matchDepNames: [
          'eclipse-temurin',
          'amazoncorretto',
          'adoptopenjdk',
          'openjdk',
          'java',
          'java-jre',
          'sapmachine',
        ],
        versioning:
          'regex:^(?<major>\\d+)?(\\.(?<minor>\\d+))?(\\.(?<patch>\\d+))?([\\._+](?<build>(\\d\\.?)+)(LTS)?)?(-(?<compatibility>.*))?$',
      },
      {
        description:
          'Parse four-part Eclipse Temurin tags (e.g. 17.0.4.1_1) so out-of-band releases are offered.',
        matchDatasources: ['docker'],
        matchPackageNames: ['eclipse-temurin'],
        versioning:
          'regex:^(?<major>\\d+)?(\\.(?<minor>\\d+))?(\\.(?<patch>\\d+))?(\\.(?<build>\\d+))?(_(?<revision>\\d+))?(-(?<compatibility>.*))?$',
      },
      {
        description:
          'Parse four-part Eclipse Temurin tags (e.g. 17.0.4.1_1) so out-of-band releases are offered.',
        matchDatasources: ['docker'],
        matchDepNames: ['eclipse-temurin'],
        versioning:
          'regex:^(?<major>\\d+)?(\\.(?<minor>\\d+))?(\\.(?<patch>\\d+))?(\\.(?<build>\\d+))?(_(?<revision>\\d+))?(-(?<compatibility>.*))?$',
      },
      {
        description:
          'Use docker versioning for major-only Java image tags so rolling tags (e.g. 21-jre) are not upgraded to full-precision tags (e.g. 21.0.11_10-jre).',
        matchCurrentValue: '/^\\d+(-|$)/',
        matchDatasources: ['docker'],
        matchPackageNames: [
          'eclipse-temurin',
          'amazoncorretto',
          'adoptopenjdk',
          'openjdk',
          'java',
          'java-jdk',
          'java-jre',
          'sapmachine',
          '/^azul/zulu-openjdk/',
          '/^bellsoft/liberica-openj(dk|re)-/',
          '/^cimg/openjdk/',
        ],
        versioning: 'docker',
      },
      {
        description:
          'Use docker versioning for major-only Java image tags so rolling tags (e.g. 21-jre) are not upgraded to full-precision tags (e.g. 21.0.11_10-jre).',
        matchCurrentValue: '/^\\d+(-|$)/',
        matchDatasources: ['docker'],
        matchDepNames: [
          'eclipse-temurin',
          'amazoncorretto',
          'adoptopenjdk',
          'openjdk',
          'java',
          'java-jre',
          'sapmachine',
        ],
        versioning: 'docker',
      },
      {
        description:
          'Use partial semver versioning for partial mise and GitHub Actions Java versions so rolling versions (e.g. 21) are not upgraded to full-precision versions (e.g. 21.0.11+9.0.LTS).',
        matchCurrentValue: '/^\\d+(?:\\.\\d+)?$/',
        matchDatasources: ['java-version'],
        matchManagers: ['github-actions', 'mise'],
        versioning: 'semver-partial',
      },
      {
        allowedVersions: '/^(?:jdk|jdk-all|jre)-(?:8|11|17|21|25)(?:\\.|-|$)/',
        description:
          'Limit Java runtime versions to LTS releases. To receive all major releases add `workarounds:javaLTSVersions` to the `ignorePresets` array.',
        matchDatasources: ['docker'],
        matchPackageNames: [
          'bellsoft/hardened-liberica-runtime-container',
          'bellsoft/liberica-runtime-container',
        ],
      },
      {
        description:
          'Compare the Temurin versions mise installs (e.g. 21.0.13.1+2.0.LTS or 11.0.22+7.1) by all their parts, so out-of-band releases are offered. Partial versions keep semver-partial versioning.',
        matchCurrentValue: '!/^\\d+(?:\\.\\d+)?$/',
        matchDatasources: ['java-version'],
        // also matches a package name with a platform query, which an overridePackageName rule sets
        matchPackageNames: ['/^temurin-j(?:dk|re)(?:\\?|$)/'],
        versioning: 'loose',
      },
    ],
  },
  k3sKubernetesVersioning: {
    description: 'Use custom regex versioning for k3s-io/k3s',
    packageRules: [
      {
        matchDatasources: ['github-releases'],
        matchPackageNames: ['k3s-io/k3s'],
        versioning:
          'regex:^v(?<major>\\d+)\\.(?<minor>\\d+)\\.(?<patch>\\d+)(?:-(?<prerelease>[a-z]+\\d+))?(?<compatibility>\\+k3s)(?<build>\\d+)$',
      },
    ],
  },
  libericaJdkDockerVersioning: {
    description:
      'Use custom regex versioning for bellsoft/liberica-runtime-container',
    packageRules: [
      {
        description: 'Liberica JDK Lite version optimized for the Cloud',
        matchCurrentValue: '/^jdk-[^a][^l]{2}/',
        matchDatasources: ['docker'],
        matchPackageNames: [
          'bellsoft/hardened-liberica-runtime-container',
          'bellsoft/liberica-runtime-container',
        ],
        versioning:
          'regex:^jdk-(?<major>\\d+)?(\\.(?<minor>\\d+))?(\\.(?<patch>\\d+))?([\\._+](?<build>(\\d\\.?)+))?(-(?<compatibility>.*))?$',
      },
      {
        description:
          'Liberica JDK that can be used to create a custom runtime with a help of jlink tool',
        matchCurrentValue: '/^jdk-all/',
        matchDatasources: ['docker'],
        matchPackageNames: [
          'bellsoft/hardened-liberica-runtime-container',
          'bellsoft/liberica-runtime-container',
        ],
        versioning:
          'regex:^jdk-all-(?<major>\\d+)?(\\.(?<minor>\\d+))?(\\.(?<patch>\\d+))?([\\._+](?<build>(\\d\\.?)+))?(-(?<compatibility>.*))?$',
      },
      {
        description:
          'Liberica JRE (only the runtime without the rest of JDK tools) for running Java applications',
        matchCurrentValue: '/^jre-/',
        matchDatasources: ['docker'],
        matchPackageNames: [
          'bellsoft/hardened-liberica-runtime-container',
          'bellsoft/liberica-runtime-container',
        ],
        versioning:
          'regex:^jre-(?<major>\\d+)?(\\.(?<minor>\\d+))?(\\.(?<patch>\\d+))?([\\._+](?<build>(\\d\\.?)+))?(-(?<compatibility>.*))?$',
      },
    ],
  },
  mavenCommonsAncientVersion: {
    description: 'Fix some problems with very old Maven commons versions.',
    packageRules: [
      {
        allowedVersions: '!/^200\\d{5}(\\.\\d+)?/',
        matchDatasources: ['maven', 'sbt-package'],
        matchPackageNames: ['commons-**'],
      },
    ],
  },
  mendRenovateSelfHostedImageVersioning: {
    description:
      'Use custom regex versioning for Mend Renovate Self-Hosted images',
    packageRules: [
      {
        matchDatasources: ['docker'],
        matchPackageNames: [
          'ghcr.io/mend/renovate-ce',
          'ghcr.io/mend/renovate-ee-server',
          'ghcr.io/mend/renovate-ee-worker',
          'ghcr.io/mend/renovate-web-server',
          'mend/renovate-ce',
          'mend/renovate-ee-server',
          'mend/renovate-ee-worker',
          'mend/renovate-web-server',
          'docker.io/mend/renovate-ce',
          'docker.io/mend/renovate-ee-server',
          'docker.io/mend/renovate-ee-worker',
          'docker.io/mend/renovate-web-server',
        ],
        versioning:
          'regex:^(?<major>\\d+)\\.(?<minor>\\d+)\\.(?<patch>\\d+)(?:-(?<prerelease>beta\\d+))?(?<compatibility>-full)?$',
      },
    ],
  },
  nodeDockerVersioning: {
    description: 'Use node versioning for `node` docker images.',
    packageRules: [
      {
        matchDatasources: ['docker'],
        // copied from https://github.com/renovatebot/renovate/blob/a471762e137619c06e73a678d6b63ca984da7dba/lib/config/presets/internal/group.ts#L351
        matchPackageNames: [
          '/(?:^|/)node$/', // node or ends with "/node, except those below"
          '!calico/node',
          '!docker.io/calico/node',
          '!ghcr.io/devcontainers/features/node',
          '!kindest/node',
          '!docker.io/kindest/node',
        ],
        versionCompatibility: '^(?<version>[^-]+)(?<compatibility>-.*)?$',
        versioning: 'node',
      },
    ],
  },
  rke2KubernetesVersioning: {
    description: 'Use custom regex versioning for rancher/rke2',
    packageRules: [
      {
        matchDatasources: ['github-releases'],
        matchPackageNames: ['rancher/rke2'],
        versioning:
          'regex:^v(?<major>\\d+)\\.(?<minor>\\d+)\\.(?<patch>\\d+)(?:-(?<prerelease>[a-z]+\\d+))?(?<compatibility>\\+rke2r)(?<build>\\d+)$',
      },
    ],
  },
  supportRedHatImageVersion: {
    description:
      'Use specific versioning for Red Hat-maintained container images.',
    packageRules: [
      {
        matchDatasources: ['docker'],
        matchPackageNames: [
          'registry.access.redhat.com/rhel',
          'registry.access.redhat.com/rhel-atomic',
          'registry.access.redhat.com/rhel-init',
          'registry.access.redhat.com/rhel-minimal',
          'registry.access.redhat.com/rhceph/**',
          'registry.access.redhat.com/rhgs3/**',
          'registry.access.redhat.com/rhel7**',
          'registry.access.redhat.com/rhel8/**',
          'registry.access.redhat.com/rhel9/**',
          'registry.access.redhat.com/rhel10/**',
          'registry.access.redhat.com/rhscl/**',
          'registry.access.redhat.com/ubi*{,/}**',
          'redhat/**',
        ],
        versioning: 'redhat',
      },
    ],
  },
  typesNodeVersioning: {
    description: 'Use node versioning for `@types/node`.',
    packageRules: [
      {
        matchManagers: ['npm'],
        matchPackageNames: ['@types/node'],
        versioning: `node`,
      },
    ],
  },
  ubuntuDockerVersioning: {
    description: 'Use ubuntu versioning for `ubuntu` docker images.',
    packageRules: [
      {
        matchDatasources: ['docker'],
        matchDepNames: ['ubuntu'],
        versioning: 'ubuntu',
      },
    ],
  },
  zigCodeberg: {
    description:
      'Fetch `ziglang/zig` tags from Codeberg, as the GitHub repository has moved there.',
    packageRules: [
      {
        matchDatasources: ['github-tags'],
        matchPackageNames: ['ziglang/zig'],
        overrideDatasource: 'forgejo-tags',
        registryUrls: ['https://codeberg.org'],
      },
    ],
  },
};
