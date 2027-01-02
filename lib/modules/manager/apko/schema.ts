import { z } from 'zod/v4';
import { Json, Nullish, Yaml } from '../../../util/schema-utils/index.ts';

function numericArchToString(value: unknown): unknown {
  return typeof value === 'number' ? String(value) : value;
}

const optionalStrings = Nullish(z.array(z.string()));

const optionalArchs = Nullish(
  z.array(z.preprocess(numericArchToString, z.string())),
);

export const ApkoConfig = Yaml.pipe(
  z
    .object({
      contents: Nullish(
        z.object({
          repositories: optionalStrings,
          build_repositories: optionalStrings,
          packages: optionalStrings,
        }),
      ),
      include: Nullish(z.string()),
      archs: optionalArchs,
    })
    .refine(
      (config) => config.contents !== undefined || config.include !== undefined,
    ),
);

export type ApkoConfig = z.infer<typeof ApkoConfig>;

const ApkoLockPackage = z.object({
  name: z.string(),
  version: z.string(),
});

export type ApkoLockPackage = z.infer<typeof ApkoLockPackage>;

export const ApkoLock = Json.pipe(
  z.object({
    contents: z.object({
      packages: z.array(ApkoLockPackage),
    }),
  }),
);

export type ApkoLock = z.infer<typeof ApkoLock>;
