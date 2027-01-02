import { setTimeout } from 'node:timers/promises';
import { RequestError } from 'got';
import { DateTime } from 'luxon';
import { logger } from '../../logger/index.ts';
import { parseUrl } from '../url.ts';
import { isClientError, isRateLimited } from './status.ts';
import type { Task } from './types.ts';

const hostDelays = new Map<string, Promise<unknown>>();

const maxRetries = 2;

/**
 * Seconds to wait before the first retry of a 429 without a usable Retry-After
 * header. It doubles on each further retry: 10 s, then 20 s. Together that is
 * 30 s, longer than the bursts of 429s seen from ghcr.io (about 20 s), and
 * both steps stay below the default `maxRetryAfter` of 60 s.
 */
const fallbackBaseDelay = 10;

/**
 * Given a task that returns a promise, retry the task if it fails with a
 * 429 Too Many Requests or 403 Forbidden response, using the Retry-After
 * header to determine the delay.
 *
 * A 429 without a usable Retry-After header is retried with an exponential
 * delay instead: `backoffBase * 2 ** retries` seconds. Pass `null` as
 * `backoffBase` to turn that off.
 *
 * For other response codes, or a 403 where the Retry-After header is not
 * present or invalid, the task is not retried, throwing the error.
 */
export async function wrapWithRetry<T>(
  task: Task<T>,
  url: string,
  getRetryAfter: (err: unknown) => number | null,
  maxRetryAfter: number,
  backoffBase: number | null = fallbackBaseDelay,
): Promise<T> {
  const key = parseUrl(url)?.host ?? url;

  let retries = 0;
  for (;;) {
    try {
      await hostDelays.get(key);
      hostDelays.delete(key);

      return await task();
    } catch (err) {
      let delaySeconds = getRetryAfter(err);
      let source = 'Retry-After';
      if (delaySeconds === null && backoffBase !== null && isRateLimited(err)) {
        delaySeconds = backoffBase * 2 ** retries;
        source = 'Backoff (429 without Retry-After)';
      }
      if (delaySeconds === null) {
        throw err;
      }

      if (retries === maxRetries) {
        logger.debug(
          `${source}: reached maximum retries (${maxRetries}) for ${url}`,
        );
        throw err;
      }

      if (delaySeconds > maxRetryAfter) {
        logger.debug(
          `${source}: delay ${delaySeconds} seconds exceeds maxRetryAfter ${maxRetryAfter} seconds for ${url}`,
        );
        throw err;
      }

      logger.debug(
        `${source}: will retry ${url} after ${delaySeconds} seconds`,
      );

      let hostDelay = hostDelays.get(key);
      hostDelay ??= Promise.resolve();
      const delay = Promise.all([hostDelay, setTimeout(1000 * delaySeconds)]);
      hostDelays.set(key, delay);
      retries += 1;
    }
  }
}

export function getRetryAfter(err: unknown): number | null {
  if (!(err instanceof RequestError)) {
    return null;
  }

  if (!err.response) {
    return null;
  }

  if (!isClientError(err)) {
    logger.debug(
      { url: err.response.url },
      `Retry-After: unexpected status code ${err.response.statusCode}`,
    );
    return null;
  }

  const retryAfter = err.response.headers['retry-after']?.trim();
  if (!retryAfter) {
    return null;
  }

  const date = DateTime.fromHTTP(retryAfter);
  if (date.isValid) {
    const seconds = Math.floor(date.diffNow('seconds').seconds);
    if (seconds < 0) {
      logger.debug(
        { url: err.response.url, retryAfter },
        'Retry-After: date in the past',
      );
      return null;
    }

    return seconds;
  }

  const seconds = parseInt(retryAfter, 10);
  if (!Number.isNaN(seconds) && seconds >= 0) {
    return seconds;
  }

  logger.debug(
    { url: err.response.url, retryAfter },
    'Retry-After: unsupported format',
  );
  return null;
}
