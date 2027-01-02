import type { DepTypeMetadata } from '../types.ts';

export const knownDepTypes = [
  {
    depType: 'dependencies',
    description: 'Every NuGet package in `paket.dependencies`',
  },
] as const satisfies readonly DepTypeMetadata[];
