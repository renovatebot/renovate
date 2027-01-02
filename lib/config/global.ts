import { configOptionDefaults } from '../config-option-defaults.generated.ts';
import type {
  InternalGlobalConfigOptions,
  RenovateConfig,
  RepoGlobalConfig,
} from './types.ts';

const globalConfigOptionDefaults: Record<string, unknown> =
  configOptionDefaults.globalConfig;

export class GlobalConfig {
  // TODO: once global config work is complete, add a test to make sure this list includes all options with globalOnly=true (#9603)
  static OPTIONS = [
    'allowCustomCrateGitRegistries',
    'allowCustomJuliaRegistries',
    'allowPlugins',
    'allowScripts',
    'allowShellExecutorForPostUpgradeCommands',
    'allowedCommands',
    'allowedEnv',
    'allowedHeaders',
    'allowedUnsafeExecutions',
    'autodiscoverRepoOrder',
    'autodiscoverRepoSort',
    'bbUseDevelopmentBranch',
    'binarySource',
    'cacheDir',
    'cacheHardTtlMinutes',
    'cachePrivatePackages',
    'cacheTtlOverride',
    'checkedBranches',
    'configFileNames',
    'containerbaseDir',
    'customEnvVariables',
    'dockerChildPrefix',
    'dockerCliOptions',
    'dockerMaxPages',
    'dockerSidecarImage',
    'dockerUser',
    'dryRun',
    'encryptedWarning',
    'endpoint',
    'executionTimeout',
    'exposeAllEnv',
    'gitTimeout',
    'githubTokenWarn',
    'goEnvFromHostRules',
    'httpCacheTtlDays',
    'ignorePrAuthor',
    'includeMirrors',
    'inheritConfigTrusted',
    'internalHostAccess',
    /** NOTE that this is not a config option, but an internal variable **/
    'localDir',
    'migratePresets',
    'onboarding',
    'onboardingAutoCloseAge',
    'onboardingBranch',
    'onboardingCommitMessage',
    'onboardingConfig',
    'onboardingConfigFileName',
    'onboardingNoDeps',
    'onboardingPrTitle',
    'platform',
    'prCacheSyncMaxPages',
    'presetCachePersistence',
    'productLinks',
    'rebaseAllOpenBranches',
    'repositoryCache',
    'repositoryCacheForceLocal',
    'repositoryCacheType',
    'requireConfig',
    's3Endpoint',
    's3PathStyle',
    'toolSettings',
    'urlReplacements',
    'userAgent',
  ] as const satisfies readonly (
    keyof RepoGlobalConfig | keyof InternalGlobalConfigOptions
  )[];

  /**
   * The options of `OPTIONS` which a `repositories[]` entry cannot override.
   */
  static NON_REPOSITORY_OPTIONS = [
    'urlReplacements',
  ] as const satisfies readonly (typeof GlobalConfig.OPTIONS)[number][];

  private static config: RepoGlobalConfig & InternalGlobalConfigOptions = {};

  static get(): RepoGlobalConfig & InternalGlobalConfigOptions;
  static get<
    Key extends keyof RepoGlobalConfig | keyof InternalGlobalConfigOptions,
  >(key: Key): Required<RepoGlobalConfig & InternalGlobalConfigOptions>[Key];
  static get<
    Key extends keyof RepoGlobalConfig | keyof InternalGlobalConfigOptions,
  >(
    key?: Key,
  ):
    | (RepoGlobalConfig & InternalGlobalConfigOptions)
    | Required<RepoGlobalConfig & InternalGlobalConfigOptions>[Key] {
    const defaultValue = key
      ? (globalConfigOptionDefaults[key] as Required<
          RepoGlobalConfig & InternalGlobalConfigOptions
        >[Key])
      : undefined;

    return key
      ? ((GlobalConfig.config[key] ?? defaultValue) as Required<
          RepoGlobalConfig & InternalGlobalConfigOptions
        >[Key])
      : GlobalConfig.config;
  }

  static set(
    config: RenovateConfig & RepoGlobalConfig & InternalGlobalConfigOptions,
  ): RenovateConfig {
    GlobalConfig.reset();

    const result = { ...config };
    for (const option of GlobalConfig.OPTIONS) {
      GlobalConfig.config[option] = config[option] as never;
      delete result[option];
    }

    return result;
  }

  static reset(): void {
    GlobalConfig.config = {};
  }
}

/**
 * Sets the global options which HTTP requests consult, for the requests made before the full global config is set.
 */
export function setHttpGlobalConfig(
  config: RenovateConfig & RepoGlobalConfig,
): void {
  GlobalConfig.set({
    allowedHeaders: config.allowedHeaders,
    endpoint: config.endpoint,
    internalHostAccess: config.internalHostAccess,
    platform: config.platform,
    userAgent: config.userAgent,
  });
}
