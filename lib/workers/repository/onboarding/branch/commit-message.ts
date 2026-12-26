import { isNonEmptyString } from '@sindresorhus/is';
import type { RenovateConfig } from '../../../../config/types.ts';
import { getInheritedOrGlobal } from '../../../../util/common.ts';
import { detectSemanticCommits } from '../../../../util/git/semantic.ts';
import { createConfigFileCommitMessage } from '../../model/commit-config-file.ts';

export async function getOnboardingCommitMessage(
  config: RenovateConfig,
  configFile: string,
): Promise<string> {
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
  return createConfigFileCommitMessage({ ...config, semanticCommits }, subject);
}
