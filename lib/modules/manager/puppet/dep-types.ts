import type { DepTypeMetadata } from '../types.ts';

export const knownDepTypes = [
  {
    depType: 'dependencies',
    description:
      'Listed under `dependencies` in `metadata.json`. Modules in a `Puppetfile` do not have a `depType`',
  },
] as const satisfies readonly DepTypeMetadata[];
