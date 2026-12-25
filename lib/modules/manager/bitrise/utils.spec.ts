import { BitriseDatasource } from '../../datasource/bitrise/index.ts';
import { GitTagsDatasource } from '../../datasource/git-tags/index.ts';
import { parseStep } from './utils.ts';

describe('modules/manager/bitrise/utils', () => {
  describe('parseStep()', () => {
    it('returns null on an empty string', () => {
      expect(parseStep('')).toBeNull();
    });

    it('returns dependency for step', () => {
      expect(parseStep('restore-gradle-cache@1.1.2')).toEqual({
        currentValue: '1.1.2',
        datasource: BitriseDatasource.id,
        packageName: 'restore-gradle-cache',
        replaceString: 'restore-gradle-cache@1.1.2',
      });
    });

    it('parses missing version', () => {
      expect(parseStep('share-pipeline-variable')).toEqual({
        datasource: BitriseDatasource.id,
        packageName: 'share-pipeline-variable',
        replaceString: 'share-pipeline-variable',
        skipReason: 'unspecified-version',
      });
    });

    it('parses git reference with SSH clone URL', () => {
      expect(
        parseStep('git::git@github.com:bitrise-steplib/steps-script.git@1.1.5'),
      ).toEqual({
        currentValue: '1.1.5',
        datasource: GitTagsDatasource.id,
        packageName: 'git@github.com:bitrise-steplib/steps-script.git',
        replaceString:
          'git::git@github.com:bitrise-steplib/steps-script.git@1.1.5',
      });
    });

    it('parses git reference with SSH clone URL and missing version', () => {
      expect(
        parseStep('git::git@github.com:bitrise-steplib/steps-script.git'),
      ).toEqual({
        datasource: BitriseDatasource.id,
        packageName: 'git::git@github.com:bitrise-steplib/steps-script.git',
        replaceString: 'git::git@github.com:bitrise-steplib/steps-script.git',
        skipReason: 'unspecified-version',
      });
    });
  });
});
