import { type Node, type RootNode, parseStrict } from 'jsonc-morph';
import { regEx } from '../regex.ts';

export type KeyProblem = { type: 'empty' } | { type: 'duplicate'; key: string };

// Matches an escaped backslash, a valid surrogate pair escape, or a lone surrogate escape.
const surrogateEscape = regEx(
  /\\\\|\\u(?<high>d[89ab][0-9a-f]{2})\\u(?<low>d[c-f][0-9a-f]{2})|\\u(?<lone>d[89a-f][0-9a-f]{2})/gi,
);
const placeholderBase = 0xf0000;
const placeholderEnd = placeholderBase + 0x7ff;

/**
 * `jsonc-morph` rejects lone surrogate escapes, which are valid for `JSON.parse`.
 * Each one is swapped for a distinct private use character, which `restoreSurrogates` reverts.
 */
function replaceLoneSurrogates(jsonString: string): string {
  return jsonString.replace(
    surrogateEscape,
    (match, _high, _low, lone?: string) =>
      lone
        ? String.fromCodePoint(
            placeholderBase + Number.parseInt(lone, 16) - 0xd800,
          )
        : match,
  );
}

function restoreSurrogates(key: string): string {
  return Array.from(key, (char) => {
    const codePoint = char.codePointAt(0)!;
    return codePoint >= placeholderBase && codePoint <= placeholderEnd
      ? String.fromCharCode(codePoint - placeholderBase + 0xd800)
      : char;
  }).join('');
}

function parseJsonString(jsonString: string): RootNode {
  try {
    return parseStrict(jsonString);
  } catch {
    return parseStrict(replaceLoneSurrogates(jsonString));
  }
}

function findInNode(node: Node): KeyProblem | undefined {
  const obj = node.asObject();
  if (obj) {
    const seen = new Set<string>();
    for (const prop of obj.properties()) {
      const name = prop.nameOrThrow().decodedValue();
      if (name === '') {
        return { type: 'empty' };
      }
      const problem = findInNode(prop.valueOrThrow());
      if (problem) {
        return problem;
      }
      if (seen.has(name)) {
        return { type: 'duplicate', key: restoreSurrogates(name) };
      }
      seen.add(name);
    }
    return undefined;
  }

  const arr = node.asArray();
  if (arr) {
    for (const element of arr.elements()) {
      const problem = findInNode(element);
      if (problem) {
        return problem;
      }
    }
  }
  return undefined;
}

/**
 * Returns the first empty or duplicated object key (decoded, in document order) of a valid JSON string, or `undefined` if there is none.
 * Values are visited before the duplicate check of their own key.
 */
export function findKeyProblem(jsonString: string): KeyProblem | undefined {
  return findInNode(parseJsonString(jsonString).valueOrThrow());
}
