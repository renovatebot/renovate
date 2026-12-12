import { codeBlock } from 'common-tags';
import fs from 'fs-extra';
import type { DirectoryResult } from 'tmp-promise';
import { dir as tmpDir } from 'tmp-promise';
import upath from 'upath';
import type { AwsHeaderMatcher } from '~test/aws.ts';
import { awsSignedRequestHeaders, mockAwsEnvironment } from '~test/aws.ts';
import * as httpMock from '~test/http-mock.ts';
import { getPkgReleases } from '../index.ts';
import { AwsRdsDatasource } from './index.ts';

const datasource = AwsRdsDatasource.id;

const mysqlFilter = '[{"Name":"engine","Values":["mysql"]}]';

const mysqlFilterBody = {
  Action: 'DescribeDBEngineVersions',
  Version: '2014-10-31',
  'Filters.Filter.1.Name': 'engine',
  'Filters.Filter.1.Values.Value.1': 'mysql',
};

const version1 = codeBlock`
  <DBEngineVersion>
    <Engine>mysql</Engine>
    <EngineVersion>8.0.26</EngineVersion>
    <DBParameterGroupFamily>mysql8.0</DBParameterGroupFamily>
    <DBEngineDescription>MySQL Community Edition</DBEngineDescription>
    <DBEngineVersionDescription>MySQL 8.0.26</DBEngineVersionDescription>
    <ValidUpgradeTarget>
      <UpgradeTarget>
        <Engine>mysql</Engine>
        <EngineVersion>8.0.27</EngineVersion>
        <Description>MySQL 8.0.27</Description>
        <AutoUpgrade>false</AutoUpgrade>
        <IsMajorVersionUpgrade>false</IsMajorVersionUpgrade>
      </UpgradeTarget>
      <UpgradeTarget>
        <Engine>mysql</Engine>
        <EngineVersion>8.0.28</EngineVersion>
        <Description>MySQL 8.0.28</Description>
        <AutoUpgrade>false</AutoUpgrade>
        <IsMajorVersionUpgrade>false</IsMajorVersionUpgrade>
      </UpgradeTarget>
    </ValidUpgradeTarget>
    <ExportableLogTypes>
      <member>audit</member>
      <member>error</member>
    </ExportableLogTypes>
    <SupportsLogExportsToCloudwatchLogs>true</SupportsLogExportsToCloudwatchLogs>
    <SupportsReadReplica>true</SupportsReadReplica>
    <Status>available</Status>
    <MajorEngineVersion>8.0</MajorEngineVersion>
  </DBEngineVersion>
`;

const version2 = codeBlock`
  <DBEngineVersion>
    <Engine>mysql</Engine>
    <EngineVersion>8.0.27</EngineVersion>
    <DBParameterGroupFamily>mysql8.0</DBParameterGroupFamily>
    <ValidUpgradeTarget>
      <UpgradeTarget>
        <Engine>mysql</Engine>
        <EngineVersion>8.0.28</EngineVersion>
      </UpgradeTarget>
    </ValidUpgradeTarget>
    <Status>deprecated</Status>
    <MajorEngineVersion>8.0</MajorEngineVersion>
  </DBEngineVersion>
`;

const version3 = codeBlock`
  <DBEngineVersion>
    <Engine>mysql</Engine>
    <EngineVersion>8.0.28</EngineVersion>
    <DBParameterGroupFamily>mysql8.0</DBParameterGroupFamily>
    <ValidUpgradeTarget/>
    <Status>available</Status>
    <MajorEngineVersion>8.0</MajorEngineVersion>
  </DBEngineVersion>
`;

function describeResponse(...versions: string[]): string {
  return codeBlock`
    <DescribeDBEngineVersionsResponse xmlns="http://rds.amazonaws.com/doc/2014-10-31/">
      <DescribeDBEngineVersionsResult>
        <DBEngineVersions>
          ${versions.join('\n')}
        </DBEngineVersions>
      </DescribeDBEngineVersionsResult>
      <ResponseMetadata>
        <RequestId>0b2c6f6e-1b0e-4c58-8d1a-2f6c5a9e2d11</RequestId>
      </ResponseMetadata>
    </DescribeDBEngineVersionsResponse>
  `;
}

