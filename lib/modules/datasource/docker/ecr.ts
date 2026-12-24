import type { ECRClientConfig } from '@aws-sdk/client-ecr';
import { ECR } from '@aws-sdk/client-ecr';
import { DateTime } from 'luxon';
import { logger } from '../../../logger/index.ts';
import type { HostRule } from '../../../types/index.ts';
import { toSha256 } from '../../../util/hash.ts';
import type { HttpError } from '../../../util/http/index.ts';
import { isMethodNotAllowed } from '../../../util/http/status.ts';
import type { HttpResponse } from '../../../util/http/types.ts';
import { acquireLock } from '../../../util/mutex.ts';
import { regEx } from '../../../util/regex.ts';
import { addSecretForSanitizing } from '../../../util/sanitize.ts';

export const ecrRegex = regEx(
  /\d+\.(?:dkr\.ecr|dkr-ecr)(?:-fips)?\.(?<region>[-a-z0-9]+)\.(?:amazonaws\.com|on\.aws|amazonaws\.com\.cn|on\.amazonwebservices\.com\.cn|amazonaws\.eu|on\.amazonwebservices\.eu|c2s\.ic\.gov|on\.aws\.ic\.gov|sc2s\.sgov\.gov|on\.aws\.scloud|scloud\.adc-e\.uk|on\.cloud-aws\.adc-e\.uk|csp\.hci\.ic\.gov|on\.aws\.hci\.ic\.gov|)/,
);
export const ecrPublicRegex = regEx(/public\.ecr\.aws|ecr-public\.aws\.com/);

interface CachedAuthToken {
  authorizationToken: string;
  expiresAt: DateTime;
}

// Kept for the whole run rather than per repository: a token is valid for 12
// hours, and every new ECR client resolves the AWS credentials again.
const authTokenCache = new Map<string, CachedAuthToken>();

function getAuthTokenCacheKey(region: string, opts: HostRule): string {
  return toSha256(
    JSON.stringify([region, opts.username, opts.password, opts.token]),
  );
}

function getCachedAuthToken(cacheKey: string): string | null {
  const cached = authTokenCache.get(cacheKey);
  if (!cached) {
    return null;
  }
  if (cached.expiresAt.minus({ minutes: 5 }) <= DateTime.now()) {
    authTokenCache.delete(cacheKey);
    return null;
  }
  return cached.authorizationToken;
}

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

  const cacheKey = getAuthTokenCacheKey(region, opts);
  // Concurrent lookups wait for the first request instead of starting their own
  const releaseLock = await acquireLock(cacheKey, 'datasource-docker-ecr');
  try {
    const cachedAuthToken = getCachedAuthToken(cacheKey);
    if (cachedAuthToken) {
      logger.trace(`Using cached ECR authorization token for region ${region}`);
      return cachedAuthToken;
    }
    return await requestECRAuthToken(region, opts, cacheKey);
  } finally {
    releaseLock();
  }
}

async function requestECRAuthToken(
  region: string,
  opts: HostRule,
  cacheKey: string,
): Promise<string | null> {
  const config: ECRClientConfig = { region };
  if (opts.username && opts.password) {
    logger.trace(
      `Using AWS accessKey to get Authorization token for ECR registry`,
    );
    config.credentials = {
      accessKeyId: opts.username,
      secretAccessKey: opts.password,
      ...(opts.token && { sessionToken: opts.token }),
    };
  }

  const ecr = new ECR(config);
  try {
    const data = await ecr.getAuthorizationToken({});
    const authorizationData = data?.authorizationData?.[0];
    if (authorizationData?.authorizationToken) {
      const { authorizationToken, expiresAt } = authorizationData;
      // sanitize token, also in the repositories that reuse it
      addSecretForSanitizing(authorizationToken, 'global');
      if (expiresAt) {
        authTokenCache.set(cacheKey, {
          authorizationToken,
          expiresAt: DateTime.fromJSDate(expiresAt),
        });
      }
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
