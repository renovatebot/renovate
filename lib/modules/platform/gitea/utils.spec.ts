import { partial } from '~test/util.ts';
import { CONFIG_GIT_URL_UNAVAILABLE } from '../../../constants/error-messages.ts';
import type { PRMergeMethod, Repo } from './schema.ts';
import {
  getMergeMethod,
  getRepoUrl,
  matchesBranchProtection,
  trimTrailingApiPath,
  usableRepo,
} from './utils.ts';

describe('modules/platform/gitea/utils', () => {
  const mockRepo = partial<Repo>({
    allow_rebase: true,
    clone_url: 'https://forgejo.renovatebot.com/some/repo.git',
    ssh_url: 'git@forgejo.renovatebot.com/some/repo.git',
    default_branch: 'master',
    full_name: 'some/repo',
    permissions: {
      pull: true,
      push: true,
      admin: false,
    },
    has_pull_requests: true,
  });

  it('trimTrailingApiPath', () => {
    expect(trimTrailingApiPath('https://forgejo.renovatebot.com/api/v1')).toBe(
      'https://forgejo.renovatebot.com/',
    );
    expect(trimTrailingApiPath('https://forgejo.renovatebot.com/api/v1/')).toBe(
      'https://forgejo.renovatebot.com/',
    );
    expect(trimTrailingApiPath('https://forgejo.renovatebot.com/')).toBe(
      'https://forgejo.renovatebot.com/',
    );
    expect(trimTrailingApiPath('https://forgejo.renovatebot.com')).toBe(
      'https://forgejo.renovatebot.com',
    );
    expect(
      trimTrailingApiPath('https://forgejo.renovatebot.com/api/forgejo/api/v1'),
    ).toBe('https://forgejo.renovatebot.com/api/forgejo/');
  });

  describe('getRepoUrl', () => {
    it('should abort when endpoint is not valid', () => {
      expect.assertions(1);
      expect(() => getRepoUrl(mockRepo, 'endpoint', 'abc', 'gitea')).toThrow(
        CONFIG_GIT_URL_UNAVAILABLE,
      );
    });
  });

  it.each`
    value             | expected
    ${'auto'}         | ${null}
    ${undefined}      | ${null}
    ${'fast-forward'} | ${'rebase'}
    ${'merge-commit'} | ${'merge'}
    ${'rebase'}       | ${'rebase-merge'}
    ${'squash'}       | ${'squash'}
  `('getMergeMethod("$value") == "$expected"', ({ value, expected }) => {
    expect(getMergeMethod(value, new Set())).toBe(expected);
  });

  describe('getMergeMethod("fast-forward") with allowedMergeMethods', () => {
    it('returns "fast-forward-only" when repo allows only fast-forward-only', () => {
      const allowedMergeMethods = new Set<PRMergeMethod>(['fast-forward-only']);
      expect(getMergeMethod('fast-forward', allowedMergeMethods)).toBe(
        'fast-forward-only',
      );
    });

    it('returns "rebase" when repo allows only rebase', () => {
      const allowedMergeMethods = new Set<PRMergeMethod>(['rebase']);
      expect(getMergeMethod('fast-forward', allowedMergeMethods)).toBe(
        'rebase',
      );
    });

    it('prefers "fast-forward-only" when repo allows both', () => {
      const allowedMergeMethods = new Set<PRMergeMethod>([
        'fast-forward-only',
        'rebase',
      ]);
      expect(getMergeMethod('fast-forward', allowedMergeMethods)).toBe(
        'fast-forward-only',
      );
    });

    it('returns "rebase" when allowedMergeMethods is empty', () => {
      expect(getMergeMethod('fast-forward', new Set())).toBe('rebase');
    });
  });

  describe('usableRepo', () => {
    it('should return true when repo is usable', () => {
      expect(usableRepo(mockRepo)).toBe(true);
    });

    it('should return false when repo lacks permissions', () => {
      expect(
        usableRepo({
          ...mockRepo,
          permissions: { pull: false, push: false, admin: true },
        }),
      ).toBe(false);
      expect(
        usableRepo({
          ...mockRepo,
          permissions: { pull: true, push: false, admin: true },
        }),
      ).toBe(false);
    });

    it('should return false when repo has disabled pull requests', () => {
      expect(usableRepo({ ...mockRepo, has_pull_requests: false })).toBe(false);
    });
  });

  describe('matchesBranchProtection', () => {
    it.each`
      rule                                           | branchName           | expected
      ${{ rule_name: 'main' }}                       | ${'main'}            | ${true}
      ${{ rule_name: 'Main' }}                       | ${'main'}            | ${true}
      ${{ rule_name: 'main' }}                       | ${'main2'}           | ${false}
      ${{ branch_name: 'main' }}                     | ${'main'}            | ${true}
      ${{ rule_name: 'main', branch_name: 'other' }} | ${'main'}            | ${true}
      ${{ rule_name: null, branch_name: null }}      | ${'main'}            | ${false}
      ${{ rule_name: '' }}                           | ${'main'}            | ${false}
      ${{ rule_name: 'release/*' }}                  | ${'release/1.0'}     | ${true}
      ${{ rule_name: 'release/*' }}                  | ${'release/1.0/fix'} | ${false}
      ${{ rule_name: 'release/**' }}                 | ${'release/1.0/fix'} | ${true}
      ${{ rule_name: 'release/*' }}                  | ${'Release/1.0'}     | ${false}
      ${{ rule_name: '{main,master}' }}              | ${'master'}          | ${true}
      ${{ rule_name: 'v[0-9]' }}                     | ${'v1'}              | ${true}
      ${{ rule_name: 'ma?n' }}                       | ${'main'}            | ${true}
      ${{ rule_name: '*' }}                          | ${'.hidden'}         | ${true}
      ${{ rule_name: 'release**' }}                  | ${'release/1.0'}     | ${true}
      ${{ rule_name: 'release**' }}                  | ${'release'}         | ${true}
      ${{ rule_name: 'release**' }}                  | ${'main'}            | ${false}
      ${{ rule_name: '**/main' }}                    | ${'team/a/main'}     | ${true}
      ${{ rule_name: '**/main' }}                    | ${'main'}            | ${false}
      ${{ rule_name: 'release*' }}                   | ${'release/1.0'}     | ${false}
      ${{ rule_name: 'release?1' }}                  | ${'release/1'}       | ${false}
      ${{ rule_name: 'v[!0-9]' }}                    | ${'v1'}              | ${false}
      ${{ rule_name: 'v[!0-9]' }}                    | ${'vx'}              | ${true}
      ${{ rule_name: 'v[^x]' }}                      | ${'vx'}              | ${true}
      ${{ rule_name: 'v[!^x]' }}                     | ${'v^'}              | ${false}
      ${{ rule_name: 'v[\\d]' }}                     | ${'vd'}              | ${true}
      ${{ rule_name: 'v1.*' }}                       | ${'v1x0'}            | ${false}
      ${{ rule_name: '*,v}' }}                       | ${'a,v}'}            | ${true}
      ${{ rule_name: 'a\\{b' }}                      | ${'a{b'}             | ${true}
      ${{ rule_name: '{main' }}                      | ${'{main'}           | ${true}
      ${{ rule_name: '{main' }}                      | ${'main'}            | ${false}
    `(
      'matches $branchName against $rule: $expected',
      ({ rule, branchName, expected }) => {
        expect(matchesBranchProtection(rule, branchName)).toBe(expected);
      },
    );
  });
});
