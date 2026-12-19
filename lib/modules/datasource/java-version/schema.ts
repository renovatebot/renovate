import { z } from 'zod/v4';
import { LooseArray, Nullish } from '../../../util/schema-utils/index.ts';
import { MaybeTimestamp } from '../../../util/timestamp.ts';

export const AdoptiumJavaVersion = z.object({
  semver: z.string(),
});

export const AdoptiumJavaResponse = z.object({
  versions: LooseArray(AdoptiumJavaVersion).optional(),
});

export type AdoptiumJavaResponse = z.infer<typeof AdoptiumJavaResponse>;

export const MiseJavaRelease = z.object({
  // a UTC time without an offset
  created_at: MaybeTimestamp,
  features: Nullish(z.array(z.string())),
  image_type: z.string(),
  vendor: z.string(),
  version: z.string(),
});

export type MiseJavaRelease = z.infer<typeof MiseJavaRelease>;
export const AdoptiumAvailableReleases = z.object({
  available_lts_releases: z.array(z.number()),
});

export type AdoptiumAvailableReleases = z.infer<
  typeof AdoptiumAvailableReleases
>;
