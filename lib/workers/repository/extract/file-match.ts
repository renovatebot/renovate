import type { RenovateConfig } from '../../../config/types.ts';
import { instrument } from '../../../instrumentation/index.ts';
import { logger } from '../../../logger/index.ts';
import { minimatch } from '../../../util/minimatch.ts';
import { matchRegexOrGlob } from '../../../util/string-match.ts';
import { safeStringify } from '../../../util/stringify.ts';

export function getIncludedFiles(
  fileList: string[],
  includePaths: string[],
): string[] {
  if (!includePaths?.length) {
    return [...fileList];
  }
  const matchers = includePaths.map((includePath) =>
    minimatch(includePath, { dot: true }),
  );
  return fileList.filter((file) =>
    includePaths.some(
      (includePath, index) =>
        file === includePath || matchers[index].match(file),
    ),
  );
}

export function filterIgnoredFiles(
  fileList: string[],
  ignorePaths: string[],
): string[] {
  if (!ignorePaths?.length) {
    return [...fileList];
  }
  const matchers = ignorePaths.map((ignorePath) =>
    minimatch(ignorePath, { dot: true }),
  );
  return fileList.filter(
    (file) =>
      !ignorePaths.some(
        (ignorePath, index) =>
          file.includes(ignorePath) || matchers[index].match(file),
      ),
  );
}

export function getFilteredFileList(
  config: RenovateConfig,
  fileList: string[],
): string[] {
  return instrument('getFilteredFileList', () => {
    const { includePaths, ignorePaths } = config;
    // TODO #22198

    let filteredList = getIncludedFiles(fileList, includePaths!);
    filteredList = filterIgnoredFiles(filteredList, ignorePaths!);
    return filteredList;
  });
}

/**
 * Returns the files of `allFiles` which match the `managerFilePatterns` of `config`.
 *
 * `filteredFileLists` holds the result of `getFilteredFileList()` per `includePaths` and `ignorePaths`, so callers which match the same file list for many managers filter it only once.
 */
export function getMatchingFiles(
  config: RenovateConfig,
  allFiles: string[],
  filteredFileLists: Record<string, string[]>,
): string[] {
  return instrument('getMatchingFiles', () => {
    const filterKey = safeStringify([config.includePaths, config.ignorePaths]);
    filteredFileLists[filterKey] ??= getFilteredFileList(config, allFiles);
    const fileList = filteredFileLists[filterKey];
    const { managerFilePatterns, manager } = config;
    let matchedFiles: string[] = [];
    // TODO: types (#22198)
    for (const pattern of managerFilePatterns!) {
      logger.debug(`Using file pattern: ${pattern} for manager ${manager!}`);
      matchedFiles = matchedFiles.concat(
        fileList.filter((file) => matchRegexOrGlob(file, pattern)),
      );
    }
    // filter out duplicates
    return [...new Set(matchedFiles)].sort();
  });
}
