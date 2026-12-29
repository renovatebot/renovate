import { isPlainObject } from '@sindresorhus/is';
import type { HostRule } from '../types/host-rules.ts';
import { coerceArray } from '../util/array.ts';
import { getChildProcessEnv } from '../util/exec/env.ts';
import type { InterpolatorOptions } from '../util/interpolator.ts';
import {
  replaceInterpolatedValuesInObject,
  validateInterpolatedValues,
} from '../util/interpolator.ts';
import { coerceObject } from '../util/object.ts';
import { regEx } from '../util/regex.ts';
import { addSecretForSanitizing } from '../util/sanitize.ts';
import type { AllConfig, RenovateConfig } from './types.ts';

const namePattern = '[A-Za-z][A-Za-z0-9_]*';
const nameRegex = regEx(`^${namePattern}$`);
const secretTemplateRegex = regEx(`{{ *secrets\\.(${namePattern}) *}}`, 'g');
const variableTemplateRegex = regEx(
  `{{ *variables\\.(${namePattern}) *}}`,
  'g',
);
const envTemplateRegex = regEx(`{{ *env\\.(${namePattern}) *}}`, 'g');

export const options: Record<
  'secrets' | 'variables' | 'env',
  InterpolatorOptions
> = {
  secrets: {
    name: 'secrets',
    nameRegex,
    templateRegex: secretTemplateRegex,
  },
  variables: {
    name: 'variables',
    nameRegex,
    templateRegex: variableTemplateRegex,
  },
  env: {
    name: 'env',
    nameRegex,
    templateRegex: envTemplateRegex,
  },
};

function validateNestedInterpolatedValues<T extends 'secrets' | 'variables'>(
  config: AllConfig,
  key: T,
): void {
  validateInterpolatedValues(config[key], options[key]);
  if (config.repositories) {
    for (const repository of config.repositories) {
      if (isPlainObject(repository)) {
        validateInterpolatedValues(repository[key], options[key]);
      }
    }
  }
}

export function validateConfigSecretsAndVariables(
  config: RenovateConfig,
): void {
  validateNestedInterpolatedValues(config, 'secrets');
  validateNestedInterpolatedValues(config, 'variables');
}

interface ApplySecretsAndVariablesConfig {
  config: RenovateConfig;
  secrets?: RenovateConfig['secrets'];
  variables?: RenovateConfig['variables'];
  deleteSecrets?: boolean;
  deleteVariables?: boolean;
}

/**
 * Applies both variables and secrets to the Renovate config by interpolating values
 */
export function applySecretsAndVariablesToConfig(
  applyConfig: ApplySecretsAndVariablesConfig,
): RenovateConfig {
  const { config, deleteSecrets, deleteVariables } = applyConfig;
  const secrets = applyConfig.secrets ?? config.secrets;
  const variables = applyConfig.variables ?? config.variables;

  // Add all secrets to be sanitized
  if (isPlainObject(secrets)) {
    for (const secret of Object.values(secrets)) {
      addSecretForSanitizing(secret);
    }
  }

  const configWithVars = replaceInterpolatedValuesInObject(
    config,
    coerceObject(variables),
    options.variables,
    deleteVariables,
  );

  return replaceInterpolatedValuesInObject(
    configWithVars,
    coerceObject(secrets),
    options.secrets,
    deleteSecrets,
  );
}

/**
 * Applies `{{ env.X }}` to the administrator's own `hostRules`, using the same environment variables as templates.
 *
 * This must only be used on the global config, as otherwise a repository could read the administrator's `customEnvVariables`.
 *
 * It needs to be called before `applySecretsAndVariablesToConfig()`, so that secrets and variables referenced by `customEnvVariables` are resolved as well.
 */
export function applyEnvToGlobalHostRules(
  hostRules: HostRule[],
  globalConfig: AllConfig,
): HostRule[] {
  const env = {
    ...(globalConfig.exposeAllEnv ? process.env : getChildProcessEnv()),
    ...globalConfig.customEnvVariables,
  } as Record<string, string>;

  return coerceArray(
    replaceInterpolatedValuesInObject(
      { hostRules: [...hostRules] },
      env,
      options.env,
      false,
    ).hostRules,
  );
}
