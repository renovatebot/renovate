import { logger } from '../logger/index.ts';
import type { HostRule } from '../types/index.ts';
import { getHostRuleSecrets } from './host-rules.ts';
import { addSecretForSanitizing } from './sanitize.ts';

export type Credentials = readonly Readonly<HostRule>[];

/** Requests new credentials, for example from an external API. */
export type CredentialRefresher = () => Promise<Credentials>;

export interface RefreshOptions {
  /**
   * The credentials which no longer work, as returned by {@link CredentialRegistry.get}.
   *
   * Nothing is requested if they were already replaced, for example because of another request which failed earlier.
   */
  stale: Credentials;
}

/**
 * Holds credentials in memory, which can change during a run.
 */
export interface CredentialRegistry {
  /**
   * Returns the current credentials.
   *
   * Call this for each use instead of keeping the result, as it is outdated after a refresh.
   */
  get(): Credentials;

  /**
   * Replaces the stale credentials and returns the current ones. Concurrent calls share one request.
   *
   * If the request fails, all of these calls reject, and the credentials stay unchanged.
   *
   * Not set for static credentials.
   */
  refresh?(options: RefreshOptions): Promise<Credentials>;
}

/**
 * Creates a registry for `initial`, which is static without a `refresher`.
 */
export function createCredentialRegistry(
  initial: Credentials,
  refresher?: CredentialRefresher,
): CredentialRegistry {
  let current = sanitizeCredentials(initial);

  function get(): Credentials {
    return current;
  }

  if (!refresher) {
    return { get };
  }

  const requestCredentials = refresher;
  let pending: Promise<Credentials> | undefined;

  async function replaceCredentials(): Promise<Credentials> {
    logger.debug('Refreshing credentials');
    current = sanitizeCredentials(await requestCredentials());
    logger.debug('Refreshed credentials');
    return current;
  }

  async function refresh({ stale }: RefreshOptions): Promise<Credentials> {
    if (stale !== current) {
      return current;
    }
    pending ??= replaceCredentials().finally(() => {
      pending = undefined;
    });
    return await pending;
  }

  return { get, refresh };
}

/**
 * Registers the secrets for sanitizing, before anything can use or log them.
 *
 * @returns a copy, so that each refresh results in a different object
 */
function sanitizeCredentials(credentials: Credentials): Credentials {
  for (const rule of credentials) {
    for (const secret of getHostRuleSecrets(rule)) {
      // the registry can be used for more than one repository
      addSecretForSanitizing(secret, 'global');
    }
  }
  return [...credentials];
}
