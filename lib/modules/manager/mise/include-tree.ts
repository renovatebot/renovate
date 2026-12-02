import upath from 'upath';
import { coerceArray } from '../../../util/array.ts';
import { readLocalFile } from '../../../util/fs/index.ts';
import {
  getMatchingFiles,
  resolveRelativePathToRoot,
} from '../../../util/fs/util.ts';
import { scm } from '../../platform/scm.ts';
import { configFileLocations, getConfigFilePattern } from './config-files.ts';
import { parseTomlFile } from './utils.ts';

/**
 * Remote `include` entries have a `<scheme>::` prefix, like `git::` or `oci::`.
 */
function isLocalInclude(include: string): boolean {
  return !include.includes('::');
}

/**
 * Get the mise config files which include `packageFileName` with a local
 * `include` entry. mise locks the tools of an included file in the lock file
 * of the config file which includes it, not in a lock file of its own.
 *
 * Absolute `include` paths are ignored, as they point outside the repository.
 *
 * @see https://mise.jdx.dev/configuration.html#include
 */
export async function getIncludingConfigFiles(
  packageFileName: string,
): Promise<string[]> {
  const fileList = await scm.getFileList();
  const configFiles = new Set(
    configFileLocations.flatMap((location) =>
      getMatchingFiles(getConfigFilePattern(location), fileList),
    ),
  );
  configFiles.delete(packageFileName);

  const includingConfigFiles: string[] = [];
  for (const configFile of configFiles) {
    const content = await readLocalFile(configFile, 'utf8');
    if (!content) {
      continue;
    }
    const misefile = parseTomlFile(content, configFile);
    if (
      coerceArray(misefile?.include)
        .map((include) => include.trim())
        .filter(
          (include) => isLocalInclude(include) && !upath.isAbsolute(include),
        )
        .some(
          (include) =>
            resolveRelativePathToRoot(configFile, include) === packageFileName,
        )
    ) {
      includingConfigFiles.push(configFile);
    }
  }
  return includingConfigFiles;
}
