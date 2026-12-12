import { z } from 'zod/v4';
import { logger } from '../../../logger/index.ts';
import type { HostRule } from '../../../types/index.ts';
import {
  getAwsCredentialsProvider,
  sendAwsJsonRequest,
} from '../../../util/aws/request.ts';
import type { HttpError } from '../../../util/http/index.ts';
import { Http } from '../../../util/http/index.ts';
import { isMethodNotAllowed } from '../../../util/http/status.ts';
import type { HttpResponse } from '../../../util/http/types.ts';
import { regEx } from '../../../util/regex.ts';
import { addSecretForSanitizing } from '../../../util/sanitize.ts';

export const ecrRegex = regEx(
  /\d+\.(?:dkr\.ecr|dkr-ecr)(?:-fips)?\.(?<region>[-a-z0-9]+)\.(?:amazonaws\.com|on\.aws|amazonaws\.com\.cn|on\.amazonwebservices\.com\.cn|amazonaws\.eu|on\.amazonwebservices\.eu|c2s\.ic\.gov|on\.aws\.ic\.gov|sc2s\.sgov\.gov|on\.aws\.scloud|scloud\.adc-e\.uk|on\.cloud-aws\.adc-e\.uk|csp\.hci\.ic\.gov|on\.aws\.hci\.ic\.gov|)/,
);
export const ecrPublicRegex = regEx(/public\.ecr\.aws|ecr-public\.aws\.com/);

// the fields of https://docs.aws.amazon.com/AmazonECR/latest/APIReference/API_GetAuthorizationToken.html#API_GetAuthorizationToken_ResponseSyntax which Renovate uses
const GetAuthorizationTokenResponse = z.object({
  authorizationData: z
    .array(z.object({ authorizationToken: z.string().optional() }))
    .optional(),
});

const http = new Http('docker');

export async function getECRAuthToken(
  region: string,
  opts: HostRule,
): Promise<string | null> {
  if (opts.username === `AWS` && opts.password) {
    logger.trace(
      `AWS user specified, encoding basic auth credentials for ECR registry`,
    );
    return Buffer.from(`AWS:${opts.password}`).toString('base64');
  }
  if (opts.username && opts.password) {
    logger.trace(
      `Using AWS accessKey to get Authorization token for ECR registry`,
    );
  }

  try {
    const data = await sendAwsJsonRequest(
      http,
      {
        signingName: 'ecr',
        endpointPrefix: 'api.ecr',
        region,
        credentials: getAwsCredentialsProvider(opts),
      },
      'AmazonEC2ContainerRegistry_V20150921.GetAuthorizationToken',
      {},
      GetAuthorizationTokenResponse,
    );
    const authorizationToken = data.authorizationData?.[0]?.authorizationToken;
    if (authorizationToken) {
      // sanitize token
      addSecretForSanitizing(authorizationToken);
      return authorizationToken;
    }
    logger.warn(
      'Could not extract authorizationToken from ECR getAuthorizationToken response',
    );
  } catch (err) {
    logger.trace({ err }, 'err');
    logger.warn('ECR getAuthorizationToken error');
  }
  return null;
}

// https://docs.aws.amazon.com/AmazonECR/latest/APIReference/API_DescribeRepositories.html#ECR-DescribeRepositories-request-maxResults
export function isECRMaxResultsResponse(resp: HttpResponse<unknown>): boolean {
  const body = resp.body as { errors?: { message?: string }[] } | undefined;
  return !!(
    isMethodNotAllowed(resp) &&
    resp.headers?.['docker-distribution-api-version'] &&
    body?.errors?.[0]?.message?.includes(
      'Member must have value less than or equal to 1000',
    )
  );
}

export function isECRMaxResultsError(err: HttpError): boolean {
  const resp = err.response as HttpResponse<unknown> | undefined;
  return !!resp && isECRMaxResultsResponse(resp);
}
