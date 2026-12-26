import type { DepTypeMetadata } from '../types.ts';

export const knownDepTypes = [
  {
    depType: 'default',
    description:
      "Listed in the top-level `{deps, [...]}` tuple (rebar3's `default` profile)",
  },
  {
    depType: 'test',
    description: 'Listed under the `test` profile',
  },
] as const satisfies readonly DepTypeMetadata[];

export const supportsDynamicDepTypesNote =
  'Any other rebar3 profile name is also used as a `depType`, so `{profiles, [{docs, [{deps, [...]}]}]}` yields `depType=docs`.';
