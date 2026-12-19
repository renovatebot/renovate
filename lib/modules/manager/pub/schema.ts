import { z } from 'zod/v4';
import {
  LooseRecord,
  Nullish,
  Yaml,
} from '../../../util/schema-utils/index.ts';

const PubspecDependency = LooseRecord(
  z.string(),
  z.union([
    z.string(),
    z.object({
      version: z.string().optional(),
      path: z.string().optional(),
      git: z.union([
        z.string().optional(),
        z.object({
          url: z.string().optional(),
          ref: z.string().optional(),
          path: z.string().optional(),
          tag_pattern: z.string().optional(),
        }),
      ]),
      hosted: z.union([
        z.string().optional(),
        z.object({ name: z.string().optional(), url: z.string().optional() }),
      ]),
    }),
  ]),
);

export const Pubspec = Yaml.pipe(
  z.object({
    environment: z.object({ sdk: z.string(), flutter: z.string().optional() }),
    dependencies: PubspecDependency.optional(),
    dev_dependencies: PubspecDependency.optional(),
    resolution: Nullish(z.string()),
    workspace: Nullish(z.array(z.string())),
  }),
);

export type Pubspec = z.infer<typeof Pubspec>;

const PubspecLockPackage = z.object({
  source: z.string().optional(),
  version: z.string().optional(),
});

export const PubspecLock = Yaml.pipe(
  z.object({
    packages: LooseRecord(z.string(), PubspecLockPackage).optional(),
    sdks: z.object({
      dart: z.string(),
      flutter: z.string().optional(),
    }),
  }),
);

export type PubspecLock = z.infer<typeof PubspecLock>;
