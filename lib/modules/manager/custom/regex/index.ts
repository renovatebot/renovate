import { isTruthy } from '@sindresorhus/is';
import upath from 'upath';
import type { Category } from '../../../../constants/index.ts';
import { logger } from '../../../../logger/index.ts';
import type { MaybePromise } from '../../../../types/index.ts';
import { regEx } from '../../../../util/regex.ts';
import type {
  ExtractConfig,
  PackageDependency,
  PackageFileContent,
} from '../../types.ts';
import { markDigestPinningUnsupported, validMatchFields } from '../utils.ts';
import { handleAny, handleCombination, handleRecursive } from './strategies.ts';
import type {
  PackageFileInfo,
  RegexExtractConfig,
  RegexManagerTemplates,
} from './types.ts';

export const categories: Category[] = ['custom'];

export const defaultConfig = {
  pinDigests: false,
};
export const supportedDatasources = ['*'];
export const displayName = 'Regex';

const newDigestRegex = regEx(/\bnewDigest\b/);

/**
 * Whether the `autoReplaceStringTemplate` writes `newDigest` and a
 * `currentDigest` capture group can extract it again.
 */
function canWriteDigest(config: ExtractConfig): boolean {
  return (
    !!config.autoReplaceStringTemplate &&
    newDigestRegex.test(config.autoReplaceStringTemplate) &&
    !!config.matchStrings?.some((matchString) =>
      matchString.includes('(?<currentDigest>'),
    )
  );
}

export function extractPackageFile(
  content: string,
  packageFile: string,
  config: ExtractConfig,
): MaybePromise<PackageFileContent | null> {
  let deps: PackageDependency[];

  // till this stage, packageFile is the full path
  // so we need to extract filename and dir before passing it for template.compile
  const packageFileName = upath.basename(packageFile);
  const packageFileDir = upath.dirname(packageFile);
  const packageFileInfo: PackageFileInfo = {
    packageFileDir,
    packageFileName,
    content,
    packageFile,
  };
  switch (config.matchStringsStrategy) {
    default:
    case 'any':
      deps = handleAny(config as RegexExtractConfig, packageFileInfo);
      break;
    case 'combination':
      deps = handleCombination(config as RegexExtractConfig, packageFileInfo);
      break;
    case 'recursive':
      deps = handleRecursive(config as RegexExtractConfig, packageFileInfo);
      break;
  }

  // filter all null values
  deps = deps.filter(isTruthy);
  if (deps.length) {
    const res: PackageFileContent & RegexManagerTemplates = {
      deps,
      matchStrings: config.matchStrings,
    };
    if (config.matchStringsStrategy) {
      res.matchStringsStrategy = config.matchStringsStrategy;
    }
    // copy over templates for autoreplace
    for (const field of validMatchFields.map(
      (f) => `${f}Template` as keyof RegexManagerTemplates,
    )) {
      if (config[field]) {
        res[field] = config[field];
      }
    }
    if (config.autoReplaceStringTemplate) {
      res.autoReplaceStringTemplate = config.autoReplaceStringTemplate;
    }
    if (!canWriteDigest(config)) {
      markDigestPinningUnsupported(deps);
    }
    return res;
  }
  logger.debug(
    { packageFile },
    'No dependencies found in file for custom regex manager',
  );

  return null;
}
