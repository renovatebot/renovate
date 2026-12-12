import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import {
  NODE_REGION_CONFIG_FILE_OPTIONS,
  NODE_REGION_CONFIG_OPTIONS,
  loadConfig,
  resolveRegionConfig,
} from '@smithy/core/config';
import aws4 from 'aws4';
import { XmlDocument } from 'xmldoc';
import type { ZodType, z } from 'zod/v4';
import type { HostRule } from '../../types/index.ts';
import type { Http } from '../http/index.ts';
import { coerceObject } from '../object.ts';
import { regEx } from '../regex.ts';
import { Json } from '../schema-utils/index.ts';

export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

export type AwsCredentialsProvider = () => Promise<AwsCredentials>;

export interface AwsService {
  /** The service name of the signature, e.g. `ec2` */
  signingName: string;

  /** The first labels of the endpoint host name, e.g. `api.ecr` */
  endpointPrefix: string;

  /** Resolved like the AWS SDK does, from `AWS_REGION` or the shared AWS config files, when absent */
  region?: string;

  credentials: AwsCredentialsProvider;
}

export interface AwsQueryFilter {
  Name: string;
  Values: string[];
}

interface AwsRequest {
  method: 'GET' | 'POST';
  path: string;
  headers: Record<string, string>;
  body?: string;
}

interface SignedAwsRequest {
  url: string;
  headers: Record<string, string>;
}

// the DNS suffixes of the AWS partitions other than `aws` and `aws-us-gov`, which both use `amazonaws.com`
const partitionDnsSuffixes: [RegExp, string][] = [
  [regEx(/^cn-\w+-\d+$/), 'amazonaws.com.cn'],
  [regEx(/^eusc-de-\w+-\d+$/), 'amazonaws.eu'],
  [regEx(/^us-iso-\w+-\d+$/), 'c2s.ic.gov'],
  [regEx(/^us-isob-\w+-\d+$/), 'sc2s.sgov.gov'],
  [regEx(/^eu-isoe-\w+-\d+$/), 'cloud.adc-e.uk'],
  [regEx(/^us-isof-\w+-\d+$/), 'csp.hci.ic.gov'],
];

/**
 * Returns the credentials of the host rule when it has an access key ID and a secret access key, otherwise the AWS SDK default credential provider chain for `profile`.
 */
export function getAwsCredentialsProvider(
  {
    username,
    password,
    token,
  }: Pick<HostRule, 'username' | 'password' | 'token'>,
  profile?: string,
): AwsCredentialsProvider {
  if (username && password) {
    const credentials: AwsCredentials = {
      accessKeyId: username,
      secretAccessKey: password,
      sessionToken: token,
    };
    return () => Promise.resolve(credentials);
  }

  return fromNodeProviderChain({ profile });
}

function resolveRegion(region: string | undefined): Promise<string> {
  const config = resolveRegionConfig({
    region:
      region ??
      loadConfig(NODE_REGION_CONFIG_OPTIONS, NODE_REGION_CONFIG_FILE_OPTIONS),
    useFipsEndpoint: false,
  });
  return config.region();
}

function getDnsSuffix(region: string): string {
  const partition = partitionDnsSuffixes.find(([regionRegex]) =>
    regionRegex.test(region),
  );
  return partition?.[1] ?? 'amazonaws.com';
}

async function signRequest(
  service: AwsService,
  { method, path, headers, body }: AwsRequest,
): Promise<SignedAwsRequest> {
  const region = await resolveRegion(service.region);
  const credentials = await service.credentials();
  const host = `${service.endpointPrefix}.${region}.${getDnsSuffix(region)}`;
  const signed = aws4.sign(
    {
      host,
      method,
      path,
      headers: { ...headers },
      body,
      service: service.signingName,
      region,
    },
    credentials,
  );

  // `Http` only keeps an `authorization` header which is spelled in lower case
  const signedHeaders: Record<string, string> = {};
  for (const [name, value] of Object.entries(coerceObject(signed.headers))) {
    signedHeaders[name.toLowerCase()] = String(value);
  }
  return { url: `https://${host}${path}`, headers: signedHeaders };
}

/**
 * Returns the parameters of the `filters` in the AWS Query protocol, e.g. `Filter.1.Name` and `Filter.1.Value.1` for the prefixes `Filter` and `Value`.
 */
export function getAwsQueryFilterParameters(
  filters: AwsQueryFilter[],
  filterPrefix: string,
  valuePrefix: string,
): Record<string, string> {
  const parameters: Record<string, string> = {};
  for (const [filterIndex, { Name, Values }] of filters.entries()) {
    const filterKey = `${filterPrefix}.${filterIndex + 1}`;
    parameters[`${filterKey}.Name`] = Name;
    for (const [valueIndex, value] of Values.entries()) {
      parameters[`${filterKey}.${valuePrefix}.${valueIndex + 1}`] = value;
    }
  }
  return parameters;
}

/**
 * Sends a signed request in the AWS Query protocol, as used by EC2 and RDS, and returns the XML response.
 */
export async function sendAwsQueryRequest(
  http: Http,
  service: AwsService,
  action: string,
  version: string,
  parameters: Record<string, string>,
): Promise<XmlDocument> {
  const body = new URLSearchParams({
    Action: action,
    Version: version,
    ...parameters,
  }).toString();
  const { url, headers } = await signRequest(service, {
    method: 'POST',
    path: '/',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const response = await http.postText(url, { headers, body });
  return new XmlDocument(response.body);
}

/**
 * Sends a signed request in the AWS JSON 1.1 protocol, as used by ECR, and returns the response validated by `schema`.
 */
export async function sendAwsJsonRequest<Schema extends ZodType>(
  http: Http,
  service: AwsService,
  target: string,
  payload: Record<string, unknown>,
  schema: Schema,
): Promise<z.infer<Schema>> {
  const body = JSON.stringify(payload);
  const { url, headers } = await signRequest(service, {
    method: 'POST',
    path: '/',
    headers: {
      'Content-Type': 'application/x-amz-json-1.1',
      'X-Amz-Target': target,
    },
    body,
  });
  const response = await http.postText(url, { headers, body });
  return Json.pipe(schema).parse(response.body);
}

/**
 * Sends a signed `GET` request in the AWS REST JSON protocol, as used by EKS, and returns the response validated by `schema`.
 */
export async function sendAwsRestJsonGetRequest<Schema extends ZodType>(
  http: Http,
  service: AwsService,
  path: string,
  query: URLSearchParams,
  schema: Schema,
): Promise<z.infer<Schema>> {
  const { url, headers } = await signRequest(service, {
    method: 'GET',
    path: `${path}?${query.toString()}`,
    headers: {},
  });
  const response = await http.getJson(url, { headers }, schema);
  return response.body;
}
