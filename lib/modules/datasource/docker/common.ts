import { isNonEmptyString, isString, isUndefined } from '@sindresorhus/is';
import { DateTime } from 'luxon';
import {
  HOST_BLOCKED,
  HOST_DISABLED,
  PAGE_NOT_FOUND_ERROR,
} from '../../../constants/error-messages.ts';
import { logger } from '../../../logger/index.ts';
import { ExternalHostError } from '../../../types/errors/external-host-error.ts';
import { coerceArray } from '../../../util/array.ts';
import * as memCache from '../../../util/cache/memory/index.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import { detectPlatform } from '../../../util/common.ts';
import { parseGitUrl } from '../../../util/git/url.ts';
import { toSha256 } from '../../../util/hash.ts';
import * as hostRules from '../../../util/host-rules.ts';
import { memCacheProvider } from '../../../util/http/cache/memory-http-cache-provider.ts';
import { type Http, HttpError } from '../../../util/http/index.ts';
import {
  isForbidden,
  isNotFound,
  isOk,
  isRateLimited,
  isRateLimitedOrServerError,
  isServerError,
  isUnauthorized,
} from '../../../util/http/status.ts';
import type {
  HttpOptions,
  HttpResponse,
  OutgoingHttpHeaders,
} from '../../../util/http/types.ts';
import { refusedHostMessage } from '../../../util/http/util.ts';
import type { ParamsChallenge } from '../../../util/http/www-authenticate.ts';
import { BearerScheme, parse } from '../../../util/http/www-authenticate.ts';
import { coerceObject } from '../../../util/object.ts';
import { regEx } from '../../../util/regex.ts';
import { addSecretForSanitizing } from '../../../util/sanitize.ts';
import {
  ensureTrailingSlash,
  parseUrl,
  trimTrailingSlash,
} from '../../../util/url.ts';
import { api as dockerVersioning } from '../../versioning/docker/index.ts';
import { getGoogleAuthToken } from '../util.ts';
import { ecrRegex, getECRAuthToken, isECRMaxResultsResponse } from './ecr.ts';
import { googleRegex } from './google.ts';
import type { OciHelmConfig } from './schema.ts';
import { RegistryAuthToken } from './schema.ts';
import type { RegistryRepository } from './types.ts';

export const dockerDatasourceId = 'docker';

export const imageUrlLabel = 'org.opencontainers.image.url';

export const sourceLabel = 'org.opencontainers.image.source';
export const sourceLabels = [sourceLabel, 'org.label-schema.vcs-url'] as const;

export const gitRefLabel = 'org.opencontainers.image.revision';

export const DOCKER_HUB = 'https://index.docker.io';

export function isDockerHost(host: string): boolean {
  const regex = regEx(/(?:^|\.)docker\.io$/);
  return regex.test(host);
}

// The token lifetime when the token response omits `expires_in`, per the
// distribution token specification.
const defaultTokenLifetimeSeconds = 60;

// A cached token is replaced this long before it expires, so that it is still
// valid when a request that waited in the host's queue reaches the registry.
const tokenRefreshMarginSeconds = 30;

interface RegistryToken {
  token: string | undefined;
  refreshAt: DateTime;
}

async function fetchRegistryToken(
  http: Http,
  authUrl: string,
  opts: HttpOptions,
): Promise<RegistryToken> {
  const requestedAt = DateTime.now();
  const authResponse = (
    await http.getJson(authUrl, { ...opts, memCache: false }, RegistryAuthToken)
  ).body;

  const token = authResponse.token ?? authResponse.access_token;
  addSecretForSanitizing(token);
  const lifetime = authResponse.expires_in ?? defaultTokenLifetimeSeconds;
  return {
    token,
    refreshAt: requestedAt.plus({
      seconds: lifetime - tokenRefreshMarginSeconds,
    }),
  };
}

/**
 * Returns the registry token issued by `authUrl`, reusing a token from earlier in the repository run until it is due for refresh or is the one in `rejectedHeaders`.
 * Lookups that need to replace the same token share one new token request.
 */
