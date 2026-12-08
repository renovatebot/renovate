import validateNpmPackageName from 'validate-npm-package-name';
import { regEx } from '../../../../../util/regex.ts';

const packageSelector = regEx(
  /^(?<name>(?:@[a-z0-9._!~*'()-]+\/)?[a-z0-9._!~*'()-]+)(?:@(?<specifier>.*))?$/is,
);
const dependencyType = regEx(/:(?:peer|prod|optional)$/);

export function parsePackageSelector(
  selector: string,
): { name: string; specifier?: string } | null {
  const groups = packageSelector.exec(selector)?.groups;
  if (!groups || !validateNpmPackageName(groups.name).validForOldPackages) {
    return null;
  }
  return { name: groups.name, specifier: groups.specifier };
}

// https://github.com/pnpm/pnpm/blob/main/pnpm/docs/settings/dependency-resolution.md#override-key-syntax
export function getPnpmOverridePackageName(key: string): string | null {
  const selector = key.trim();
  let separator = -1;
  for (let i = 1; i < selector.length; i++) {
    // Greater-than can also start a version comparator, e.g. top@>=1>leaf.
    if (selector[i] === '>' && !' |@'.includes(selector.charAt(i - 1))) {
      if (separator !== -1) {
        return null;
      }
      separator = i;
    }
  }

  if (separator !== -1) {
    const parent = selector.slice(0, separator).trim();
    const parsed = parsePackageSelector(parent);
    if (!parsed || parsed.specifier === '' || parent.includes(':')) {
      return null;
    }
  }

  const target = selector.slice(separator + 1).trim();
  const untyped = target.replace(dependencyType, '');
  const parsed = parsePackageSelector(untyped);
  if (!parsed || untyped.includes(':')) {
    return null;
  }
  // An empty specifier is a convergence override, valid only on a single literal package.
  const singlePackage =
    separator === -1 && untyped === target && !parsed.name.includes('*');
  if (parsed.specifier === '' && !singlePackage) {
    return null;
  }
  return parsed.name;
}
