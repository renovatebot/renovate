import { codeBlock } from 'common-tags';
import fs from 'fs-extra';
import type { DirectoryResult } from 'tmp-promise';
import { dir as tmpDir } from 'tmp-promise';
import upath from 'upath';
import type { AwsHeaderMatcher } from '~test/aws.ts';
import { awsSignedRequestHeaders, mockAwsEnvironment } from '~test/aws.ts';
import * as httpMock from '~test/http-mock.ts';
import * as hostRules from '../../../util/host-rules.ts';
import { getDigest, getPkgReleases } from '../index.ts';
import { AwsMachineImageDatasource } from './index.ts';

const datasource = AwsMachineImageDatasource.id;

/**
 * Test data for the EC2 `DescribeImages` responses, image1 to image3 from
 * oldest to newest image
 */
const image1 = {
  ImageId: 'ami-02ce3d9008cab69cb',
  Name: 'amazon-eks-node-1.21-v20210813',
  CreationDate: '2021-08-13T17:47:12.000Z',
};

const image2 = {
  ImageId: 'ami-020d418c09883b165',
  Name: 'amazon-eks-node-1.21-v20210826',
  CreationDate: '2021-08-26T19:31:41.000Z',
  DeprecationTime: '2021-08-14T17:47:12.000Z',
};

const image3 = {
  ImageId: 'ami-05f83986b0fe58ada',
  Name: 'amazon-eks-node-1.21-v20210914',
  CreationDate: '2021-09-14T22:00:24.000Z',
};

interface TestImage {
  ImageId: string;
  Name?: string;
  CreationDate: string;
  DeprecationTime?: string;
}

function imageItem(image: TestImage): string {
  const name = image.Name ? `<name>${image.Name}</name>` : '';
  const deprecationTime = image.DeprecationTime
    ? `<deprecationTime>${image.DeprecationTime}</deprecationTime>`
    : '';
  return codeBlock`
    <item>
      <imageId>${image.ImageId}</imageId>
      <imageLocation>amazon/${image.Name ?? 'unnamed'}</imageLocation>
      <imageState>available</imageState>
      <imageOwnerId>602401143452</imageOwnerId>
      <creationDate>${image.CreationDate}</creationDate>
      <isPublic>true</isPublic>
      <architecture>x86_64</architecture>
      <imageType>machine</imageType>
      <platformDetails>Linux/UNIX</platformDetails>
      <usageOperation>RunInstances</usageOperation>
      <imageOwnerAlias>amazon</imageOwnerAlias>
      ${name}
      <description>EKS Kubernetes Worker AMI with AmazonLinux2 image, (k8s: 1.21.2, docker: 19.03.13ce-1.amzn2, containerd: 1.4.6-2.amzn2)</description>
      <rootDeviceType>ebs</rootDeviceType>
      <rootDeviceName>/dev/xvda</rootDeviceName>
      <blockDeviceMapping>
        <item>
          <deviceName>/dev/xvda</deviceName>
          <ebs>
            <snapshotId>snap-0546beb61976e8017</snapshotId>
            <volumeSize>20</volumeSize>
            <deleteOnTermination>true</deleteOnTermination>
            <volumeType>gp2</volumeType>
            <encrypted>false</encrypted>
          </ebs>
        </item>
      </blockDeviceMapping>
      <virtualizationType>hvm</virtualizationType>
      <hypervisor>xen</hypervisor>
      <enaSupport>true</enaSupport>
      <sriovNetSupport>simple</sriovNetSupport>
      ${deprecationTime}
    </item>
  `;
}

function describeImagesResponse(...images: TestImage[]): string {
  return codeBlock`
    <?xml version="1.0" encoding="UTF-8"?>
    <DescribeImagesResponse xmlns="http://ec2.amazonaws.com/doc/2016-11-15/">
      <requestId>59dbff89-35bd-4eac-99ed-be587EXAMPLE</requestId>
      <imagesSet>
        ${images.map(imageItem).join('\n')}
      </imagesSet>
    </DescribeImagesResponse>
  `;
}

function signedRequestHeaders(
  region: string,
  accessKeyId?: string,
): Record<string, AwsHeaderMatcher> {
  return {
    ...awsSignedRequestHeaders('ec2', region, accessKeyId),
    'content-type': 'application/x-www-form-urlencoded',
  };
}

function describeImagesBody(
  ...filters: [string, ...string[]][]
): Record<string, string> {
  const body: Record<string, string> = {
    Action: 'DescribeImages',
    Version: '2016-11-15',
  };
  for (const [filterIndex, [name, ...values]] of filters.entries()) {
    body[`Filter.${filterIndex + 1}.Name`] = name;
    for (const [valueIndex, value] of values.entries()) {
      body[`Filter.${filterIndex + 1}.Value.${valueIndex + 1}`] = value;
    }
  }
  return body;
}

