import jsonValidator from 'json-dup-key-validator';
import JSON5 from 'json5';
import stripJsonComments from 'strip-json-comments';
import upath from 'upath';
import { logger } from '../logger/index.ts';
import { parseJson } from '../util/common.ts';
import { regEx } from '../util/regex.ts';

type KeyProblem = { type: 'empty' } | { type: 'duplicate'; key: string };

const emptyKeyPrefix = 'Syntax error: empty string near ';
const duplicateKeyPrefix = 'Syntax error: duplicated keys "';
const duplicateKeySuffix = '" near ';
// `json-dup-key-validator` ends its message with a context of exactly 10 characters
const contextLength = 10;

/**
 * Returns the first empty or duplicated object key (decoded, in document order) of a syntactically valid JSON string.
 */
function findKeyProblem(jsonString: string): KeyProblem | undefined {
  const message = jsonValidator.validate(jsonString, false);
  if (message?.startsWith(emptyKeyPrefix)) {
    return { type: 'empty' };
  }
  if (message?.startsWith(duplicateKeyPrefix)) {
    const key = message.slice(
      duplicateKeyPrefix.length,
      message.length - duplicateKeySuffix.length - contextLength,
    );
    return { type: 'duplicate', key };
  }
  return undefined;
}

export function parseFileConfig(
  fileName: string,
  fileContents: string,
):
  | { success: true; parsedContents: unknown }
  | { success: false; validationError: string; validationMessage: string } {
  const fileType = upath.extname(fileName);

  if (fileType === '.json5') {
    try {
      return { success: true, parsedContents: JSON5.parse(fileContents) };
    } catch (err) {
      logger.debug({ fileName, fileContents }, 'Error parsing JSON5 file');
      const validationError = 'Invalid JSON5 (parsing failed)';
      const validationMessage = `JSON5.parse error: \`${err.message.replaceAll(
        '`',
        "'",
      )}\``;
      return {
        success: false,
        validationError,
        validationMessage,
      };
    }
  } else {
    // `json-dup-key-validator` is strict and rejects trailing commas, so we
    // strip them before validation. The actual parsing is handled by a lenient
    // JSONC parser which tolerates trailing commas.
    const jsonString = stripJsonComments(fileContents).replace(
      regEx(/,(?<trailing>\s*[}\]])/g),
      '$<trailing>',
    );
    try {
      JSON.parse(jsonString);
    } catch (err) {
      return {
        success: false,
        validationError: 'Invalid JSON (parsing failed)',
        validationMessage: err.message,
      };
    }
    const keyProblem = findKeyProblem(jsonString);
    if (keyProblem?.type === 'empty') {
      return {
        success: false,
        validationError: 'Invalid JSON (parsing failed)',
        validationMessage: 'Empty object keys are not supported',
      };
    }
    if (keyProblem?.type === 'duplicate') {
      return {
        success: false,
        validationError: 'Duplicate keys in JSON',
        validationMessage: `Duplicate key: ${keyProblem.key}`,
      };
    }
    try {
      return {
        success: true,
        parsedContents: parseJson(fileContents, fileName),
      };
    } catch (err) {
      logger.debug({ fileContents }, 'Error parsing renovate config');
      const validationError = 'Invalid JSON (parsing failed)';
      const validationMessage = `JSON.parse error:  \`${err.message.replaceAll(
        '`',
        "'",
      )}\``;
      return { success: false, validationError, validationMessage };
    }
  }
}