async function getRegistryToken(
  http: Http,
  authUrl: string,
  opts: HttpOptions,
  rejectedHeaders: OutgoingHttpHeaders | undefined,
): Promise<string | undefined> {
  const cacheKey = buildCacheKey(
    'datasource-docker',
    'registry-token',
    authUrl,
  );
  for (;;) {
    const cachedToken = memCache.get<Promise<RegistryToken> | undefined>(
      cacheKey,
    );
    if (cachedToken) {
      const registryToken = await cachedToken;
      const isRejected =
        rejectedHeaders?.authorization === `Bearer ${registryToken.token}`;
      if (!isRejected && DateTime.now() < registryToken.refreshAt) {
        return registryToken.token;
      }
      // Another lookup waiting on the same token may have started its refresh
      // first: wait for that one rather than request a second token.
      if (memCache.get(cacheKey) !== cachedToken) {
        continue;
      }
    }

    // Set synchronously after the check above, so that no other lookup can
    // start a request between them.
    const pendingToken = fetchRegistryToken(http, authUrl, opts);
    memCache.set(cacheKey, pendingToken);
    try {
      return (await pendingToken).token;
    } catch (err) {
      memCache.set(cacheKey, undefined);
      throw err;
    }
  }
}

/**
 * Returns the auth headers for requests to a repository in a registry, or `undefined` if they can't be obtained.
 * A cached token that was sent in `rejectedHeaders` is replaced instead of reused.
 */
