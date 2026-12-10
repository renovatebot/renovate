import JSON5 from 'json5';
import stripJsonComments from 'strip-json-comments';
import upath from 'upath';
import { logger } from '../logger/index.ts';
import { parseJson } from '../util/common.ts';
import { findKeyProblem } from '../util/json-duplicate-keys.ts';
import { regEx } from '../util/regex.ts';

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
    // The strict parser rejects trailing commas and comments, so we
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
