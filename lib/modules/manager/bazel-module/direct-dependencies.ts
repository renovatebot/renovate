import { z } from 'zod/v4';
import { Json } from '../../../util/schema-utils/index.ts';
import { api as bazelVersioning } from '../../versioning/bazel-module/index.ts';
import type { DirectDependencyChange, Upgrade } from '../types.ts';
import { parseLiteralModuleRules } from './parser/index.ts';
import type { RuleFragment } from './parser/types.ts';
import { RuleToBazelModulePackageDep } from './rules.ts';

const RootGraph = Json.pipe(
  z.object({
    key: z.literal('<root>'),
    root: z.literal(true),
    dependencies: z.array(
      z.object({
        name: z.string().min(1),
        version: z.string(),
        originalVersion: z.string().optional(),
      }),
    ),
  }),
);

function isForcedVersion(override: RuleFragment, version: string): boolean {
  switch (override.rule) {
    case 'single_version_override': {
      const pin = override.children.version;
      return pin?.type === 'string' && pin.value === version;
    }
    case 'archive_override':
    case 'git_override':
    case 'local_path_override':
      // Archive, git and local path overrides use the empty module version.
      return version === '';
    default:
      return false;
  }
}

export function getDirectDependencyChanges(
  stdout: string,
  content: string,
  updatedDeps: Upgrade[],
): DirectDependencyChange[] | null {
  const graph = RootGraph.safeParse(stdout);
  if (!graph.success) {
    return null;
  }

  // Grouping extraction results loses duplicate bazel_dep declarations.
  const declarations = new Map<string, RuleFragment | null>();
  const overrides = new Map<string, RuleFragment | null>();
  for (const record of parseLiteralModuleRules(content)) {
    const { rule, children } = record;
    const isDeclaration = rule === 'bazel_dep';
    const name = isDeclaration ? children.name : children.module_name;
    if (name?.type !== 'string') {
      return null;
    }
    const byName = isDeclaration ? declarations : overrides;
    byName.set(name.value, byName.has(name.value) ? null : record);
  }

  const planned = new Set(updatedDeps.map(({ depName }) => depName));
  const seen = new Set<string>();
  const changes: DirectDependencyChange[] = [];
  for (const { name, version, originalVersion } of graph.data.dependencies) {
    if (seen.has(name)) {
      return null;
    }
    seen.add(name);
    if (originalVersion === undefined || originalVersion === version) {
      continue;
    }
    const override = overrides.get(name);
    if (override !== undefined) {
      // Bazel reports the original version even when an override forces the result.
      if (override && isForcedVersion(override, version)) {
        continue;
      }
      return null;
    }
    if (
      !originalVersion ||
      !version ||
      !bazelVersioning.isValid(originalVersion) ||
      !bazelVersioning.isValid(version) ||
      !bazelVersioning.isGreaterThan(version, originalVersion) ||
      planned.has(name)
    ) {
      return null;
    }

    const dep = RuleToBazelModulePackageDep.safeParse(declarations.get(name));
    if (!dep.success || dep.data.currentValue !== originalVersion) {
      return null;
    }
    changes.push({
      depName: name,
      currentValue: originalVersion,
      newValue: version,
    });
  }

  return changes.length ? changes : null;
}
