import { logger } from '../../../logger/index.ts';
import { getCache } from '../../../util/cache/repository/index.ts';
import { getInheritedOrGlobal } from '../../../util/common.ts';

export function setReconfigureBranchCache(
  reconfigureBranchSha: string,
  isConfigValid: boolean,
  extractionSucceeded?: boolean,
): void {
  const cache = getCache();
  const reconfigureBranchCache = {
    reconfigureBranchSha,
    isConfigValid,
    ...(extractionSucceeded && { extractionSucceeded }),
    requireConfig: getInheritedOrGlobal('requireConfig'),
  };
  if (cache.reconfigureBranchCache) {
    logger.debug(
      {
        reconfigureBranchSha,
        isConfigValid,
      },
      'Update reconfigure branch cache',
    );
    logger.trace({ reconfigureBranchCache }, 'Update reconfigure branch cache');
  } else {
    logger.debug(
      {
        reconfigureBranchSha,
        isConfigValid,
      },
      'Create reconfigure branch cache',
    );
    logger.trace({ reconfigureBranchCache }, 'Create reconfigure branch cache');
  }
  cache.reconfigureBranchCache = reconfigureBranchCache;
}

export function deleteReconfigureBranchCache(): void {
  const cache = getCache();

  if (cache?.reconfigureBranchCache) {
    logger.debug('Delete reconfigure branch cache');
    delete cache.reconfigureBranchCache;
  }
}
