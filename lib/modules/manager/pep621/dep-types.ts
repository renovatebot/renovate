import type { DepTypeMetadata } from '../types.ts';

export const knownDepTypes = [
  {
    depType: 'requires-python',
    description: 'The `requires-python` constraint from `[project]`',
  },
  {
    depType: 'project.dependencies',
    description: 'Listed under `[project.dependencies]`',
  },
  {
    depType: 'project.optional-dependencies',
    description: 'Listed under `[project.optional-dependencies]`',
  },
  {
    depType: 'dependency-groups',
    description: 'Listed under `[dependency-groups]` (PEP 735)',
  },
  {
    depType: 'build-system.requires',
    description: 'Listed under `[build-system.requires]`',
  },
  {
    depType: 'tool.pdm.dev-dependencies',
    description: 'Listed under `[tool.pdm.dev-dependencies]`',
  },
  {
    depType: 'tool.uv.dev-dependencies',
    description: 'Listed under `[tool.uv.dev-dependencies]`',
  },
  {
    depType: 'tool.uv.sources',
    description: 'Listed under `[tool.uv.sources]`',
  },
  {
    depType: 'uv.lock',
    description:
      'Transitive dependency resolved in `uv.lock`. Only extracted when vulnerability alerts are enabled, and only updated to remediate a vulnerability.',
  },
] as const satisfies readonly DepTypeMetadata[];

export const supportsDynamicDepTypesNote =
  'Hatch produces dynamic `depType` values for the table a dependency is listed in: `tool.hatch.envs.<env-name>` for environments, `tool.hatch.build` and `tool.hatch.build.targets.<target-name>` for build dependencies, and `tool.hatch.build.hooks.<hook-name>` and `tool.hatch.build.targets.<target-name>.hooks.<hook-name>` for build hook dependencies.';
