import type { DepTypeMetadata } from '../types.ts';

export const knownDepTypes = [
  {
    depType: 'tool-constraint',
    description:
      'A tool listed under `constraints`, at the top level or in a `packageRules` entry',
  },
  {
    depType: 'constraint',
    description:
      'Any other name listed under `constraints`, which Renovate does not update',
  },
] as const satisfies readonly DepTypeMetadata[];
