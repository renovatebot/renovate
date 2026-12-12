import type { DepTypeMetadata } from '../types.ts';

export const knownDepTypes = [
  { depType: 'imports', description: 'Listed under `imports`' },
  { depType: 'scopes', description: 'Listed under `scopes`' },
  { depType: 'tasks', description: 'A task command string under `tasks`' },
  {
    depType: 'tasks.command',
    description: 'The `command` of a task object under `tasks`',
  },
  {
    depType: 'compilerOptions.types',
    description: 'Listed under `compilerOptions.types`',
  },
  {
    depType: 'compilerOptions.jsxImportSource',
    description: 'Set in `compilerOptions.jsxImportSource`',
  },
  {
    depType: 'compilerOptions.jsxImportSourceTypes',
    description: 'Set in `compilerOptions.jsxImportSourceTypes`',
  },
  { depType: 'lint.plugins', description: 'Listed under `lint.plugins`' },
] as const satisfies readonly DepTypeMetadata[];

export const supportsDynamicDepTypesNote =
  'Dependencies from a `package.json` file use the `depType` values of the [npm manager](../npm/index.md#dependency-types).';
