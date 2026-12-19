import upath from 'upath';
import { z } from 'zod/v4';
import { readLocalDirectory, readLocalFile } from '../../../util/fs/index.ts';
import { coerceObject } from '../../../util/object.ts';
import { regEx } from '../../../util/regex.ts';
import { Toml } from '../../../util/schema-utils/index.ts';
import type { UpdateLockedConfig, UpdateLockedResult } from '../types.ts';

const records = z.record(z.string(), z.object({ version: z.string() }));
const lock = Toml.pipe(
  z.object({
    package: records.optional(),
    solution: z.record(z.string(), records).optional(),
  }),
);

function readVersions(
  content: string,
  versions: Map<string, Set<string>>,
): void {
  const data = lock.parse(content);
  for (const solution of [
    coerceObject(data.package),
    ...Object.values(coerceObject(data.solution)),
  ]) {
    for (const [id, record] of Object.entries(solution)) {
      // Alternate registries, paths, and Git sources carry a parenthesized source suffix.
      const [name, bucket, suffix] = id.split(' ');
      if (bucket && !suffix) {
        const seen = versions.get(name) ?? new Set<string>();
        seen.add(record.version);
        versions.set(name, seen);
      }
    }
  }
}

export function updateLockedDependency({
  lockFileContent,
  depName,
  newVersion,
}: UpdateLockedConfig): UpdateLockedResult {
  if (!lockFileContent) {
    return { status: 'unsupported' };
  }
  try {
    const versions = new Map<string, Set<string>>();
    readVersions(lockFileContent, versions);
    return {
      status: versions.get(depName)?.has(newVersion)
        ? 'already-updated'
        : 'unsupported',
    };
  } catch {
    return { status: 'update-failed' };
  }
}

export async function lockedPackages(root: string): Promise<{
  files: Map<string, string>;
  versions: Map<string, Set<string>>;
}> {
  const dir = upath.dirname(root);
  const files = new Map<string, string>();
  const versions = new Map<string, Set<string>>();
  for (const file of await readLocalDirectory(dir)) {
    if (
      file !== 'subrosa.lock' &&
      !regEx(/^subrosa\.[\w-]+\.lock$/).test(file)
    ) {
      continue;
    }
    const path = upath.join(dir, file);
    const content = await readLocalFile(path, 'utf8');
    if (!content) {
      throw new Error(`Could not read ${path}`);
    }
    files.set(path, content);
    readVersions(content, versions);
  }
  return { files, versions };
}
