import { regEx } from '../../../util/regex.ts';

// A YAML comment starts with `#` preceded by whitespace; quoted values may
// contain ` #`, so they are matched as a whole before the comment is stripped.
export const newBlockRegEx = regEx(
  /^\s*-\s*(?:(?<key>\w+):\s*(?<value>"[^"]*"|'[^']*'|.*?))(?:\s+#.*)?\s*$/,
);
export const blockLineRegEx = regEx(
  /^\s*(?:(?<key>\w+):\s*(?<value>"[^"]*"|'[^']*'|\S+))(?:\s+#.*)?\s*$/,
);
export const galaxyDepRegex = regEx(/[\w-]+\.[\w-]+/);
export const dependencyRegex = regEx(/^dependencies:/);
export const galaxyRegEx = regEx(
  /^\s+["']?(?<packageName>[\w.]+)["']?:\s*["']?(?<version>.+?)["']?\s*(?:\s#.*)?$/,
);
export const nameMatchRegex = regEx(
  /(?<source>(?:(?:git\+)?(?:(?:git|ssh|https?):\/\/)?(?:.*@)?(?<hostname>[\w.-]+)(?:(?::\d+)?\/|:))(?<depName>[\w./-]+)(?:\.git)?)(?:,(?<version>[\w.]*))?/,
);
