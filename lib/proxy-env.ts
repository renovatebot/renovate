import { isNonEmptyString } from '@sindresorhus/is';
import { logger } from './logger/index.ts';
import { regEx } from './util/regex.ts';

const proxyUrlEnvVars = ['HTTP_PROXY', 'HTTPS_PROXY'];

/**
 * Trims surrounding whitespace and lower-cases an `http://` or `https://` scheme, which `global-agent` tolerated when it parsed the proxy URL.
 */
export function normalizeProxyUrl(value: string): string {
  return value
    .trim()
    .replace(regEx(/^https?:\/\//i), (scheme) => scheme.toLowerCase());
}

interface ProxyUrlProblem {
  variable: string;
  problem: string;
}

/**
 * Returns why Node.js cannot use `value` as a proxy URL, without repeating the value, as it may contain credentials.
 */
function getProxyUrlProblem(value: string | undefined): string | null {
  if (!isNonEmptyString(value)) {
    return null;
  }
  const url = normalizeProxyUrl(value);
  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    return 'the proxy URL must start with http:// or https://';
  }
  if (url.includes('\r') || url.includes('\n')) {
    return 'the proxy URL must not contain line breaks';
  }
  if (!URL.canParse(url)) {
    return 'the proxy URL cannot be parsed';
  }
  return null;
}

/**
 * Checks that `HTTP_PROXY` and `HTTPS_PROXY` are proxy URLs which Node.js can use. With `warn`, logs a warning for each one that is not; with `fatal`, stops Renovate instead.
 */
export function validateProxyEnv(
  env: NodeJS.ProcessEnv,
  mode: 'warn' | 'fatal',
): void {
  const problems = proxyUrlEnvVars.flatMap((variable): ProxyUrlProblem[] => {
    const problem = getProxyUrlProblem(env[variable]);
    return problem ? [{ variable, problem }] : [];
  });
  if (mode === 'warn') {
    for (const problem of problems) {
      logger.warn(
        problem,
        'Invalid proxy URL - Renovate v46 will stop at startup on it',
      );
    }
    return;
  }
  if (problems.length === 0) {
    return;
  }
  for (const problem of problems) {
    logger.fatal(problem, 'Invalid proxy URL');
  }
  process.exit(1);
}
