import upath from 'upath';
import { coerceArray } from '../../../util/array.ts';
import { readLocalFile } from '../../../util/fs/index.ts';
import { getMatchingFiles } from '../../../util/fs/util.ts';
import { regEx } from '../../../util/regex.ts';
import { scm } from '../../platform/scm.ts';
import { configFileLocations, getConfigFilePattern } from './config-files.ts';
import { parseTomlFile } from './utils.ts';

const remoteIncludeRegex = regEx(/^(?:git|oci|zip)::/);

/**
 * Resolves a local `include` entry of `configFile` to a repository path, or
 * returns `null` for a remote or absolute entry.
 */
function resolveLocalInclude(
  configFile: string,
  include: string,
): string | null {
  if (remoteIncludeRegex.test(include) || upath.isAbsolute(include)) {
    return null;
  }
  return upath.join(upath.dirname(configFile), include);
}

/**
 * Gets the mise config files which include `packageFileName` with a local `include` entry.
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
      coerceArray(misefile?.include).some(
        (include) =>
          resolveLocalInclude(configFile, include) === packageFileName,
      )
    ) {
      includingConfigFiles.push(configFile);
    }
  }
  return includingConfigFiles;
}
