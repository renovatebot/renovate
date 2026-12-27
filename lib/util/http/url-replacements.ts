import { type UrlPrefixRule, replaceUrlPrefix } from '@renovatebot/base-image';
import { isNonEmptyObject, isNonEmptyString } from '@sindresorhus/is';
import { GlobalConfig } from '../../config/global.ts';
import type { UrlReplacement } from '../../config/types.ts';
import { logger } from '../../logger/index.ts';
import type { HostRule } from '../../types/index.ts';
import { toSha256 } from '../hash.ts';
import type { CombinedHostRuleWithTrustedHeaders } from '../host-rules.ts';
import { coerceObject } from '../object.ts';
import { ensureTrailingSlash, parseUrl } from '../url.ts';
import {
  classifyUrlReplacements,
  urlReplacementHostTypes,
} from '../url-replacements.ts';
import { credentialHeaders } from './host-guard.ts';
import { type HostRulesGotOptions, findMatchingRule } from './host-rules.ts';
import type { HttpError } from './index.ts';
import type { HttpOptions } from './types.ts';

interface ActiveUrlReplacements {
  urlReplacements: UrlReplacement[] | undefined;
  rules: UrlPrefixRule[];
}

let activeUrlReplacements: ActiveUrlReplacements | undefined;

/**
 * Returns the active global `urlReplacements` as url prefix rules without logging, computed again only when `urlReplacements` changes.
 */
function getActiveUrlReplacements(): readonly UrlPrefixRule[] {
  const urlReplacements = GlobalConfig.get('urlReplacements');
  if (
    !activeUrlReplacements ||
    activeUrlReplacements.urlReplacements !== urlReplacements
  ) {
    activeUrlReplacements = {
      urlReplacements,
      rules: classifyUrlReplacements(urlReplacements).active.map((rule) => ({
        from: rule.matchUrlPrefix,
        to: rule.replaceUrlPrefix,
      })),
    };
  }
  return activeUrlReplacements.rules;
}

function hasCredentialHeader(headers: object | undefined): boolean {
  return Object.entries(coerceObject(headers)).some(
    ([name, value]) =>
      credentialHeaders.includes(name.toLowerCase()) &&
      [value].flat().some(isNonEmptyString),
  );
}

/**
 * Returns whether the request options carry credentials.
 */
function optionsHaveCredentials(options: HostRulesGotOptions): boolean {
  return (
    [options.token, options.username, options.password].some(
      isNonEmptyString,
    ) || hasCredentialHeader(options.headers)
  );
}

/**
 * Returns whether the host rule carries credentials which a request would send, a client certificate or key, or any header.
 */
function hostRuleHasCredentials(hostRule: HostRule): boolean {
  return (
    hostRule.password !== undefined ||
    [hostRule.token, hostRule.httpsCertificate, hostRule.httpsPrivateKey].some(
      isNonEmptyString,
    ) ||
    isNonEmptyObject(hostRule.headers)
  );
}

export interface UrlReplacementResult {
  /** The URL to request. */
  fetchUrl: URL;
  /** The host rule for `fetchUrl`, when it was already looked up. */
  hostRule?: CombinedHostRuleWithTrustedHeaders;
  /** The global URL replacement rule applied to `fetchUrl`. */
  urlReplacement?: UrlReplacement;
}

const skipReasons = {
  'host-disabled': 'the host is disabled',
  'has-credentials': 'the request has credentials',
  'has-certificate-authority': 'the host has a certificate authority',
  'mirror-has-credentials': 'the mirror has credentials',
} as const;

type UrlReplacementDecision =
  | {
      type: 'replaced';
      replacedUrl: string;
      hostRule: CombinedHostRuleWithTrustedHeaders;
      matchUrlPrefix: string;
      replaceUrlPrefix: string;
    }
  | {
      type: keyof typeof skipReasons;
      hostRule: CombinedHostRuleWithTrustedHeaders;
      matchUrlPrefix: string;
    };

export type UrlReplacementOptions = HostRulesGotOptions &
  Pick<HttpOptions, 'noUrlReplacements'>;

/**
 * Returns whether and how the global `urlReplacements` rewrite `originalUrl`, or `undefined` when no rule applies, the host type is not supported or the request sets `noUrlReplacements`.
 */
