import { isString } from '@sindresorhus/is';
import type { AST } from 'toml-eslint-parser';
import { logger } from '../../../logger/index.ts';
import { findLocalSiblingOrParent } from '../../../util/fs/index.ts';
import { parseTOMLDocument } from '../../../util/toml.ts';
import { CrateDatasource } from '../../datasource/crate/index.ts';
import { api as versioning } from '../../versioning/cargo/index.ts';
import type {
  PackageDependency,
  PackageFileContent,
  UpdateDependencyConfig,
} from '../types.ts';
import { lockedPackages } from './locks.ts';

interface Entry {
  dep: PackageDependency<{ index: number }>;
  range?: [number, number];
}

type Path = (string | number)[];

function keys(key: AST.TOMLKey): string[] {
  return key.keys.map((part) =>
    part.type === 'TOMLBare' ? part.name : part.value,
  );
}

function entries(content: string): Entry[] {
  const found = new Map<string, Entry>();
  function visit(path: Path, node: AST.TOMLContentNode): void {
    const [root, second, third] = path;
    let offset: number;
    if (root === 'deps' || root === 'test-deps' || root === 'build-deps') {
      offset = 1;
    } else if (root === 'workspace') {
      if (path.length > 1 && second !== 'deps') {
        return;
      }
      offset = 2;
    } else if (root === 'crates' || root === 'domains') {
      if (path.length > 2 && third !== 'deps') {
        return;
      }
      offset = 3;
    } else {
      return;
    }
    const depName = path[offset];
    const rawIndex = path[offset + 1];
    const index = typeof rawIndex === 'number' ? rawIndex : 0;
    const field = path[offset + (typeof rawIndex === 'number' ? 2 : 1)];
    if (
      field !== undefined &&
      !['package', 'registry', 'path', 'member', 'git', 'version'].includes(
        String(field),
      )
    ) {
      return;
    }
    if (node.type === 'TOMLArray') {
      if (field === undefined) {
        node.elements.forEach((item, i) => visit([...path, i], item));
      }
      return;
    }
    let entry: Entry | undefined;
    if (isString(depName)) {
      const depType = path.slice(0, offset).join('.');
      const id = JSON.stringify([depType, depName, index]);
      entry = found.get(id);
      if (!entry) {
        entry = {
          dep: {
            depName,
            depType,
            datasource: CrateDatasource.id,
            managerData: { index },
          },
        };
        found.set(id, entry);
      }
    }
    if (node.type === 'TOMLInlineTable') {
      for (const row of node.body) {
        visit([...path, ...keys(row.key)], row.value);
      }
    } else if (entry && node.kind === 'string') {
      if (field === 'path' || field === 'member') {
        entry.dep.skipReason = 'path-dependency';
      } else if (field === 'git') {
        entry.dep.skipReason = 'git-dependency';
      } else if (field === 'registry' && node.value !== 'crates-io') {
        entry.dep.skipReason = 'unknown-registry';
      } else if (field === 'package') {
        entry.dep.packageName = node.value;
      } else if (field === 'version' || field === undefined) {
        entry.dep.currentValue = node.value;
        entry.range = node.range;
      }
    }
  }
  for (const section of parseTOMLDocument(content).body[0].body) {
    if (section.type === 'TOMLTable') {
      for (const row of section.body) {
        visit([...section.resolvedKey, ...keys(row.key)], row.value);
      }
    } else {
      visit(keys(section.key), section.value);
    }
  }
  for (const { dep } of found.values()) {
    if (!dep.currentValue && !dep.skipReason) {
      dep.skipReason = 'inherited-dependency';
    }
  }
  return [...found.values()];
}

export async function extractPackageFile(
  content: string,
  packageFile: string,
): Promise<PackageFileContent | null> {
  try {
    const deps = entries(content).map(({ dep }) => dep);
    if (!deps.length) {
      return null;
    }
    const root = await findLocalSiblingOrParent(packageFile, 'subrosa.lock');
    if (!root) {
      return { deps };
    }
    const locks = await lockedPackages(root);
    for (const dep of deps) {
      const versions = locks.versions.get(dep.packageName ?? dep.depName!);
      if (!dep.skipReason && dep.currentValue && versions) {
        const match = versioning.getSatisfyingVersion(
          [...versions],
          dep.currentValue,
        );
        if (match) {
          dep.lockedVersion = match;
        }
      }
    }
    return { deps, lockFiles: [...locks.files.keys()] };
  } catch (err) {
    logger.debug({ err, packageFile }, 'Cannot read subrosa manifest or lock');
    return null;
  }
}

export function updateDependency({
  fileContent,
  upgrade,
}: UpdateDependencyConfig<{ index: number }>): string | null {
  const match = entries(fileContent).find(
    ({ dep }) =>
      dep.depType === upgrade.depType &&
      dep.depName === upgrade.depName &&
      dep.managerData?.index === upgrade.managerData?.index &&
      dep.currentValue === upgrade.currentValue,
  );
  if (!match?.range || !upgrade.newValue) {
    return null;
  }
  const [start, end] = match.range;
  const replacement =
    fileContent[start] === "'" && !upgrade.newValue.includes("'")
      ? `'${upgrade.newValue}'`
      : JSON.stringify(upgrade.newValue);
  return fileContent.slice(0, start) + replacement + fileContent.slice(end);
}
