import { codeBlock } from 'common-tags';
import { Fixtures } from '~test/fixtures.ts';
import { partial } from '~test/util.ts';
import type { ExtractConfig } from '../types.ts';
import { extractPackageFile } from './index.ts';

const config = partial<ExtractConfig>({});

const configAliases = partial<ExtractConfig>({
  registryAliases: {
    'quay.io': 'registry.internal/mirror/quay.io',
  },
});

const packageFile = 'values.yaml';

describe('modules/manager/helm-values/extract', () => {
  describe('extractPackageFile()', () => {
    it('returns null for invalid yaml file content', () => {
      const result = extractPackageFile('nothing here: [', packageFile, config);
      expect(result).toBeNull();
    });

    it('returns null for empty yaml file content', () => {
      const result = extractPackageFile('', packageFile, config);
      expect(result).toBeNull();
    });

    it('extracts from values.yaml correctly with same structure as "helm create"', () => {
      const helmDefaultChartInitValues = codeBlock`
        # Default values for test-chart.
        # This is a YAML-formatted file.
        # Declare variables to be passed into your templates.

        replicaCount: 1

        image:
          repository: nginx
          tag: 1.16.1
          pullPolicy: IfNotPresent

        imagePullSecrets: []
        nameOverride: ""
        fullnameOverride: ""

        serviceAccount:
          # Specifies whether a service account should be created
          create: true
          # The name of the service account to use.
          # If not set and create is true, a name is generated using the fullname template
          name:

        podSecurityContext: {}
          # fsGroup: 2000

        securityContext: {}
          # capabilities:
          #   drop:
          #   - ALL
          # readOnlyRootFilesystem: true
          # runAsNonRoot: true
          # runAsUser: 1000

        service:
          type: ClusterIP
          port: 80

        ingress:
          enabled: false
          annotations: {}
            # kubernetes.io/ingress.class: nginx
            # kubernetes.io/tls-acme: "true"
          hosts:
            - host: chart-example.local
              paths: []

          tls: []
          #  - secretName: chart-example-tls
          #    hosts:
          #      - chart-example.local

        resources: {}
          # We usually recommend not to specify default resources and to leave this as a conscious
          # choice for the user. This also increases chances charts run on environments with little
          # resources, such as Minikube. If you do want to specify resources, uncomment the following
          # lines, adjust them as necessary, and remove the curly braces after 'resources:'.
          # limits:
          #   cpu: 100m
          #   memory: 128Mi
          # requests:
          #   cpu: 100m
          #   memory: 128Mi

        nodeSelector: {}

        tolerations: []

        affinity: {}
      `;
      const result = extractPackageFile(
        helmDefaultChartInitValues,
        packageFile,
        config,
      );
      expect(result?.deps).toMatchObject([
        {
          currentValue: '1.16.1',
          datasource: 'docker',
          depName: 'nginx',
        },
      ]);
    });

    it('extracts from complex values file correctly"', () => {
      const helmMultiAndNestedImageValues = codeBlock`
        inline_image: docker.io/library/nginx:1.18-alpine

        api:
          image:
            image:
              repository: bitnami/postgresql
              tag: 11.6.0-debian-9-r0
              some-non-image-related-key: 'with-some-value'
          # https://github.com/helm/charts/blob/c5838636973a5546196db6e48ae46f99a55900c4/stable/postgresql/values.yaml#L426
          metrics:
            image:
              registry: docker.io
              repository: bitnami/postgres-exporter
              tag: 0.7.0-debian-9-r12
              pullPolicy: IfNotPresent

        someOtherKey:
          - image:
              registry: docker.io
              repository: bitnami/postgresql
              tag: 11.5.0-debian-9-r0@sha256:4762726f1471ef048dd807afdc0e19265e95ffdcc7cb4a34891f680290022809
              some-non-image-related-key: 'with-some-value'

        empty_key:

        # https://github.com/bitnami/charts/blob/eae34fdbf16e2cb6a6f809d72cd22f98f6bceccc/bitnami/harbor/values.yaml#L14-L17
        coreImage:
          registry: docker.io
          repository: bitnami/harbor-core
          version: 2.1.3-debian-10-r38
      `;
      const result = extractPackageFile(
        helmMultiAndNestedImageValues,
        packageFile,
        config,
      );
      expect(result?.deps).toMatchObject([
        {
          currentValue: '1.18-alpine',
          depName: 'docker.io/library/nginx',
        },
        {
          currentValue: '11.6.0-debian-9-r0',
          depName: 'bitnami/postgresql',
        },
        {
          currentValue: '0.7.0-debian-9-r12',
          depName: 'docker.io/bitnami/postgres-exporter',
        },
        {
          currentDigest:
            'sha256:4762726f1471ef048dd807afdc0e19265e95ffdcc7cb4a34891f680290022809',
          currentValue: '11.5.0-debian-9-r0',
          depName: 'docker.io/bitnami/postgresql',
        },
        {
          currentValue: '2.1.3-debian-10-r38',
          depName: 'docker.io/bitnami/harbor-core',
        },
      ]);
    });

    it('extract data from file with multiple documents', () => {
      const multiDocumentFile = Fixtures.get(
        'single_file_with_multiple_documents.yaml',
      );
      const result = extractPackageFile(multiDocumentFile, packageFile, config);
      expect(result).toMatchObject({
        deps: [
          {
            currentValue: 'v0.13.10',
            depName: 'quay.io/metallb/controller',
            datasource: 'docker',
            versioning: 'docker',
          },
          {
            currentValue: 'v0.13.10',
            depName: 'quay.io/metallb/speaker',
            datasource: 'docker',
            versioning: 'docker',
          },
        ],
      });
    });

    it('extract data from file with registry aliases', () => {
      const multiDocumentFile = Fixtures.get(
        'single_file_with_multiple_documents.yaml',
      );
      const result = extractPackageFile(
        multiDocumentFile,
        packageFile,
        configAliases,
      );
      expect(result).toMatchObject({
        deps: [
          {
            currentValue: 'v0.13.10',
            depName: 'quay.io/metallb/controller',
            packageName: 'registry.internal/mirror/quay.io/metallb/controller',
            datasource: 'docker',
            versioning: 'docker',
          },
          {
            currentValue: 'v0.13.10',
            depName: 'quay.io/metallb/speaker',
            packageName: 'registry.internal/mirror/quay.io/metallb/speaker',
            datasource: 'docker',
            versioning: 'docker',
          },
        ],
      });
    });

    it('extracts an inline image with the version in a sibling tag key', () => {
      const content = codeBlock`
        cli:
          image: us-docker.pkg.dev/org/team/flux-cli
          tag: v2.7.2
      `;
      const result = extractPackageFile(content, packageFile, config);
      expect(result?.deps).toMatchObject([
        {
          currentValue: 'v2.7.2',
          depName: 'us-docker.pkg.dev/org/team/flux-cli',
          datasource: 'docker',
          versioning: 'docker',
          replaceString: 'v2.7.2',
        },
      ]);
    });

    it('extracts an inline image with the version in a sibling version key', () => {
      const content = codeBlock`
        helmController:
          image: ghcr.io/fluxcd/helm-controller
          version: v1.4.2
      `;
      const result = extractPackageFile(content, packageFile, config);
      expect(result?.deps).toMatchObject([
        {
          currentValue: 'v1.4.2',
          depName: 'ghcr.io/fluxcd/helm-controller',
          datasource: 'docker',
          versioning: 'docker',
          replaceString: 'v1.4.2',
        },
      ]);
    });

    it('prefers an embedded inline version over a sibling tag key', () => {
      const content = codeBlock`
        cli:
          image: ghcr.io/fluxcd/flux-cli:v2.7.2
          tag: v9.9.9
      `;
      const result = extractPackageFile(content, packageFile, config);
      expect(result?.deps).toMatchObject([
        {
          currentValue: 'v2.7.2',
          depName: 'ghcr.io/fluxcd/flux-cli',
        },
      ]);
      expect(result?.deps).toHaveLength(1);
    });

    it('extracts an inline image without version or sibling tag key as version-less', () => {
      const content = codeBlock`
        cli:
          image: ghcr.io/fluxcd/flux-cli
      `;
      const result = extractPackageFile(content, packageFile, config);
      expect(result?.deps).toMatchObject([
        {
          depName: 'ghcr.io/fluxcd/flux-cli',
        },
      ]);
      expect(result?.deps[0].currentValue).toBeUndefined();
    });

    it('ignores a sibling tag key when the inline image has a digest', () => {
      const content = codeBlock`
        cli:
          image: docker.io/library/nginx@sha256:4762726f1471ef048dd807afdc0e19265e95ffdcc7cb4a34891f680290022809
          tag: 1.18-alpine
      `;
      const result = extractPackageFile(content, packageFile, config);
      expect(result?.deps).toMatchObject([
        {
          currentDigest:
            'sha256:4762726f1471ef048dd807afdc0e19265e95ffdcc7cb4a34891f680290022809',
          depName: 'docker.io/library/nginx',
        },
      ]);
    });

    it.each`
      value
      ${'""'}
      ${'~'}
      ${''}
    `('skips an image whose tag is empty or null ($value)', ({ value }) => {
      const content = codeBlock`
        image:
          repository: registry.example.com/org/app
          tag: ${value}
          pullPolicy: IfNotPresent
        sidecar:
          image:
            repository: nginx
            tag: 1.27.0
      `;
      const result = extractPackageFile(content, packageFile, config);
      expect(result?.deps).toMatchObject([
        {
          depName: 'registry.example.com/org/app',
          skipReason: 'unspecified-version',
        },
        {
          currentValue: '1.27.0',
          depName: 'nginx',
        },
      ]);
      expect(result?.deps[0].currentValue).toBeUndefined();
      expect(result?.deps[0].currentDigest).toBeUndefined();
    });

    it('skips an image whose version key is empty', () => {
      const content = codeBlock`
        image:
          repository: nginx
          version: ""
      `;
      const result = extractPackageFile(content, packageFile, config);
      expect(result?.deps).toMatchObject([
        { depName: 'nginx', skipReason: 'unspecified-version' },
      ]);
    });

    it('extracts a sibling-keyed image with registry aliases', () => {
      const content = codeBlock`
        cli:
          image: quay.io/org/flux-cli
          tag: v2.7.2
      `;
      const result = extractPackageFile(content, packageFile, configAliases);
      expect(result?.deps).toMatchObject([
        {
          currentValue: 'v2.7.2',
          depName: 'quay.io/org/flux-cli',
          packageName: 'registry.internal/mirror/quay.io/org/flux-cli',
        },
      ]);
    });

    it('skips an inline image containing Helm template variables', () => {
      const content = codeBlock`
        initContainers:
          - name: db-migrations
            image: "{{ .Values.global.image.registry}}/{{ .Values.image.repository }}:{{
              .Values.image.tag }}"
      `;
      const result = extractPackageFile(content, packageFile, config);
      expect(result?.deps).toMatchObject([
        {
          depName:
            '{{ .Values.global.image.registry}}/{{ .Values.image.repository }}',
          currentValue: '{{ .Values.image.tag }}',
          datasource: 'docker',
          skipReason: 'contains-variable',
        },
      ]);
    });

    it.each`
      field           | image
      ${'registry'}   | ${{ registry: '{{ .Values.global.registry }}', repository: 'org/app', tag: '1.0.0' }}
      ${'repository'} | ${{ registry: 'ghcr.io', repository: '{{ .Values.repo }}', tag: '1.0.0' }}
      ${'tag'}        | ${{ registry: 'ghcr.io', repository: 'org/app', tag: '{{ .Chart.AppVersion }}' }}
      ${'version'}    | ${{ registry: 'ghcr.io', repository: 'org/app', version: '{{ .Chart.AppVersion }}' }}
    `(
      'skips an image map with a templated $field',
      ({ image }: { image: Record<string, string> }) => {
        const content = JSON.stringify({ image });
        const result = extractPackageFile(content, packageFile, config);
        expect(result?.deps).toMatchObject([
          {
            depName: `${image.registry}/${image.repository}`,
            currentValue: image.tag ?? image.version,
            datasource: 'docker',
            skipReason: 'contains-variable',
          },
        ]);
      },
    );

    it('skips an inline image with a templated sibling tag key', () => {
      const content = codeBlock`
        cli:
          image: ghcr.io/fluxcd/flux-cli
          tag: "{{ .Chart.AppVersion }}"
      `;
      const result = extractPackageFile(content, packageFile, config);
      expect(result?.deps).toMatchObject([
        {
          depName: 'ghcr.io/fluxcd/flux-cli',
          currentValue: '{{ .Chart.AppVersion }}',
          datasource: 'docker',
          skipReason: 'contains-variable',
        },
      ]);
    });
  });
});
