import type { DepTypeMetadata } from '../types.ts';

export const knownDepTypes = [
  {
    depType: 'dependencies:direct',
    description: 'A direct dependency of an application',
  },
  {
    depType: 'dependencies:indirect',
    description: 'An indirect dependency of an application',
  },
  {
    depType: 'test-dependencies:direct',
    description: 'A direct test dependency of an application',
  },
  {
    depType: 'test-dependencies:indirect',
    description: 'An indirect test dependency of an application',
  },
  {
    depType: 'dependencies',
    description: 'A dependency of a package',
  },
  {
    depType: 'test-dependencies',
    description: 'A test dependency of a package',
  },
  {
    depType: 'elm-version',
    description:
      'The `elm-version` field, looked up as `elm/compiler` GitHub tags',
  },
] as const satisfies readonly DepTypeMetadata[];
