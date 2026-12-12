export type AwsHeaderMatcher = string | ((value: string | null) => boolean);

/**
 * Pins the AWS environment of requests to AWS APIs: the default credential provider chain resolves the access key ID `env-access-key-id` from the environment, no shared AWS config file exists, and the signing time is 2026-01-02T03:04:05Z.
 */
export function mockAwsEnvironment(): void {
  vi.useFakeTimers({
    toFake: ['Date'],
    now: new Date('2026-01-02T03:04:05.000Z'),
  });
  vi.stubEnv('AWS_ACCESS_KEY_ID', 'env-access-key-id');
  vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'env-secret-access-key');
  vi.stubEnv('AWS_SESSION_TOKEN', undefined);
  vi.stubEnv('AWS_REGION', undefined);
  vi.stubEnv('AWS_PROFILE', undefined);
  vi.stubEnv('AWS_EC2_METADATA_DISABLED', 'true');
  vi.stubEnv('AWS_CONFIG_FILE', '/non-existing/aws/config');
  vi.stubEnv('AWS_SHARED_CREDENTIALS_FILE', '/non-existing/aws/credentials');
}

/**
 * Returns the request header matchers of a request which is signed with AWS Signature Version 4 at the time pinned by {@link mockAwsEnvironment}.
 */
export function awsSignedRequestHeaders(
  service: string,
  region: string,
  accessKeyId = 'env-access-key-id',
): Record<string, AwsHeaderMatcher> {
  const prefix = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/20260102/${region}/${service}/aws4_request, SignedHeaders=`;
  return {
    authorization: (value) =>
      !!value?.startsWith(prefix) &&
      /^[a-z0-9;-]+, Signature=[0-9a-f]{64}$/.test(value.slice(prefix.length)),
    'x-amz-date': '20260102T030405Z',
  };
}
