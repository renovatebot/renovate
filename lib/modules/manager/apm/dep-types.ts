import type { DepTypeMetadata } from '../types.ts';

export const knownDepTypes = [
  { depType: 'apm', description: 'Listed under `dependencies.apm`' },
  { depType: 'apm-dev', description: 'Listed under `devDependencies.apm`' },
] as const satisfies readonly DepTypeMetadata[];
