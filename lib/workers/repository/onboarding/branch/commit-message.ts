import { isNonEmptyString } from '@sindresorhus/is';
import type { RenovateConfig } from '../../../../config/types.ts';
import { getInheritedOrGlobal } from '../../../../util/common.ts';
import { detectSemanticCommits } from '../../../../util/git/semantic.ts';
import { createConfigFileCommitMessage } from '../../model/commit-config-file.ts';
import { getOnboardingPrTitle } from '../common.ts';

export async function getOnboardingCommitDetails(
  config: RenovateConfig,
  configFile: string,
): Promise<{ message: string; prTitle: string }> {
  const onboardingCommitMessage = getInheritedOrGlobal(
    'onboardingCommitMessage',
  );
  const subject = isNonEmptyString(onboardingCommitMessage)
    ? onboardingCommitMessage
    : `add ${configFile}`;

  let { semanticCommits } = config;
  if (semanticCommits === 'auto') {
    semanticCommits = await detectSemanticCommits();
  }
  const resolvedConfig = { ...config, semanticCommits };
  return {
    message: createConfigFileCommitMessage(resolvedConfig, subject),
    prTitle: getOnboardingPrTitle(resolvedConfig),
  };
}
