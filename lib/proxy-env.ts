import { isNonEmptyString, isString } from '@sindresorhus/is';
import { logger } from './logger/index.ts';

const proxyUrlEnvVars = ['HTTP_PROXY', 'HTTPS_PROXY'];

/**
 * Returns why Node.js cannot use `value` as a proxy URL, without repeating the value, as it may contain credentials.
 */
function getProxyUrlProblem(
  envVar: string,
  value: string | undefined,
): string | null {
  if (!isNonEmptyString(value)) {
    return null;
  }
  if (!value.startsWith('http://') && !value.startsWith('https://')) {
    return `Invalid ${envVar}: the proxy URL must start with http:// or https://`;
  }
  if (value.includes('\r') || value.includes('\n')) {
    return `Invalid ${envVar}: the proxy URL must not contain line breaks`;
  }
  if (!URL.canParse(value)) {
    return `Invalid ${envVar}: the proxy URL cannot be parsed`;
  }
  return null;
}

/**
 * Stops Renovate when `HTTP_PROXY` or `HTTPS_PROXY` is set to a value which Node.js cannot use as a proxy URL.
 */
export function validateProxyEnv(env: NodeJS.ProcessEnv): void {
  const problems = proxyUrlEnvVars
    .map((envVar) => getProxyUrlProblem(envVar, env[envVar]))
    .filter(isString);
  if (problems.length === 0) {
    return;
  }
  for (const problem of problems) {
    logger.fatal(problem);
  }
  process.exit(1);
}
