import http from 'node:http';
import https from 'node:https';
import { isIPv4 } from 'node:net';
import { isNonEmptyString, isUndefined } from '@sindresorhus/is';
import { logger } from './logger/index.ts';
import { normalizeProxyUrl, validateProxyEnv } from './proxy-env.ts';
import { setKeepAliveProxyEnv } from './util/http/keep-alive.ts';
import { regEx } from './util/regex.ts';
import { addSecretForSanitizing } from './util/sanitize.ts';
import { decodeUserinfo, parseUrl } from './util/url.ts';

const envVars = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY'];
const proxyEnvVarsWithCredentials = ['HTTP_PROXY', 'HTTPS_PROXY'];

const defaultHttpAgent = http.globalAgent;
const defaultHttpsAgent = https.globalAgent;

let activeProxyEnv: http.ProxyEnv | undefined;

export interface AwsProxyConfig {
  requestHandler?: { httpAgent: http.Agent; httpsAgent: https.Agent };
}

function sanitizeProxyCredentials(envVar: string): void {
  const uri = parseUrl(process.env[envVar]);
  if (uri?.password) {
    addSecretForSanitizing(uri.password, 'global');
    // the proxy receives the decoded password
    const password = decodeUserinfo(uri.password);
    if (password !== uri.password) {
      addSecretForSanitizing(password, 'global');
    }
  }
}

/**
 * Converts an IPv4 wildcard such as `10.*` into the address range `10.0.0.0-10.255.255.255`, which Node.js matches.
 */
function toAddressRange(entry: string): string {
  const prefix = entry.endsWith('.*') ? entry.slice(0, -2) : '';
  const missing = Math.max(0, 4 - prefix.split('.').length);
  const start = `${prefix}${'.0'.repeat(missing)}`;
  if (!isIPv4(start)) {
    return entry;
  }
  return `${start}-${prefix}${'.255'.repeat(missing)}`;
}

/**
 * Builds the proxy settings for Node.js, keeping the conventions of `global-agent`, which Renovate used before: https requests fall back to `HTTP_PROXY`, proxy URLs may have surrounding whitespace or an upper case scheme, and `NO_PROXY` may be separated by whitespace and contain IPv4 wildcards.
 */
function getProxyEnv(): http.ProxyEnv {
  const noProxy = (process.env.NO_PROXY ?? '')
    .split(regEx(/[\s,]+/))
    .filter(isNonEmptyString)
    .map(toAddressRange)
    .join(',');
  // Node.js does not trim the proxy URLs or accept an upper case scheme
  const httpProxy = normalizeProxyUrl(process.env.HTTP_PROXY ?? '');
  const httpsProxy = normalizeProxyUrl(process.env.HTTPS_PROXY ?? '');
  return {
    HTTP_PROXY: httpProxy,
    HTTPS_PROXY: isNonEmptyString(httpsProxy) ? httpsProxy : httpProxy,
    NO_PROXY: noProxy,
  };
}

export function bootstrap(): void {
  envVars.forEach((envVar) => {
    /* v8 ignore next -- env is case-insensitive on windows */
    if (
      isUndefined(process.env[envVar]) &&
      !isUndefined(process.env[envVar.toLowerCase()])
    ) {
      process.env[envVar] = process.env[envVar.toLowerCase()];
    }

    if (process.env[envVar]) {
      logger.debug(`Detected ${envVar} value in env`);
      process.env[envVar.toLowerCase()] = process.env[envVar];
    }
  });

  proxyEnvVarsWithCredentials.forEach(sanitizeProxyCredentials);
  validateProxyEnv(process.env, 'fatal');

  if (
    isNonEmptyString(process.env.HTTP_PROXY) ||
    isNonEmptyString(process.env.HTTPS_PROXY)
  ) {
    const proxyEnv = getProxyEnv();
    // the same options as the global agents of Node.js, see `http.setGlobalProxyFromEnv`, which is not used as it would also send `fetch` through the proxy and rejects proxy URLs with a path
    const options = { keepAlive: true, timeout: 5000, proxyEnv };
    Object.assign(http, { globalAgent: new http.Agent(options) });
    Object.assign(https, { globalAgent: new https.Agent(options) });
    setKeepAliveProxyEnv(proxyEnv);
    activeProxyEnv = proxyEnv;
  } else {
    // undo an earlier call, so that `bootstrap` can run again in tests
    Object.assign(http, { globalAgent: defaultHttpAgent });
    Object.assign(https, { globalAgent: defaultHttpsAgent });
    setKeepAliveProxyEnv(undefined);
    activeProxyEnv = undefined;
  }
}

// will be used by our http layer later
export function hasProxy(): boolean {
  return activeProxyEnv !== undefined;
}

/**
 * Returns AWS SDK client options which send the requests of the client through the proxy, as the SDK creates its own HTTP agents, which `bootstrap` does not reach.
 */
export function getAwsProxyConfig(): AwsProxyConfig {
  if (!activeProxyEnv) {
    return {};
  }
  // the agent options which the SDK uses by default
  const options = { keepAlive: true, maxSockets: 50, proxyEnv: activeProxyEnv };
  return {
    requestHandler: {
      httpAgent: new http.Agent(options),
      httpsAgent: new https.Agent(options),
    },
  };
}
