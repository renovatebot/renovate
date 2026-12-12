import { z } from 'zod/v4';
import { regEx } from '../../../util/regex.ts';
import { Json } from '../../../util/schema-utils/index.ts';

export const EksAddonsFilter = Json.pipe(
  z.object({
    addonName: z
      .string()
      .nonempty()
      .regex(regEx('^[a-z0-9][a-z0-9-]*[a-z0-9]$')),
    kubernetesVersion: z
      .string()
      // oxlint-disable-next-line renovate/prefer-versioning-helpers -- EKS addon lookups need exactly the `major.minor` Kubernetes release, which no versioning models
      .regex(regEx('^(?<major>\\d+)\\.(?<minor>\\d+)$'))
      .optional(),
    default: z
      .union([z.boolean(), z.string().transform((value) => value === 'true')])
      .optional(),
    region: z.string().optional(),
    profile: z.string().optional(),
  }),
);

export type EksAddonsFilter = z.infer<typeof EksAddonsFilter>;

// the fields of https://docs.aws.amazon.com/eks/latest/APIReference/API_DescribeAddonVersions.html#API_DescribeAddonVersions_ResponseSyntax which Renovate uses
export const DescribeAddonVersionsResponse = z.object({
  addons: z
    .array(
      z.object({
        addonVersions: z
          .array(
            z.object({
              addonVersion: z.string().optional(),
              compatibilities: z
                .array(
                  z.object({
                    clusterVersion: z.string().optional(),
                    defaultVersion: z.boolean().optional(),
                  }),
                )
                .optional(),
            }),
          )
          .optional(),
      }),
    )
    .optional(),
});
