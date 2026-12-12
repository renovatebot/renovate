import { codeBlock } from 'common-tags';
import fs from 'fs-extra';
import type { DirectoryResult } from 'tmp-promise';
import { dir as tmpDir } from 'tmp-promise';
import upath from 'upath';
import { awsSignedRequestHeaders, mockAwsEnvironment } from '~test/aws.ts';
import * as httpMock from '~test/http-mock.ts';
import { logger } from '../../../../test/util.ts';
import * as hostRules from '../../../util/host-rules.ts';
import { getPkgReleases } from '../index.ts';

import { AwsEKSAddonDataSource } from './index.ts';

const datasource = AwsEKSAddonDataSource.id;

const addonInfo = {
  addonName: 'vpc-cni',
  type: 'networking',
  addonVersions: [
    {
      addonVersion: 'v1.19.0-eksbuild.1',
      architecture: ['amd64', 'arm64'],
      computeTypes: ['ec2', 'hybrid'],
      compatibilities: [
        {
          clusterVersion: '1.31',
          platformVersions: ['*'],
          defaultVersion: true,
        },
        {
          clusterVersion: '1.30',
          platformVersions: ['*'],
          defaultVersion: true,
        },
        {
          clusterVersion: '1.29',
          platformVersions: ['*'],
          defaultVersion: true,
        },
      ],
      requiresConfiguration: false,
      requiresIamPermissions: true,
    },
    {
      addonVersion: 'v1.18.1-eksbuild.1',
      architecture: ['amd64', 'arm64'],
      compatibilities: [
        {
          clusterVersion: '1.30',
          defaultVersion: false,
        },
      ],
    },
    {
      addonVersion: 'v1.18.2-eksbuild.1',
      architecture: ['amd64', 'arm64'],
      compatibilities: [
        {
          clusterVersion: '1.30',
          platformVersions: ['*'],
          defaultVersion: true,
        },
      ],
    },
  ],
  publisher: 'eks',
  owner: 'aws',
  marketplaceInformation: null,
};

function mockDescribeAddonVersions(
  query: Record<string, string>,
  response: unknown,
  region = 'us-east-1',
  accessKeyId?: string,
): httpMock.Scope {
  return httpMock
    .scope(`https://eks.${region}.amazonaws.com`, {
      reqheaders: awsSignedRequestHeaders('eks', region, accessKeyId),
      badheaders: ['content-type', 'x-amz-security-token'],
    })
    .get('/addons/supported-versions')
    .query({ ...query, maxResults: '1' })
    .reply(200, response as httpMock.Body, {
      'content-type': 'application/json',
    });
}

