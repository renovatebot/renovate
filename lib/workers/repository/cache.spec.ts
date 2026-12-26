import { fakeSha, partial, scm } from '~test/util.ts';
import * as _repoCache from '../../util/cache/repository/index.ts';
import type {
  BranchCache,
  RepoCacheData,
} from '../../util/cache/repository/types.ts';
import type { BranchConfig, BranchUpgradeConfig } from '../types.ts';
import { setBranchCache } from './cache.ts';

vi.mock('../../util/cache/repository/index.ts');

const repoCache = vi.mocked(_repoCache);

describe('workers/repository/cache', () => {
  describe('setBranchCache()', () => {
    it('records when a manager changed the targets in the branch', async () => {
      const cache = partial<RepoCacheData>({});
      repoCache.getCache.mockReturnValue(cache);

      await setBranchCache([
        {
          branchName: 'renovate/dep',
          manager: 'npm',
          baseBranch: 'main',
          upgrades: [],
          artifactTargetsChanged: true,
          artifactTargetFingerprint: 'final',
        },
      ]);

      expect(cache.branches?.[0].artifactTargetsChanged).toBeTrue();
      expect(cache.branches?.[0].artifactTargetFingerprint).toBe('final');
    });

    it.each([true, false])(
      'keeps the lookup fingerprint for a skipped retarget only if its commit matches (%s)',
      async (sameCommit) => {
        const cache = partial<RepoCacheData>({
          branches: [
            partial<BranchCache>({
              branchName: 'group',
              sha: fakeSha('old'),
              commitFingerprint: 'lookup',
            }),
          ],
        });
        repoCache.getCache.mockReturnValue(cache);
        scm.getBranchCommit.mockResolvedValueOnce(
          fakeSha(sameCommit ? 'old' : 'new'),
        );

        await setBranchCache([
          {
            branchName: 'group',
            baseBranch: 'main',
            manager: 'npm',
            upgrades: [],
            artifactTargetsChanged: true,
            artifactTargetFingerprint: 'final',
          },
        ]);

        expect(cache.branches?.[0].commitFingerprint).toBe(
          sameCommit ? 'lookup' : undefined,
        );
      },
    );

    it('strips credentials from cached upgrade fields', async () => {
      const cache = partial<RepoCacheData>({});
      repoCache.getCache.mockReturnValue(cache);
      const branches = partial<BranchConfig[]>([
        {
          branchName: 'renovate/dep-1.x',
          baseBranch: 'main',
          manager: 'npm',
          upgrades: [
            partial<BranchUpgradeConfig>({
              packageName: 'https://user:pass@registry.example.com/dep',
              sourceUrl: 'https://ghp_0123456789abcdef@github.com/org/repo',
              currentValue:
                'getReleases:https://user:pass@registry.example.com/dep',
              newValue: '2.0.0',
              depName: 'dep',
            }),
          ],
        },
      ]);

      await setBranchCache(branches);

      expect(cache.branches?.[0].upgrades?.[0]).toMatchObject({
        packageName: 'https://registry.example.com/dep',
        sourceUrl: 'https://github.com/org/repo',
        currentValue: 'getReleases:https://registry.example.com/dep',
        newValue: '2.0.0',
        depName: 'dep',
      });
    });
  });
});
