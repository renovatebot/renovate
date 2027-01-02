import { isArray, isPlainObject } from '@sindresorhus/is';
import { z } from 'zod/v4';
import { coerceArray, toArray } from '../../../../util/array.ts';
import {
  LooseArray,
  LooseRecord,
} from '../../../../util/schema-utils/index.ts';

const TfPrimitive = z.union([z.string(), z.number(), z.boolean(), z.null()]);
type TfPrimitive = z.infer<typeof TfPrimitive>;

type TfLiteral = TfPrimitive | { [k: string]: TfLiteral } | TfLiteral[];

const tfLiteral: z.ZodType<TfLiteral> = z.lazy(() =>
  z.union([TfPrimitive, z.record(z.string(), tfLiteral), z.array(tfLiteral)]),
);

const NORMALIZE_KEYS = new Set([
  'metadata',
  'spec',
  'template',
  'job_template',
  'container',
  'init_container',
  'selector',
]);

function flatten(arr: TfLiteral[]): TfLiteral[] {
  return arr.flatMap((item) =>
    isArray(item) ? flatten(item) : [normalize(item)],
  );
}

function normalize(node: TfLiteral): TfLiteral {
  if (isArray(node)) {
    // Recursively flatten nested arrays
    return flatten(node);
  }

  if (isPlainObject(node)) {
    const out: Record<string, TfLiteral> = {};
    for (const [k, v] of Object.entries(node)) {
      let val = normalize(v);
      if (NORMALIZE_KEYS.has(k)) {
        val = isArray(val) ? val : [val];
      }
      out[k] = val;
    }
    return out;
  }

  return node;
}

function oneOrMany<T extends z.ZodType>(
  schema: T,
): z.ZodType<z.infer<T>[], z.input<T> | z.input<T>[]> {
  return z
    .union([schema, z.array(schema)])
    .transform((v): z.infer<T>[] => (isArray(v) ? v : [v]));
}

/**
 * Like `oneOrMany`, but invalid array elements are dropped instead of
 * failing the whole value.
 */
function looseOneOrMany<T extends z.ZodType>(
  schema: T,
): z.ZodType<z.infer<T>[]> {
  return z.union([LooseArray(schema), schema.transform((v) => [v])]);
}

/**
 * Merges `[{ a: x }, { a: y }]` into `{ a: [x, y] }`, the JSON form HCL
 * allows wherever an object of block labels is expected.
 */
function mergeLabels(value: unknown): unknown {
  if (!isArray<Record<string, unknown>>(value, isPlainObject)) {
    return value;
  }
  const merged = new Map<string, unknown[]>();
  for (const [label, body] of value.flatMap((item) => Object.entries(item))) {
    merged.set(label, [...coerceArray(merged.get(label)), ...toArray(body)]);
  }
  return Object.fromEntries(merged);
}

/**
 * Parses one level of block labels, dropping invalid labels and falling
 * back to `undefined` when the whole value is invalid.
 */
function labeledBlocks<T extends z.ZodType>(
  schema: T,
): z.ZodCatch<z.ZodOptional<z.ZodType<Record<string, z.infer<T>>>>> {
  return z
    .preprocess(mergeLabels, LooseRecord(z.string(), schema))
    .optional()
    .catch(undefined);
}

const TerraformRequiredProvider = z.object({
  source: z.string().optional(),
  version: z.string().optional(),
});

export type TerraformRequiredProvider = z.infer<
  typeof TerraformRequiredProvider
>;

const TerraformRequiredProviderBlock = LooseRecord(
  z.string(),
  z.union([TerraformRequiredProvider, z.string()]),
);

export type TerraformRequiredProviderBlock = z.infer<
  typeof TerraformRequiredProviderBlock
>;

const TerraformBlock = z.object({
  required_providers: looseOneOrMany(TerraformRequiredProviderBlock)
    .optional()
    .catch(undefined),
  required_version: z.string().optional().catch(undefined),
});

export type TerraformBlock = z.infer<typeof TerraformBlock>;

const TerraformModule = z.object({
  source: z.string().optional(),
  version: z.string().optional(),
});

