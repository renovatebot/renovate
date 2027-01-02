import type { DepTypeMetadata } from '../types.ts';

export const knownDepTypes = [
  { depType: 'from', description: 'A package version set with `from`' },
  {
    depType: 'majorVersion',
    description: 'A package version set with `majorVersion`',
  },
  {
    depType: 'minorVersion',
    description: 'A package version set with `minorVersion`',
  },
  {
    depType: 'exactVersion',
    description: 'A package version set with `exactVersion`',
  },
  { depType: 'version', description: 'A package version set with `version`' },
] as const satisfies readonly DepTypeMetadata[];
