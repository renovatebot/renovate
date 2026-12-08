import type { DefaultedRenovateConfig } from '../../../config/types.ts';
import { checkOnboardingBranch } from '../onboarding/branch/index.ts';
import { mergeInheritedConfig } from './inherited.ts';
import { mergeRenovateConfig } from './merge.ts';

// istanbul ignore next
export async function getRepoConfig(
  config_: DefaultedRenovateConfig,
): Promise<DefaultedRenovateConfig> {
  let config = { ...config_ };
  config.baseBranch = config.defaultBranch;
  config = await mergeInheritedConfig(config);
  config = await checkOnboardingBranch(config);
  return await mergeRenovateConfig(config);
}