describe('modules/datasource/aws-eks-addon/index', () => {
  let configDir: DirectoryResult;

  beforeEach(async () => {
    mockAwsEnvironment();
    vi.stubEnv('AWS_REGION', 'us-east-1');
    configDir = await tmpDir({ unsafeCleanup: true });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await configDir.cleanup();
  });

  describe('getPkgReleases()', () => {
    it.each`
      des               | addonName                 | res
      ${'null'}         | ${'non-existing-addon'}   | ${{}}
      ${'empty'}        | ${'non-existing-addon-2'} | ${{ addons: [] }}
      ${'emptyVersion'} | ${'non-existing-addon-3'} | ${{ addons: [{}] }}
    `('returned $des addons to be null', async ({ addonName, res }) => {
      mockDescribeAddonVersions({ kubernetesVersion: '1.30', addonName }, res);

      const result = await getPkgReleases({
        datasource,
        packageName: `{"kubernetesVersion":"1.30","addonName":"${addonName}"}`,
      });

      expect(result).toBeNull();
    });

    it('with addonName not supplied', async () => {
      const res = await getPkgReleases({
        datasource,
        packageName: '{"kubernetesVersion":"1.30"}',
      });
      expect(res).toBeNull();

      expect(logger.logger.warn).toHaveBeenCalledWith(
        {
          err: expect.anything(),
          serializedFilter: '{"kubernetesVersion":"1.30"}',
        },
        'Error parsing eks-addons config.',
      );
    });

    it('with addonName only', async () => {
      mockDescribeAddonVersions(
        { addonName: 'vpc-cni' },
        { addons: [addonInfo], nextToken: null },
      );

      const res = await getPkgReleases({
        datasource,
        packageName: '{"addonName":"vpc-cni"}',
      });

      expect(res).toEqual({
        releases: [
          {
            version: 'v1.18.1-eksbuild.1',
            compatibleWith: ['1.30'],
            default: false,
          },
          {
            version: 'v1.18.2-eksbuild.1',
            compatibleWith: ['1.30'],
            default: true,
          },
          {
            version: 'v1.19.0-eksbuild.1',
            compatibleWith: ['1.31', '1.30', '1.29'],
            default: true,
          },
        ],
      });
    });

    it('with addon and profile', async () => {
      const credentialsFile = upath.join(configDir.path, 'credentials');
      await fs.writeFile(
        credentialsFile,
        codeBlock`
          [paradox]
          aws_access_key_id = profile-access-key-id
          aws_secret_access_key = profile-secret-access-key
        `,
      );
      vi.stubEnv('AWS_ACCESS_KEY_ID', undefined);
      vi.stubEnv('AWS_SECRET_ACCESS_KEY', undefined);
      vi.stubEnv('AWS_SHARED_CREDENTIALS_FILE', credentialsFile);
      mockDescribeAddonVersions(
        { addonName: 'vpc-cni-not-exist' },
        { addons: [] },
        'us-east-1',
        'profile-access-key-id',
      );

      const res = await getPkgReleases({
        datasource,
        packageName: '{"addonName":"vpc-cni-not-exist", "profile":"paradox"}',
      });

      expect(res).toBeNull();
    });

    it('prefers host rule credentials over the configured profile', async () => {
      hostRules.add({
        hostType: datasource,
        username: 'access-key-id',
        password: 'secret-access-key',
        token: 'session-token',
      });
      httpMock
        .scope('https://eks.us-east-1.amazonaws.com', {
          reqheaders: {
            ...awsSignedRequestHeaders('eks', 'us-east-1', 'access-key-id'),
            'x-amz-security-token': 'session-token',
          },
        })
        .get('/addons/supported-versions')
        .query({ addonName: 'host-rule-credentials', maxResults: '1' })
        .reply(200, { addons: [] }, { 'content-type': 'application/json' });

      const awsEksAddonDatasource = new AwsEKSAddonDataSource();
      const res = await awsEksAddonDatasource.getReleases({
        packageName:
          '{"addonName":"host-rule-credentials","profile":"ignored-profile"}',
      });

      expect(res).toEqual({ releases: [] });
    });

    it('with addon and region', async () => {
      mockDescribeAddonVersions(
        { addonName: 'vpc-cni-not-exist' },
        { addons: [] },
        'usa',
      );

      const res = await getPkgReleases({
        datasource,
        packageName: '{"addonName":"vpc-cni-not-exist", "region":"usa"}',
      });

      expect(res).toBeNull();
    });

    it('uses the endpoint of the China partition', async () => {
      httpMock
        .scope('https://eks.cn-north-1.amazonaws.com.cn', {
          reqheaders: awsSignedRequestHeaders('eks', 'cn-north-1'),
        })
        .get('/addons/supported-versions')
        .query({ addonName: 'vpc-cni', maxResults: '1' })
        .reply(
          200,
          { addons: [addonInfo] },
          { 'content-type': 'application/json' },
        );

      const res = await getPkgReleases({
        datasource,
        packageName: '{"addonName":"vpc-cni","region":"cn-north-1"}',
      });

      expect(res).toEqual({
        releases: [
          {
            version: 'v1.18.1-eksbuild.1',
            compatibleWith: ['1.30'],
            default: false,
          },
          {
            version: 'v1.18.2-eksbuild.1',
            compatibleWith: ['1.30'],
            default: true,
          },
          {
            version: 'v1.19.0-eksbuild.1',
            compatibleWith: ['1.31', '1.30', '1.29'],
            default: true,
          },
        ],
      });
    });

    it('returns null for an AWS error response', async () => {
      httpMock
        .scope('https://eks.us-east-1.amazonaws.com', {
          reqheaders: awsSignedRequestHeaders('eks', 'us-east-1'),
        })
        .get('/addons/supported-versions')
        .query({ addonName: 'forbidden', maxResults: '1' })
        .reply(
          403,
          {
            message:
              'User: arn:aws:iam::123456789012:user/renovate is not authorized to perform: eks:DescribeAddonVersions',
          },
          {
            'content-type': 'application/json',
            'x-amzn-errortype': 'AccessDeniedException',
          },
        );

      const res = await getPkgReleases({
        datasource,
        packageName: '{"addonName":"forbidden"}',
      });

      expect(res).toBeNull();
    });

    it('with addonName and default only config', async () => {
      mockDescribeAddonVersions(
        { addonName: 'vpc-cni-default' },
        { addons: [addonInfo] },
      );

      const res = await getPkgReleases({
        datasource,
        packageName: '{"addonName":"vpc-cni-default", "default":true}',
      });

      expect(res).toEqual({
        releases: [
          {
            version: 'v1.18.2-eksbuild.1',
            compatibleWith: ['1.30'],
            default: true,
          },
          {
            version: 'v1.19.0-eksbuild.1',
            compatibleWith: ['1.31', '1.30', '1.29'],
            default: true,
          },
        ],
      });
    });

    it('with matched addon to return all versions of the addon', async () => {
      const vpcCniAddonInfo = {
        addonName: 'vpc-cni',
        type: 'networking',
        addonVersions: [
          {
            addonVersion: 'v1.18.1-eksbuild.1',
            architecture: ['amd64', 'arm64'],
            compatibilities: [
              {
                clusterVersion: '1.30',
                platformVersions: ['*'],
                defaultVersion: false,
              },
            ],
            requiresConfiguration: false,
          },
          {
            addonVersion: 'v1.18.2-eksbuild.1',
            architecture: ['amd64', 'arm64'],
            compatibilities: [
              {
                clusterVersion: '1.30',
                platformVersions: ['*'],
                defaultVersion: false,
              },
            ],
            requiresConfiguration: false,
          },
          // a bad addonVersion that's missing the basic fields.
          {},
        ],
        publisher: 'eks',
        owner: 'aws',
      };
      mockDescribeAddonVersions(
        { kubernetesVersion: '1.30', addonName: 'vpc-cni' },
        { addons: [vpcCniAddonInfo] },
        'mars-east-1',
      );

      const res = await getPkgReleases({
        datasource,
        packageName:
          '{"kubernetesVersion":"1.30","addonName":"vpc-cni","region":"mars-east-1"}',
      });

      expect(res).toEqual({
        releases: [
          {
            version: 'v1.18.1-eksbuild.1',
            compatibleWith: ['1.30'],
            default: false,
          },
          {
            version: 'v1.18.2-eksbuild.1',
            compatibleWith: ['1.30'],
            default: false,
          },
        ],
      });
    });
  });
});
