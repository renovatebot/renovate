import type { DepTypeMetadata } from '../types.ts';

export const knownDepTypes = [
  {
    depType: 'compile',
    description:
      'Dependencies with the `compile` scope, an unknown scope, or no scope',
  },
  { depType: 'runtime', description: 'Dependencies with the `runtime` scope' },
  { depType: 'test', description: 'Dependencies with the `test` scope' },
  {
    depType: 'provided',
    description: 'Dependencies with the `provided` scope',
  },
  { depType: 'system', description: 'Dependencies with the `system` scope' },
] as const satisfies readonly DepTypeMetadata[];
