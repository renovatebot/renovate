import { isNonEmptyString } from '@sindresorhus/is';
import type { DefaultedRenovateConfig } from '../../../../config/types.ts';
import { getInheritedOrGlobal } from '../../../../util/common.ts';
import { createConfigFileCommitMessage } from '../../model/commit-config-file.ts';

export function getOnboardingCommitMessage(
  config: DefaultedRenovateConfig,
  configFile: string,
): string {
  const onboardingCommitMessage = getInheritedOrGlobal(
    'onboardingCommitMessage',
  );
  const subject = isNonEmptyString(onboardingCommitMessage)
    ? onboardingCommitMessage
    : `add ${configFile}`;

  return createConfigFileCommitMessage(config, subject);
}
