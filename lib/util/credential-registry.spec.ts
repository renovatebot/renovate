import type { HostRule } from '../types/index.ts';
import type { CredentialRefresher } from './credential-registry.ts';
import { createCredentialRegistry } from './credential-registry.ts';
import * as hostRules from './host-rules.ts';
import { clearGlobalSanitizedSecretsList, sanitize } from './sanitize.ts';
import { toBase64 } from './string.ts';

describe('util/credential-registry', () => {
  const oldRule: HostRule = { matchHost: 'example.com', token: 'old-token' };
  const newRule: HostRule = { matchHost: 'example.com', token: 'new-token' };

  const refresher = vi.fn<CredentialRefresher>();

  beforeEach(() => {
    hostRules.clear();
    clearGlobalSanitizedSecretsList();
  });

  describe('get()', () => {
    it('returns the initial credentials', () => {
      const registry = createCredentialRegistry([oldRule], refresher);

      expect(registry.get()).toEqual([oldRule]);
      expect(registry.get()).toBe(registry.get());
      expect(refresher).not.toHaveBeenCalled();
    });
  });

  describe('refresh()', () => {
    it('is not set for static credentials', () => {
      const registry = createCredentialRegistry([oldRule]);

      expect(registry.get()).toEqual([oldRule]);
      expect(registry.refresh).toBeUndefined();
    });

    it('replaces the credentials', async () => {
      refresher.mockResolvedValueOnce([newRule]);
      const registry = createCredentialRegistry([oldRule], refresher);

      const res = await registry.refresh!({ stale: registry.get() });

      expect(res).toEqual([newRule]);
      expect(registry.get()).toBe(res);
    });

    it('shares one request between concurrent calls', async () => {
      const { promise, resolve } = Promise.withResolvers<HostRule[]>();
      refresher.mockReturnValueOnce(promise);
      const registry = createCredentialRegistry([oldRule], refresher);
      const stale = registry.get();

      const calls = Promise.all([
        registry.refresh!({ stale }),
        registry.refresh!({ stale }),
      ]);

      expect(registry.get()).toBe(stale);
      resolve([newRule]);
      await expect(calls).resolves.toEqual([[newRule], [newRule]]);
      expect(refresher).toHaveBeenCalledOnce();
    });

    it('does not request new credentials when the stale ones were already replaced', async () => {
      refresher.mockResolvedValueOnce([newRule]);
      const registry = createCredentialRegistry([oldRule], refresher);
      const stale = registry.get();
      await registry.refresh!({ stale });

      const res = await registry.refresh!({ stale });

      expect(res).toBe(registry.get());
      expect(res).toEqual([newRule]);
      expect(refresher).toHaveBeenCalledOnce();
    });

    it('can refresh again when the credentials are the same object', async () => {
      const rules = [oldRule];
      refresher.mockResolvedValue(rules);
      const registry = createCredentialRegistry(rules, refresher);
      const stale = registry.get();

      const first = await registry.refresh!({ stale });
      const second = await registry.refresh!({ stale: first });

      expect(first).not.toBe(stale);
      expect(second).not.toBe(first);
      expect(refresher).toHaveBeenCalledTimes(2);
    });

    it('keeps the credentials when the request fails and can try again', async () => {
      refresher.mockRejectedValueOnce(new Error('some-error'));
      refresher.mockResolvedValueOnce([newRule]);
      const registry = createCredentialRegistry([oldRule], refresher);
      const stale = registry.get();

      const results = await Promise.allSettled([
        registry.refresh!({ stale }),
        registry.refresh!({ stale }),
      ]);

      const failed = { status: 'rejected', reason: new Error('some-error') };
      expect(results).toEqual([failed, failed]);
      expect(refresher).toHaveBeenCalledOnce();
      expect(registry.get()).toBe(stale);
      await expect(registry.refresh!({ stale })).resolves.toEqual([newRule]);
    });

    it('can try again when the refresher throws synchronously', async () => {
      refresher.mockImplementationOnce(() => {
        throw new Error('some-error');
      });
      refresher.mockResolvedValueOnce([newRule]);
      const registry = createCredentialRegistry([oldRule], refresher);
      const stale = registry.get();

      await expect(registry.refresh!({ stale })).rejects.toThrow('some-error');

      await expect(registry.refresh!({ stale })).resolves.toEqual([newRule]);
    });
  });

  describe('sanitizing', () => {
    it('covers initial and refreshed secrets across repositories', async () => {
      refresher.mockResolvedValueOnce([
        { matchHost: 'example.com', username: 'user', password: 'new-pass' },
      ]);
      const registry = createCredentialRegistry([oldRule], refresher);

      await registry.refresh!({ stale: registry.get() });
      // happens between repositories
      hostRules.clear();

      expect(sanitize('old-token')).toBe('**redacted**');
      expect(sanitize('new-pass')).toBe('**redacted**');
      expect(sanitize(toBase64('user:new-pass'))).toBe('**redacted**');
    });
  });
});
