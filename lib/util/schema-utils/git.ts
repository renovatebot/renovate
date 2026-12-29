import { z } from 'zod/v4';
import { regEx } from '../regex.ts';

/**
 * A full git object name: 40 hex characters in SHA-1 and 64 in SHA-256
 * repositories.
 */
export const longShaPattern = '(?:[a-f0-9]{40}|[a-f0-9]{64})';

export const LongCommitSha = z
  .string()
  .regex(regEx(`^${longShaPattern}$`))
  .brand('LongCommitSha');
export type LongCommitSha = z.infer<typeof LongCommitSha>;

export function isLongCommitSha(value: unknown): value is LongCommitSha {
  return LongCommitSha.safeParse(value).success;
}

const shortCommitShaRegex = regEx(/^[a-f0-9]{6,7}$/);

/**
 * An abbreviated commit SHA of 6 or 7 hex characters.
 */
export function isShortCommitSha(value: string): boolean {
  return shortCommitShaRegex.test(value);
}

export function toLongCommitSha(value: unknown): LongCommitSha {
  if (!isLongCommitSha(value)) {
    throw new Error(`Invalid long commit SHA: ${String(value)}`);
  }
  return value;
}