export async function getAuthHeaders(
  http: Http,
  registryHost: string,
  dockerRepository: string,
  apiCheckUrl = `${registryHost}/v2/`,
  rejectedHeaders?: OutgoingHttpHeaders,
): Promise<OutgoingHttpHeaders | undefined> {
  try {
    const options = {
      throwHttpErrors: false,
      noAuth: true,
      cacheProvider: memCacheProvider,
    };
    // Written as an if/else rather than a ternary on purpose: v8 gives the
    // branch that follows an `await` inside a ternary a negative hit count,
    // which the coverage reporters then read as uncovered.
    let apiCheckResponse: HttpResponse<unknown>;
    if (apiCheckUrl.endsWith('/v2/')) {
      apiCheckResponse = await http.get(apiCheckUrl, options);
    } else {
      // use json request, as this will be cached for tags, so it returns json
      // TODO: add cache test
      apiCheckResponse = await http.getJsonUnchecked(apiCheckUrl, options);
    }

    if (isOk(apiCheckResponse)) {
      logger.debug(`No registry auth required for ${apiCheckUrl}`);
      return {};
    }
    if (isNotFound(apiCheckResponse)) {
      logger.debug(`Page Not Found ${apiCheckUrl}`);
      // throw error up to be caught and potentially retried with library/ prefix
      throw new Error(PAGE_NOT_FOUND_ERROR);
    }
    // Some ECR-compatible private registries (e.g. corporate Docker proxies) reject
    // n>1000 with 405 even on the auth-probe request.  Fall back to probing the base
    // /v2/ endpoint so getAuthHeaders can still obtain a valid token; the main fetch
    // loop already retries with n=1000 when it encounters this same error.
    if (isECRMaxResultsResponse(apiCheckResponse)) {
      logger.debug(
        { apiCheckUrl },
        'Registry rejected n>1000 on auth probe; retrying auth check via base /v2/ endpoint',
      );
      return getAuthHeaders(
        http,
        registryHost,
        dockerRepository,
        undefined,
        rejectedHeaders,
      );
    }
    if (isRateLimitedOrServerError(apiCheckResponse)) {
      throw new ExternalHostError(
        new Error(
          `Registry auth probe ${apiCheckUrl} failed with status ${apiCheckResponse.statusCode}`,
        ),
      );
    }
    if (
      !isUnauthorized(apiCheckResponse) ||
      !isNonEmptyString(apiCheckResponse.headers['www-authenticate'])
    ) {
      logger.warn(
        {
          apiCheckUrl,
          statusCode: apiCheckResponse.statusCode,
          res: apiCheckResponse,
        },
        'Invalid registry response',
      );
      return undefined;
    }

    const rule = hostRules.find({
      hostType: dockerDatasourceId,
      url: apiCheckUrl,
    });
    const opts: HttpOptions = {};

    if (ecrRegex.test(registryHost)) {
      logger.once.debug(`hostRules: ecr auth for ${registryHost}`);
      logger.trace(
        { registryHost, dockerRepository },
        `Using ecr auth for Docker registry`,
      );
      const [, region] = coerceArray(ecrRegex.exec(registryHost));
      const auth = await getECRAuthToken(region, rule);
      if (auth) {
        opts.headers = { authorization: `Basic ${auth}` };
      }
    } else if (
      googleRegex.test(registryHost) &&
      isUndefined(rule.username) &&
      isUndefined(rule.password) &&
      isUndefined(rule.token)
    ) {
      logger.once.debug(`hostRules: google auth for ${registryHost}`);
      logger.trace(
        { registryHost, dockerRepository },
        `Using google auth for Docker registry`,
      );
      const auth = await getGoogleAuthToken();
      if (auth) {
        opts.headers = { authorization: `Basic ${auth}` };
      } else {
        logger.once.debug(
          { registryHost, dockerRepository },
          'Could not get Google access token, using no auth',
        );
      }
    } else if (rule.username && rule.password) {
      logger.once.debug(`hostRules: basic auth for ${registryHost}`);
      logger.trace(
        { registryHost, dockerRepository },
        `Using basic auth for Docker registry`,
      );
      const auth = Buffer.from(`${rule.username}:${rule.password}`).toString(
        'base64',
      );
      opts.headers = { authorization: `Basic ${auth}` };
    } else if (rule.token) {
      const authType = rule.authType ?? 'Bearer';
      logger.once.debug(
        `hostRules: ${authType} token auth for ${registryHost}`,
      );
      logger.trace(
        { registryHost, dockerRepository },
        `Using ${authType} token for Docker registry`,
      );
      opts.headers = { authorization: `${authType} ${rule.token}` };
    }

    const challenges = parse(apiCheckResponse.headers['www-authenticate']);
    const authenticateHeader = challenges.find(
      (c): c is ParamsChallenge => c.scheme === BearerScheme,
    );

    // If realm isn't an url, we should directly use auth header
    // Can happen when we get a Basic auth or some other auth type
    // * WWW-Authenticate: Basic realm="Artifactory Realm"
    // * Www-Authenticate: Basic realm="https://123456789.dkr.ecr.eu-central-1.amazonaws.com/",service="ecr.amazonaws.com"
    // * www-authenticate: Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:user/image:pull"
    // * www-authenticate: Bearer realm="https://auth.docker.io/token",service="registry.docker.io"
    // * www-authenticate: Bearer realm="https://codeberg.org/v2/token",service="container_registry",scope="*",Basic realm="https://codeberg.org/v2",service="container_registry",scope="*"
    if (
      !authenticateHeader ||
      !isString(authenticateHeader.params?.realm) ||
      parseUrl(authenticateHeader.params.realm) === null
    ) {
      logger.once.debug(`hostRules: testing direct auth for ${registryHost}`);
      logger.trace(
        { registryHost, dockerRepository, authenticateHeader },
        `Invalid realm, testing direct auth`,
      );
      return opts.headers ?? undefined;
    }

    // already guarded by above clause
    const authUrl = parseUrl(`${authenticateHeader.params.realm}`)!;

    // repo isn't known to server yet, so causing wrong scope `repository:user/image:pull`
    if (
      isString(authenticateHeader.params.scope) &&
      !apiCheckUrl.endsWith('/v2/')
    ) {
      authUrl.searchParams.append('scope', authenticateHeader.params.scope);
    } else {
      authUrl.searchParams.append(
        'scope',
        `repository:${dockerRepository}:pull`,
      );
    }

    if (isString(authenticateHeader.params.service)) {
      authUrl.searchParams.append('service', authenticateHeader.params.service);
    }

    logger.trace(
      { registryHost, dockerRepository, authUrl: authUrl.href },
      `Obtaining docker registry token`,
    );
    opts.noAuth = true;
    const token = await getRegistryToken(
      http,
      authUrl.href,
      opts,
      rejectedHeaders,
    );
    /* v8 ignore next -- TODO: add test */
    if (!token) {
      logger.warn('Failed to obtain docker registry token');
      return undefined;
    }
    return {
      authorization: `Bearer ${token}`,
    };
  } catch (err) /* istanbul ignore next */ {
    if (err instanceof ExternalHostError) {
      throw err;
    }
    /* v8 ignore if -- quay.io errors are swallowed pending #9604, not reproduced in specs */
    if (err.host === 'quay.io') {
      // TODO: debug why quay throws errors (#9604)
      return undefined;
    }
    /* v8 ignore if -- registry auth rejection is logged and swallowed, not mocked in specs */
    if (isUnauthorized(err)) {
      logger.debug(
        { registryHost, dockerRepository },
        'Unauthorized docker lookup',
      );
      logger.debug({ err });
      return undefined;
    }
    /* v8 ignore if -- registry permission rejection is logged and swallowed, not mocked in specs */
    if (isForbidden(err)) {
      logger.debug(
        { registryHost, dockerRepository },
        'Not allowed to access docker registry',
      );
      logger.debug({ err });
      return undefined;
    }
    if (err.name === 'RequestError' && isDockerHost(registryHost)) {
      throw new ExternalHostError(err);
    }
    /* v8 ignore if -- Docker Hub rate limiting maps to ExternalHostError, not mocked in specs */
    if (isRateLimited(err) && isDockerHost(registryHost)) {
      throw new ExternalHostError(err);
    }
    /* v8 ignore if -- registry server errors map to ExternalHostError, not mocked in specs */
    if (isServerError(err)) {
      throw new ExternalHostError(err);
    }
    if (err.message === PAGE_NOT_FOUND_ERROR) {
      throw err;
    }
    /* v8 ignore if -- hostRules-disabled host is swallowed silently, not mocked in specs */
    if ([HOST_BLOCKED, HOST_DISABLED].includes(err.message)) {
      logger.trace(
        { registryHost, dockerRepository, err },
        refusedHostMessage(err),
      );
      return undefined;
    }
    logger.warn(
      { registryHost, dockerRepository, err },
      'Error obtaining docker token',
    );
    return undefined;
  }
}