function signedRequestHeaders(
  region: string,
  accessKeyId?: string,
): Record<string, AwsHeaderMatcher> {
  return {
    ...awsSignedRequestHeaders('rds', region, accessKeyId),
    'content-type': 'application/x-www-form-urlencoded',
  };
}

describe('modules/datasource/aws-rds/index', () => {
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
    it('without returned versions', async () => {
      httpMock
        .scope('https://rds.us-east-1.amazonaws.com', {
          reqheaders: signedRequestHeaders('us-east-1'),
          badheaders: ['x-amz-security-token'],
        })
        .post('/', mysqlFilterBody)
        .reply(200, describeResponse(), { 'content-type': 'text/xml' });

      const res = await getPkgReleases({
        datasource,
        packageName: mysqlFilter,
      });

      expect(res).toBeNull();
    });

    it('with one deprecated version', async () => {
      httpMock
        .scope('https://rds.us-east-1.amazonaws.com', {
          reqheaders: signedRequestHeaders('us-east-1'),
        })
        .post('/', mysqlFilterBody)
        .reply(200, describeResponse(version2), { 'content-type': 'text/xml' });

      const res = await getPkgReleases({
        datasource,
        packageName: mysqlFilter,
      });

      expect(res).toEqual({
        releases: [
          {
            isDeprecated: true,
            version: '8.0.27',
          },
        ],
      });
    });

    it('with 3 matching versions', async () => {
      const versionWithoutEngineVersion = codeBlock`
        <DBEngineVersion>
          <Engine>mysql</Engine>
          <Status>available</Status>
        </DBEngineVersion>
      `;
      httpMock
        .scope('https://rds.us-east-1.amazonaws.com', {
          reqheaders: signedRequestHeaders('us-east-1'),
        })
        .post('/', mysqlFilterBody)
        .reply(
          200,
          describeResponse(
            version1,
            version2,
            versionWithoutEngineVersion,
            version3,
          ),
          { 'content-type': 'text/xml' },
        );

      const res = await getPkgReleases({
        datasource,
        packageName: mysqlFilter,
      });

      expect(res).toEqual({
        releases: [
          {
            isDeprecated: false,
            version: '8.0.26',
          },
          {
            isDeprecated: true,
            version: '8.0.27',
          },
          {
            isDeprecated: false,
            version: '8.0.28',
          },
        ],
      });
    });

    it('serializes multiple filters with multiple values', async () => {
      httpMock
        .scope('https://rds.us-east-1.amazonaws.com', {
          reqheaders: signedRequestHeaders('us-east-1'),
        })
        .post('/', {
          Action: 'DescribeDBEngineVersions',
          Version: '2014-10-31',
          'Filters.Filter.1.Name': 'engine',
          'Filters.Filter.1.Values.Value.1': 'mysql',
          'Filters.Filter.1.Values.Value.2': 'aurora-mysql',
          'Filters.Filter.2.Name': 'engine-version',
          'Filters.Filter.2.Values.Value.1': '8.0',
        })
        .reply(200, describeResponse(version1), { 'content-type': 'text/xml' });

      const res = await getPkgReleases({
        datasource,
        packageName:
          '[{"Name":"engine","Values":["mysql","aurora-mysql"]},{"Name":"engine-version","Values":["8.0"]}]',
      });

      expect(res).toEqual({
        releases: [
          {
            isDeprecated: false,
            version: '8.0.26',
          },
        ],
      });
    });

    it('returns null for an AWS error response', async () => {
      httpMock
        .scope('https://rds.us-east-1.amazonaws.com', {
          reqheaders: signedRequestHeaders('us-east-1'),
        })
        .post('/', mysqlFilterBody)
        .reply(
          400,
          codeBlock`
            <ErrorResponse xmlns="http://rds.amazonaws.com/doc/2014-10-31/">
              <Error>
                <Type>Sender</Type>
                <Code>InvalidParameterValue</Code>
                <Message>Unrecognized engine name: mysql</Message>
              </Error>
              <RequestId>5e1d8a8e-9b3b-4c41-9d4e-0f7e0d2b6c31</RequestId>
            </ErrorResponse>
          `,
          { 'content-type': 'text/xml' },
        );

      const res = await getPkgReleases({
        datasource,
        packageName: mysqlFilter,
      });

      expect(res).toBeNull();
    });
  });

  describe('getReleases()', () => {
    it('sends the session token of the environment credentials', async () => {
      vi.stubEnv('AWS_SESSION_TOKEN', 'env-session-token');
      httpMock
        .scope('https://rds.us-east-1.amazonaws.com', {
          reqheaders: {
            ...signedRequestHeaders('us-east-1'),
            'x-amz-security-token': 'env-session-token',
          },
        })
        .post('/', mysqlFilterBody)
        .reply(200, describeResponse(version3), { 'content-type': 'text/xml' });

      const res = await new AwsRdsDatasource().getReleases({
        packageName: mysqlFilter,
      });

      expect(res).toEqual({
        releases: [
          {
            isDeprecated: false,
            version: '8.0.28',
          },
        ],
      });
    });

    it('uses the endpoint of the China partition', async () => {
      vi.stubEnv('AWS_REGION', 'cn-north-1');
      httpMock
        .scope('https://rds.cn-north-1.amazonaws.com.cn', {
          reqheaders: signedRequestHeaders('cn-north-1'),
        })
        .post('/', mysqlFilterBody)
        .reply(200, describeResponse(version3), { 'content-type': 'text/xml' });

      const res = await new AwsRdsDatasource().getReleases({
        packageName: mysqlFilter,
      });

      expect(res).toEqual({
        releases: [
          {
            isDeprecated: false,
            version: '8.0.28',
          },
        ],
      });
    });

    it('reads region and credentials of AWS_PROFILE from the shared files', async () => {
      const configFile = upath.join(configDir.path, 'config');
      const credentialsFile = upath.join(configDir.path, 'credentials');
      await fs.writeFile(
        configFile,
        codeBlock`
          [default]
          region = us-west-2

          [profile renovate]
          region = eu-central-1
        `,
      );
      await fs.writeFile(
        credentialsFile,
        codeBlock`
          [renovate]
          aws_access_key_id = profile-access-key-id
          aws_secret_access_key = profile-secret-access-key
        `,
      );
      vi.stubEnv('AWS_ACCESS_KEY_ID', undefined);
      vi.stubEnv('AWS_SECRET_ACCESS_KEY', undefined);
      vi.stubEnv('AWS_REGION', undefined);
      vi.stubEnv('AWS_PROFILE', 'renovate');
      vi.stubEnv('AWS_CONFIG_FILE', configFile);
      vi.stubEnv('AWS_SHARED_CREDENTIALS_FILE', credentialsFile);
      httpMock
        .scope('https://rds.eu-central-1.amazonaws.com', {
          reqheaders: signedRequestHeaders(
            'eu-central-1',
            'profile-access-key-id',
          ),
        })
        .post('/', mysqlFilterBody)
        .reply(200, describeResponse(version3), { 'content-type': 'text/xml' });

      const res = await new AwsRdsDatasource().getReleases({
        packageName: mysqlFilter,
      });

      expect(res).toEqual({
        releases: [
          {
            isDeprecated: false,
            version: '8.0.28',
          },
        ],
      });
    });

    it('fails without a region', async () => {
      vi.stubEnv('AWS_REGION', undefined);

      await expect(
        new AwsRdsDatasource().getReleases({ packageName: mysqlFilter }),
      ).rejects.toThrow('Region is missing');
    });
  });
});
