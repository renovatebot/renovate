import { z } from 'zod/v4';
import { Yaml } from '../../../util/schema-utils/index.ts';

export const CrowStep = z.object({
  image: z.string().optional(),
});

export const CrowStepWithName = CrowStep.extend({
  name: z.string(),
});

// Crow accepts both the map and the list form for every container section
const CrowStepList = z.union([
  z.record(z.string(), CrowStep),
  z.array(CrowStepWithName),
]);

export const CrowConfig = Yaml.pipe(
  z.object({
    pipeline: CrowStepList.optional(),
    steps: CrowStepList.optional(),
    clone: CrowStepList.optional(),
    services: CrowStepList.optional(),
  }),
);

export type CrowConfig = z.infer<typeof CrowConfig>;
export type CrowStep = z.infer<typeof CrowStep>;