// Only sent for a token that is expired or otherwise unusable. A 401 without it can
// mean that access is denied, which a new token would not change.
const invalidTokenRegex = regEx(/(?:^|[\s,])error="?invalid_token\b/);

function isInvalidTokenError(err: unknown): boolean {
  if (!(err instanceof HttpError) || !isUnauthorized(err)) {
    return false;
  }
  const challenge = err.response?.headers['www-authenticate'];
  return isString(challenge) && invalidTokenRegex.test(challenge);
}

type RenewHeaders = (
  rejectedHeaders: OutgoingHttpHeaders,
) => Promise<OutgoingHttpHeaders | undefined>;

/**
 * The auth headers for requests to one repository in a registry.
 */
export class RegistryAuth {
  private headers: OutgoingHttpHeaders;
  private readonly renewHeaders: RenewHeaders;

  constructor(headers: OutgoingHttpHeaders, renewHeaders: RenewHeaders) {
    this.headers = headers;
    this.renewHeaders = renewHeaders;
  }

  /**
   * Calls `send` with the auth headers, and once more with a new token if the registry rejects the current one as invalid.
   */
  async request<T>(
    send: (headers: OutgoingHttpHeaders) => Promise<T>,
  ): Promise<T> {
    try {
      return await send(this.headers);
    } catch (err) {
      if (!isInvalidTokenError(err)) {
        throw err;
      }
      const headers = await this.renewHeaders(this.headers);
      if (!headers || headers.authorization === this.headers.authorization) {
        throw err;
      }
      this.headers = headers;
    }
    return await send(this.headers);
  }
}

/**
 * Returns the auth for requests to a repository in a registry, or `undefined` if it can't be obtained.
 */
export async function getRegistryAuth(
  http: Http,
  registryHost: string,
  dockerRepository: string,
  apiCheckUrl?: string,
): Promise<RegistryAuth | undefined> {
  const headers = await getAuthHeaders(
    http,
    registryHost,
    dockerRepository,
    apiCheckUrl,
  );
  if (!headers) {
    return undefined;
  }
  return new RegistryAuth(headers, (rejectedHeaders) => {
    logger.debug(
      `Registry rejected the token for ${registryHost}/${dockerRepository}, requesting a new one`,
    );
    return getAuthHeaders(
      http,
      registryHost,
      dockerRepository,
      apiCheckUrl,
      rejectedHeaders,
    );
  });
}

export function getRegistryRepository(
  packageName: string,
  registryUrl: string,
): RegistryRepository {
  if (registryUrl !== DOCKER_HUB) {
    const registryEndingWithSlash = ensureTrailingSlash(
      registryUrl.replace(regEx(/^https?:\/\//), ''),
    );
    if (packageName.startsWith(registryEndingWithSlash)) {
      let registryHost = trimTrailingSlash(registryUrl);
      if (!regEx(/^https?:\/\//).test(registryHost)) {
        registryHost = `https://${registryHost}`;
      }
      let dockerRepository = packageName.replace(registryEndingWithSlash, '');
      const fullUrl = `${registryHost}/${dockerRepository}`;
      const parsedFullUrl = parseUrl(fullUrl);
      if (!parsedFullUrl) {
        return { registryHost, dockerRepository };
      }
      registryHost = parsedFullUrl.origin;
      dockerRepository = parsedFullUrl.pathname.substring(1);
      return {
        registryHost,
        dockerRepository,
      };
    }
  }
  let registryHost = registryUrl;
  const split = packageName.split('/');
  const hasRegistryHost = split[0].includes('.') || split[0].includes(':');
  if (split.length > 1 && hasRegistryHost) {
    [registryHost] = split;
    split.shift();
  }
  let dockerRepository = split.join('/');

  if (!regEx(/^https?:\/\//).test(registryHost)) {
    registryHost = `https://${registryHost}`;
  }

  const { path, base } = coerceObject(
    regEx(/^(?<base>https:\/\/[^/]+)\/(?<path>.+)$/).exec(registryHost)?.groups,
  );
  if (base && path) {
    registryHost = base;
    dockerRepository = `${trimTrailingSlash(path)}/${dockerRepository}`;
  }

  registryHost = registryHost
    .replace('https://docker.io', 'https://index.docker.io')
    .replace('https://registry-1.docker.io', 'https://index.docker.io');

  const opts = hostRules.find({
    hostType: dockerDatasourceId,
    url: registryHost,
  });
  if (opts?.insecureRegistry) {
    registryHost = registryHost.replace('https', 'http');
  }
  if (registryHost.endsWith('.docker.io') && !dockerRepository.includes('/')) {
    dockerRepository = `library/${dockerRepository}`;
  }
  return {
    registryHost,
    dockerRepository,
  };
}

export function extractDigestFromResponseBody(
  manifestResponse: HttpResponse,
): string {
  return `sha256:${toSha256(manifestResponse.body)}`;
}

export function findLatestStable(tags: string[]): string | null {
  let stable: string | null = null;

  for (const tag of tags) {
    if (!dockerVersioning.isValid(tag) || !dockerVersioning.isStable(tag)) {
      continue;
    }

    if (!stable || dockerVersioning.isGreaterThan(tag, stable)) {
      stable = tag;
    }
  }

  return stable;
}

const chartRepo = regEx(/charts?|helm|helm-charts?/i);

function isPossibleChartRepo(url: string): boolean {
  if (detectPlatform(url) === null) {
    return false;
  }

  const parsed = parseGitUrl(url);
  return chartRepo.test(parsed.name);
}

export function findHelmSourceUrl(release: OciHelmConfig): string | null {
  if (release.home && isPossibleChartRepo(release.home)) {
    return release.home;
  }

  if (!release.sources?.length) {
    return null;
  }

  for (const url of release.sources) {
    if (isPossibleChartRepo(url)) {
      return url;
    }
  }

  // fallback
  return release.sources[0];
}
