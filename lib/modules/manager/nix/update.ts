import { logger } from '../../../logger/index.ts';
import { regEx } from '../../../util/regex.ts';
import { parseUrl } from '../../../util/url.ts';
import type { UpdateDependencyConfig } from '../types.ts';
import { archiveTarballUrl } from './url.ts';

type NixUpdateDependencyConfig = Pick<
  UpdateDependencyConfig,
  'fileContent' | 'upgrade'
>;

function replaceVersion(
  value: string,
  currentValue?: string,
  newValue?: string,
): string {
  if (
    !currentValue ||
    !newValue ||
    currentValue === newValue ||
    !value.includes(currentValue)
  ) {
    return value;
  }

  return value.replace(currentValue, newValue);
}

function updateFlakePath(
  url: string,
  currentValue?: string,
  newValue?: string,
  currentDigest?: string,
  newDigest?: string,
): string {
  const match = regEx(
    /^(?<prefix>(?:github|gitlab|sourcehut):[^/?#]+\/[^/?#]+\/)(?<ref>[^?#]+)(?<suffix>[?#].*)?$/,
  ).exec(url);
  if (!match?.groups) {
    return url;
  }

  let ref = replaceVersion(match.groups.ref, currentValue, newValue);
  if (
    currentDigest &&
    newDigest &&
    currentDigest !== newDigest &&
    ref === currentDigest
  ) {
    ref = newDigest;
  }

  return `${match.groups.prefix}${ref}${match.groups.suffix ?? ''}`;
}

function updateNixChannel(
  url: string,
  currentValue?: string,
  newValue?: string,
): string {
  const match = regEx(
    /^(?<prefix>https:\/\/(?:channels\.nixos\.org\/|nixos\.org\/channels\/))(?<channel>[^/?#]+)(?<suffix>\/nixexprs\.tar\.(?:xz|zst)(?:[?#].*)?)$/,
  ).exec(url);
  if (!match?.groups) {
    return url;
  }

  const channel = replaceVersion(match.groups.channel, currentValue, newValue);
  return `${match.groups.prefix}${channel}${match.groups.suffix}`;
}

function updateQueryParameter(
  url: string,
  parameter: string,
  updateValue: (value: string) => string,
): string {
  const queryStart = url.indexOf('?');
  const fragmentStart = url.indexOf('#');
  const queryIsInFragment = fragmentStart !== -1 && queryStart > fragmentStart;
  if (queryStart === -1 || queryIsInFragment) {
    return url;
  }

  const queryEnd = fragmentStart === -1 ? url.length : fragmentStart;
  const query = url.slice(queryStart, queryEnd);
  const match = regEx(`[?&]${RegExp.escape(parameter)}=(?<value>[^&]*)`).exec(
    query,
  );
  if (!match?.groups || match.index === undefined) {
    return url;
  }

  const value = match.groups.value;

  const updatedValue = updateValue(value);
  if (updatedValue === value) {
    return url;
  }

  const valueStart = queryStart + match.index + match[0].lastIndexOf(value);
  return `${url.slice(0, valueStart)}${updatedValue}${url.slice(valueStart + value.length)}`;
}

function updateUrl(
  oldUrl: string,
  currentValue?: string,
  newValue?: string,
  currentDigest?: string,
  newDigest?: string,
): string | null {
  const parsedUrl = parseUrl(oldUrl);
  if (!parsedUrl) {
    return null;
  }

  const archive = archiveTarballUrl.exec(oldUrl)?.groups;
  if (archive) {
    if (archive.ref === currentValue && newValue) {
      return `${archive.repository}/archive/${newValue}${archive.suffix}`;
    }
    return oldUrl;
  }

  let newUrl = oldUrl;
  newUrl = updateFlakePath(
    newUrl,
    currentValue,
    newValue,
    currentDigest,
    newDigest,
  );
  newUrl = updateNixChannel(newUrl, currentValue, newValue);

  newUrl = updateQueryParameter(newUrl, 'ref', (ref) =>
    replaceVersion(ref, currentValue, newValue),
  );
  newUrl = updateQueryParameter(newUrl, 'rev', (rev) =>
    currentDigest &&
    newDigest &&
    currentDigest !== newDigest &&
    rev === currentDigest
      ? newDigest
      : rev,
  );

  return newUrl;
}

function isRootInput(content: string, end: number): boolean {
  const nixSyntax = content
    .slice(0, end)
    .replace(
      regEx(/"(?:\\.|[^"\\])*"|''[\s\S]*?''|#[^\n]*|\/\*[\s\S]*?\*\//g),
      '',
    );
  const openingBraces: number[] = [];
  for (const match of nixSyntax.matchAll(regEx(/[{}]/g))) {
    if (match[0] === '{') {
      openingBraces.push(match.index);
    } else {
      openingBraces.pop();
    }
  }

  const isInputsBlock =
    openingBraces.length === 2 &&
    regEx(/(?:^|[;{])\s*inputs\s*=\s*$/).test(
      nixSyntax.slice(0, openingBraces[1]),
    );
  return openingBraces.length === 1 || isInputsBlock;
}

function findInputUrl(
  fileContent: string,
  patterns: RegExp[],
): RegExpMatchArray | null {
  return (
    patterns
      .flatMap((pattern) => [...fileContent.matchAll(pattern)])
      .find((match) => isRootInput(fileContent, match.index)) ?? null
  );
}

export function updateDependency({
  fileContent,
  upgrade,
}: NixUpdateDependencyConfig): string | null {
  const { depName, currentValue, newValue, currentDigest, newDigest } = upgrade;
  logger.trace({ depName, currentValue, newValue }, 'nix.updateDependency()');

  if (!depName) {
    logger.debug('No depName provided');
    return null;
  }

  const inputPrefix = '(?:inputs\\.)?';
  const directPattern = regEx(
    `^\\s*${inputPrefix}${RegExp.escape(depName)}\\.url\\s*=\\s*"(?<url>[^"]+)"`,
    'gm',
  );
  // Only match simple attribute sets where `url` is the first member. This
  // intentionally avoids trying to parse arbitrary Nix expressions with regex.
  const attrSetPattern = regEx(
    `^\\s*${inputPrefix}${RegExp.escape(depName)}\\s*=\\s*\\{\\s*url\\s*=\\s*"(?<url>[^"]+)"`,
    'gm',
  );
  const match = findInputUrl(fileContent, [directPattern, attrSetPattern]);

  if (!match?.groups || match.index === undefined) {
    logger.debug(`Could not find URL for dependency ${depName}`);
    return fileContent;
  }

  const oldUrl = match.groups.url;
  const newUrl = updateUrl(
    oldUrl,
    currentValue ?? undefined,
    newValue ?? undefined,
    currentDigest,
    newDigest ?? undefined,
  );
  if (newUrl === null) {
    logger.debug(`Could not parse URL for dependency ${depName}: ${oldUrl}`);
    return fileContent;
  }

  if (newUrl === oldUrl) {
    logger.trace({ depName, url: oldUrl }, 'No changes made to URL');
    return fileContent;
  }

  const urlStart = match.index + match[0].lastIndexOf(oldUrl);
  const updatedContent = `${fileContent.slice(0, urlStart)}${newUrl}${fileContent.slice(urlStart + oldUrl.length)}`;

  logger.debug({ depName, oldUrl, newUrl }, 'Successfully updated Nix flake');
  return updatedContent;
}