function mockDescribeImages(
  name: string,
  ...images: TestImage[]
): httpMock.Scope {
  return httpMock
    .scope('https://ec2.us-east-1.amazonaws.com', {
      reqheaders: signedRequestHeaders('us-east-1'),
      badheaders: ['x-amz-security-token'],
    })
    .post('/', describeImagesBody(['owner-id', '602401143452'], ['name', name]))
    .reply(200, describeImagesResponse(...images), {
      'content-type': 'text/xml;charset=UTF-8',
    });
}

function packageName(name: string): string {
  return JSON.stringify([
    { Name: 'owner-id', Values: ['602401143452'] },
    { Name: 'name', Values: [name] },
  ]);
}

interface ImageFields {
  ImageId?: string;
  Name?: string;
  CreationDate?: string;
  DeprecationTime?: string;
}

function pickImageFields({
  ImageId,
  Name,
  CreationDate,
  DeprecationTime,
}: ImageFields): ImageFields {
  return { ImageId, Name, CreationDate, DeprecationTime };
}

describe('modules/datasource/aws-machine-image/index', () => {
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

  describe('getSortedAwsMachineImages()', () => {
    it('with 3 returned images', async () => {
      mockDescribeImages('3images', image3, image1, image2);
      const ec2DataSource = new AwsMachineImageDatasource();

      const res = await ec2DataSource.getSortedAwsMachineImages(
        packageName('3images'),
      );

      expect(res.map(pickImageFields)).toEqual([image1, image2, image3]);
    });

    it('with 1 returned image', async () => {
      mockDescribeImages('1image', image3);
      const ec2DataSource = new AwsMachineImageDatasource();

      const res = await ec2DataSource.getSortedAwsMachineImages(
        packageName('1image'),
      );

      expect(res.map(pickImageFields)).toEqual([image3]);
    });

    it('without returned images', async () => {
      mockDescribeImages('noimage');
      const ec2DataSource = new AwsMachineImageDatasource();

      const res = await ec2DataSource.getSortedAwsMachineImages(
        packageName('noimage'),
      );

      expect(res).toEqual([]);
    });

    it('serializes filters with multiple values and no filters at all', async () => {
      httpMock
        .scope('https://ec2.us-east-1.amazonaws.com', {
          reqheaders: signedRequestHeaders('us-east-1'),
        })
        .post(
          '/',
          describeImagesBody(
            ['owner-id', '602401143452', '137112412989'],
            ['name', 'amazon-eks-node-1.21-*', 'al2023-ami-*'],
            ['tag:team', 'a&b=c (d) *'],
          ),
        )
        .reply(200, describeImagesResponse(image1), {
          'content-type': 'text/xml;charset=UTF-8',
        })
        .post('/', describeImagesBody())
        .reply(200, describeImagesResponse(image2), {
          'content-type': 'text/xml;charset=UTF-8',
        });
      const ec2DataSource = new AwsMachineImageDatasource();

      const filtered = await ec2DataSource.getSortedAwsMachineImages(
        JSON.stringify([
          { Name: 'owner-id', Values: ['602401143452', '137112412989'] },
          { Name: 'name', Values: ['amazon-eks-node-1.21-*', 'al2023-ami-*'] },
          { Name: 'tag:team', Values: ['a&b=c (d) *'] },
        ]),
      );
      const unfiltered = await ec2DataSource.getSortedAwsMachineImages(
        '[{"region":"us-east-1"}]',
      );

      expect(filtered.map(pickImageFields)).toEqual([image1]);
      expect(unfiltered.map(pickImageFields)).toEqual([image2]);
    });

    it('prefers host rule credentials over the configured profile', async () => {
      hostRules.add({
        hostType: datasource,
        username: 'access-key-id',
        password: 'secret-access-key',
        token: 'session-token',
      });
      httpMock
        .scope('https://ec2.us-east-1.amazonaws.com', {
          reqheaders: {
            ...signedRequestHeaders('us-east-1', 'access-key-id'),
            'x-amz-security-token': 'session-token',
          },
        })
        .post('/', describeImagesBody(['name', 'host-rule-credentials']))
        .reply(200, describeImagesResponse(image1), {
          'content-type': 'text/xml;charset=UTF-8',
        });
      const ec2DataSource = new AwsMachineImageDatasource();

      const res = await ec2DataSource.getSortedAwsMachineImages(
        '[{"Name":"name","Values":["host-rule-credentials"]},{"profile":"ignored-profile"}]',
      );

      expect(res.map(pickImageFields)).toEqual([image1]);
    });

    it('uses the credentials of the configured profile and the configured region', async () => {
      const credentialsFile = upath.join(configDir.path, 'credentials');
      await fs.writeFile(
        credentialsFile,
        codeBlock`
          [test-profile]
          aws_access_key_id = profile-access-key-id
          aws_secret_access_key = profile-secret-access-key
          aws_session_token = profile-session-token
        `,
      );
      vi.stubEnv('AWS_ACCESS_KEY_ID', undefined);
      vi.stubEnv('AWS_SECRET_ACCESS_KEY', undefined);
      vi.stubEnv('AWS_SHARED_CREDENTIALS_FILE', credentialsFile);
      httpMock
        .scope('https://ec2.eu-central-1.amazonaws.com', {
          reqheaders: {
            ...signedRequestHeaders('eu-central-1', 'profile-access-key-id'),
            'x-amz-security-token': 'profile-session-token',
          },
        })
        .post('/', describeImagesBody(['name', 'profile-credentials']))
        .reply(200, describeImagesResponse(image1), {
          'content-type': 'text/xml;charset=UTF-8',
        });
      const ec2DataSource = new AwsMachineImageDatasource();

      const res = await ec2DataSource.getSortedAwsMachineImages(
        '[{"Name":"name","Values":["profile-credentials"]},{"profile":"test-profile","region":"eu-central-1"}]',
      );

      expect(res.map(pickImageFields)).toEqual([image1]);
    });

    it('reads the region from the shared config file', async () => {
      const configFile = upath.join(configDir.path, 'config');
      await fs.writeFile(
        configFile,
        codeBlock`
          [default]
          region = ap-southeast-2
        `,
      );
      vi.stubEnv('AWS_REGION', undefined);
      vi.stubEnv('AWS_CONFIG_FILE', configFile);
      httpMock
        .scope('https://ec2.ap-southeast-2.amazonaws.com', {
          reqheaders: signedRequestHeaders('ap-southeast-2'),
        })
        .post('/', describeImagesBody(['name', 'config-region']))
        .reply(200, describeImagesResponse(image1), {
          'content-type': 'text/xml;charset=UTF-8',
        });
      const ec2DataSource = new AwsMachineImageDatasource();

      const res = await ec2DataSource.getSortedAwsMachineImages(
        '[{"Name":"name","Values":["config-region"]}]',
      );

      expect(res.map(pickImageFields)).toEqual([image1]);
    });

    it('uses the endpoint of the China partition', async () => {
      httpMock
        .scope('https://ec2.cn-northwest-1.amazonaws.com.cn', {
          reqheaders: signedRequestHeaders('cn-northwest-1'),
        })
        .post('/', describeImagesBody(['name', 'china']))
        .reply(200, describeImagesResponse(image1), {
          'content-type': 'text/xml;charset=UTF-8',
        });
      const ec2DataSource = new AwsMachineImageDatasource();

      const res = await ec2DataSource.getSortedAwsMachineImages(
        '[{"Name":"name","Values":["china"]},{"region":"cn-northwest-1"}]',
      );

      expect(res.map(pickImageFields)).toEqual([image1]);
    });

    it('rejects a region which is not a valid host label', async () => {
      const ec2DataSource = new AwsMachineImageDatasource();

      await expect(
        ec2DataSource.getSortedAwsMachineImages(
          '[{"Name":"name","Values":["invalid-region"]},{"region":"attacker.example.com/"}]',
        ),
      ).rejects.toThrow(
        'Region not accepted: region="attacker.example.com/" is not a valid hostname component.',
      );
    });

    it('rejects an AWS error response', async () => {
      httpMock
        .scope('https://ec2.us-east-1.amazonaws.com', {
          reqheaders: signedRequestHeaders('us-east-1'),
        })
        .post('/', describeImagesBody(['name', 'error']))
        .reply(
          401,
          codeBlock`
            <?xml version="1.0" encoding="UTF-8"?>
            <Response>
              <Errors>
                <Error>
                  <Code>AuthFailure</Code>
                  <Message>AWS was not able to validate the provided access credentials</Message>
                </Error>
              </Errors>
              <RequestID>5e4b3e6c-7a7b-4c2b-9d7e-1f0d2a9c8b71</RequestID>
            </Response>
          `,
          { 'content-type': 'text/xml;charset=UTF-8' },
        );

      const res = await getPkgReleases({
        datasource,
        packageName: '[{"Name":"name","Values":["error"]}]',
      });

      expect(res).toBeNull();
    });
  });

  describe('getDigest()', () => {
    it('without newValue, without returned images to be null', async () => {
      mockDescribeImages('digest-none');

      const res = await getDigest({
        datasource,
        packageName: packageName('digest-none'),
      });

      expect(res).toBeNull();
    });

    it('without newValue, with one matching image to return that image', async () => {
      mockDescribeImages('digest-one', image3);

      const res = await getDigest({
        datasource,
        packageName: packageName('digest-one'),
      });

      expect(res).toBe(image3.Name);
    });

    it('without newValue, with newest image missing a name to be null', async () => {
      mockDescribeImages('digest-unnamed', image1, {
        ImageId: image3.ImageId,
        CreationDate: image3.CreationDate,
      });

      const res = await getDigest({
        datasource,
        packageName: packageName('digest-unnamed'),
      });

      expect(res).toBeNull();
    });

    it('without newValue, with 3 matching image to return the newest image', async () => {
      mockDescribeImages('digest-three', image3, image1, image2);

      const res = await getDigest({
        datasource,
        packageName: packageName('digest-three'),
      });

      expect(res).toBe(image3.Name);
    });

    it('with matching newValue, with 3 matching image to return the matching image', async () => {
      mockDescribeImages('digest-match', image3, image1, image2);

      const res = await getDigest(
        {
          datasource,
          packageName: packageName('digest-match'),
        },
        image1.ImageId,
      );

      expect(res).toBe(image1.Name);
    });

    it('with not matching newValue, with 3 matching images to return the matching image', async () => {
      mockDescribeImages('digest-mismatch', image3, image1, image2);

      const res = await getDigest(
        {
          datasource,
          packageName: packageName('digest-mismatch'),
        },
        'will never match',
      );

      expect(res).toBeNull();
    });
  });

  describe('getPkgReleases()', () => {
    it('without returned images to be null', async () => {
      mockDescribeImages('releases-none');

      const res = await getPkgReleases({
        datasource,
        packageName: packageName('releases-none'),
      });

      expect(res).toBeNull();
    });

    it('with one matching image to return that image', async () => {
      mockDescribeImages('releases-one', image3);

      const res = await getPkgReleases({
        datasource,
        packageName: packageName('releases-one'),
      });

      expect(res).toEqual({
        releases: [
          {
            isDeprecated: false,
            newDigest: image3.Name,
            releaseTimestamp: image3.CreationDate,
            version: image3.ImageId,
          },
        ],
      });
    });

    it('with one deprecated matching image to return that image', async () => {
      mockDescribeImages('releases-deprecated', image2);

      const res = await getPkgReleases({
        datasource,
        packageName: packageName('releases-deprecated'),
      });

      expect(res).toEqual({
        releases: [
          {
            isDeprecated: true,
            newDigest: image2.Name,
            releaseTimestamp: image2.CreationDate,
            version: image2.ImageId,
          },
        ],
      });
    });

    it('with 3 matching images returns all images as releases, not just the newest', async () => {
      mockDescribeImages('releases-three', image3, image1, image2);

      const res = await getPkgReleases({
        datasource,
        packageName: packageName('releases-three'),
      });

      expect(res).toEqual({
        releases: [
          {
            isDeprecated: false,
            newDigest: image1.Name,
            releaseTimestamp: image1.CreationDate,
            version: image1.ImageId,
          },
          {
            isDeprecated: true,
            newDigest: image2.Name,
            releaseTimestamp: image2.CreationDate,
            version: image2.ImageId,
          },
          {
            isDeprecated: false,
            newDigest: image3.Name,
            releaseTimestamp: image3.CreationDate,
            version: image3.ImageId,
          },
        ],
      });
    });
  });

  describe('loadConfig()', () => {
    const ec2DataSource = new AwsMachineImageDatasource();

    it('loads filters without aws config', () => {
      const res = ec2DataSource.loadConfig(
        '[{"Name":"testname","Values":["testvalue"]}]',
      );
      expect(res).toEqual([
        [
          {
            Name: 'testname',
            Values: ['testvalue'],
          },
        ],
        {},
      ]);
    });

    it('loads filters with multiple aws configs', () => {
      const res = ec2DataSource.loadConfig(
        '[{"Name":"testname","Values":["testvalue"]},{"region":"us-west-2"},{"profile":"test-profile"},{"region":"eu-central-1"}]',
      );
      expect(res).toEqual([
        [
          {
            Name: 'testname',
            Values: ['testvalue'],
          },
        ],
        {
          region: 'eu-central-1',
          profile: 'test-profile',
        },
      ]);
    });
  });
});