export type TerraformModule = z.infer<typeof TerraformModule>;

const TerraformProvider = z.object({
  alias: z.string().optional(),
  version: z.string().optional(),
});

export type TerraformProvider = z.infer<typeof TerraformProvider>;

const TerraformHelmRelease = z.object({
  version: z.string().optional(),
  repository: z.string().optional(),
  chart: z.string().optional(),
});

export type TerraformHelmRelease = z.infer<typeof TerraformHelmRelease>;

const TerraformWorkspace = z.object({
  terraform_version: z.string().optional(),
});

export type TerraformWorkspace = z.infer<typeof TerraformWorkspace>;

const TerraformWorkspaceArray = looseOneOrMany(TerraformWorkspace);

const DockerSimpleInstance = z.record(z.string(), tfLiteral);
const DockerTaskSpec = z
  .object({
    container_spec: oneOrMany(DockerSimpleInstance).optional(),
  })
  .catchall(tfLiteral);
const DockerPortsSpec = z.record(z.string(), tfLiteral);
const DockerEndpointSpec = z
  .object({
    ports: oneOrMany(DockerPortsSpec).optional(),
  })
  .catchall(tfLiteral);

const DockerServiceInstance = z
  .object({
    name: z.string().optional(),
    task_spec: oneOrMany(DockerTaskSpec).optional(),
    endpoint_spec: oneOrMany(DockerEndpointSpec).optional(),
  })
  .catchall(tfLiteral);

const GenericResourceInstance = z.record(z.string(), tfLiteral);

const KubernetesInstance = tfLiteral.transform((orig) => {
  const n = normalize(orig);
  return isArray(n) ? n : [n];
});

const TerraformResources = z
  .object({
    helm_release: labeledBlocks(looseOneOrMany(TerraformHelmRelease)),
    docker_container: labeledBlocks(looseOneOrMany(DockerSimpleInstance)),
    docker_image: labeledBlocks(looseOneOrMany(DockerSimpleInstance)),
    docker_service: labeledBlocks(looseOneOrMany(DockerServiceInstance)),
    kubernetes_cron_job_v1: labeledBlocks(KubernetesInstance),
    kubernetes_cron_job: labeledBlocks(KubernetesInstance),
    kubernetes_daemon_set_v1: labeledBlocks(KubernetesInstance),
    kubernetes_daemonset: labeledBlocks(KubernetesInstance),
    kubernetes_deployment: labeledBlocks(KubernetesInstance),
    kubernetes_deployment_v1: labeledBlocks(KubernetesInstance),
    kubernetes_job: labeledBlocks(KubernetesInstance),
    kubernetes_job_v1: labeledBlocks(KubernetesInstance),
    kubernetes_pod: labeledBlocks(KubernetesInstance),
    kubernetes_pod_v1: labeledBlocks(KubernetesInstance),
    kubernetes_replication_controller: labeledBlocks(KubernetesInstance),
    kubernetes_replication_controller_v1: labeledBlocks(KubernetesInstance),
    kubernetes_stateful_set: labeledBlocks(KubernetesInstance),
    kubernetes_stateful_set_v1: labeledBlocks(KubernetesInstance),
    tfe_workspace: labeledBlocks(TerraformWorkspaceArray),
  })
  .catchall(labeledBlocks(looseOneOrMany(GenericResourceInstance)));

export type TerraformResources = z.infer<typeof TerraformResources>;

// Each top-level key falls back to `undefined` on its own, so one invalid
// block type does not drop the whole file.
export const TerraformDefinitionFile = z.object({
  terraform: looseOneOrMany(TerraformBlock).optional().catch(undefined),
  module: labeledBlocks(looseOneOrMany(TerraformModule)),
  resource: z
    .preprocess(mergeLabels, TerraformResources)
    .optional()
    .catch(undefined),
  data: labeledBlocks(labeledBlocks(tfLiteral)),
  provider: labeledBlocks(looseOneOrMany(TerraformProvider)),
});

export type TerraformDefinitionFile = z.infer<typeof TerraformDefinitionFile>;