function decideUrlReplacement(
  originalUrl: string,
  options: UrlReplacementOptions,
): UrlReplacementDecision | undefined {
  const { hostType } = options;
  if (
    options.noUrlReplacements ||
    !hostType ||
    !urlReplacementHostTypes.includes(hostType)
  ) {
    return undefined;
  }

  const rules = getActiveUrlReplacements();
  if (!rules.length) {
    return undefined;
  }

  const { url: replacedUrl, applied } = replaceUrlPrefix(originalUrl, rules);
  if (!applied.length) {
    return undefined;
  }

  const matchUrlPrefix = applied[0].from;
  const hostRule = findMatchingRule(originalUrl, options);
  if (hostRule.enabled === false) {
    return { type: 'host-disabled', hostRule, matchUrlPrefix };
  }

  if (optionsHaveCredentials(options) || hostRuleHasCredentials(hostRule)) {
    return { type: 'has-credentials', hostRule, matchUrlPrefix };
  }

  // a certificate authority alone is not authentication, but such hosts stay on their own connection settings
  if (isNonEmptyString(hostRule.httpsCertificateAuthority)) {
    return { type: 'has-certificate-authority', hostRule, matchUrlPrefix };
  }

  // only mirrors without credentials are supported
  const mirrorHostRule = findMatchingRule(replacedUrl, options);
  if (hostRuleHasCredentials(mirrorHostRule)) {
    return { type: 'mirror-has-credentials', hostRule, matchUrlPrefix };
  }

  return {
    type: 'replaced',
    replacedUrl,
    hostRule: mirrorHostRule,
    matchUrlPrefix,
    replaceUrlPrefix: applied[0].to,
  };
}

/**
 * Returns the URL to request instead of `url` according to the global `urlReplacements`, or `url` itself when no rule applies, the host type is not supported, the request sets `noUrlReplacements`, the original host is disabled or has credentials or a certificate authority, or the mirror has credentials.
 */
export function applyUrlReplacements(
  url: URL,
  options: UrlReplacementOptions,
): UrlReplacementResult {
  const originalUrl = url.toString();
  const decision = decideUrlReplacement(originalUrl, options);
  if (!decision) {
    return { fetchUrl: url };
  }

  if (decision.type !== 'replaced') {
    logger.once.debug(
      `urlReplacements: not replacing ${decision.matchUrlPrefix}, ${skipReasons[decision.type]}`,
    );
    return { fetchUrl: url, hostRule: decision.hostRule };
  }

  return {
    fetchUrl: parseUrl(decision.replacedUrl)!,
    hostRule: decision.hostRule,
    urlReplacement: {
      matchUrlPrefix: decision.matchUrlPrefix,
      replaceUrlPrefix: decision.replaceUrlPrefix,
    },
  };
}

/**
 * Returns whether and how the global `urlReplacements` rewrite a read-only request of `hostType` to `url`, deciding on the host rules for `url` and for the mirror URL, without credentials of the request itself.
 */
function decideReadOnlyUrlReplacement(
  url: string,
  hostType: string | null | undefined,
): UrlReplacementDecision | undefined {
  if (!hostType) {
    return undefined;
  }
  const normalizedUrl = parseUrl(url)?.href ?? url;
  return decideUrlReplacement(normalizedUrl, { hostType, readOnly: true });
}

/**
 * Returns the URL which a read-only request of `hostType` to `url` goes to according to the global `urlReplacements`, or `undefined` when it keeps `url`.
 *
 * It decides on the host rules for `url` and for the mirror URL, without credentials of the request itself.
 */
export function getUrlReplacement(
  url: string,
  hostType: string | null | undefined,
): string | undefined {
  const decision = decideReadOnlyUrlReplacement(url, hostType);
  if (decision?.type !== 'replaced') {
    return undefined;
  }
  return decision.replacedUrl;
}

/** Returns whether the registry cache key includes a mirror for this URL. */
export function expectsRegistryMirror(
  registryUrl: string,
  url: URL,
  hostType: string | null | undefined,
): boolean {
  const { applied } = replaceUrlPrefix(url.href, getActiveUrlReplacements());
  const prefix = applied[0]?.from;
  if (!prefix) {
    return false;
  }

  // Check the same prefix as the cache key, ignoring unrelated nested rules.
  const registryPrefix = ensureTrailingSlash(
    parseUrl(registryUrl)?.href ?? registryUrl,
  );
  const keyPrefix = prefix.startsWith(registryPrefix) ? prefix : registryPrefix;
  return getUrlReplacement(keyPrefix, hostType) !== undefined;
}

/**
 * Returns the mirror entries for the registry cache key, including the source of each nested rule.
 *
 * An `artifactregistry:` registry URL has no mirror entries.
 */
export function getRegistryMirrorCacheKeys(
  registryUrl: string,
  hostType: string | null | undefined,
): string[] {
  const registryPrefix = ensureTrailingSlash(
    parseUrl(registryUrl)?.href ?? registryUrl,
  );
  const nestedPrefixes = getActiveUrlReplacements()
    .map((rule) => rule.from)
    .filter(
      (prefix) =>
        prefix !== registryPrefix && prefix.startsWith(registryPrefix),
    );
  return [registryPrefix, ...nestedPrefixes]
    .map((prefix) => {
      const mirror = getUrlReplacement(prefix, hostType);
      // Different paths can use the same mirror across runs.
      if (mirror && prefix !== registryPrefix) {
        return `path:${toSha256(prefix)}:${mirror}`;
      }
      return mirror;
    })
    .filter(isNonEmptyString);
}

/**
 * Returns whether the failed request went to a URL rewritten by `urlReplacements`.
 */
export function isUrlReplacedError(err: HttpError): boolean {
  return err.options?.context?.urlReplaced === true;
}
