import { z } from 'zod/v4';
import { MaybeTimestamp, Timestamp } from '../../../util/timestamp.ts';

// https://go.dev/ref/mod#goproxy-protocol
export const VersionInfo = z.object({
  Version: z.string(),
  Time: MaybeTimestamp,
  // https://github.com/golang/go/blob/dd612356d8bfe352ec7812ce6c93c9fd2bc10c81/src/cmd/go/internal/modfetch/codehost/codehost.go#L93
  Origin: z
    .object({
      VCS: z.string().optional(),
      URL: z.string().optional(),
    })
    .optional(),
});

export type VersionInfo = z.infer<typeof VersionInfo>;

/**
 * The publication time of each version of a module, as served by a given Go proxy.
 */
export const VersionTimestamps = z.record(z.string(), Timestamp).catch({});

export type VersionTimestamps = z.infer<typeof VersionTimestamps>;

/**
 * The GitHub repository of a module which a Go proxy served, and the prefix of the module's tags if it is known.
 */
export const GithubTimestampSource = z.object({
  packageName: z.string(),
  registryUrl: z.string(),
  tagPrefix: z.string().optional(),
});

export type GithubTimestampSource = z.infer<typeof GithubTimestampSource>;

/**
 * The GitHub timestamp of a tag name: the publication time of its Release, else the time of the tag, or `null` if the repository has no tag of that name.
 */
export const GithubTagTimestamp = z.object({
  timestamp: Timestamp.nullable(),
});

export type GithubTagTimestamp = z.infer<typeof GithubTagTimestamp>;
