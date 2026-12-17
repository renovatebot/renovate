import { ECRClient, GetAuthorizationTokenCommand } from '@aws-sdk/client-ecr';
import { mockClient } from 'aws-sdk-client-mock';
import {
  clearGlobalSanitizedSecretsList,
  clearRepoSanitizedSecretsList,
  sanitize,
} from '../../../util/sanitize.ts';
import { getECRAuthToken } from './ecr.ts';

vi.unmock('../../../util/mutex.ts');

const ecrMock = mockClient(ECRClient);

function authorizationData(authorizationToken: string, expiresAt?: string) {
  return {
    authorizationData: [
      {
        authorizationToken,
        ...(expiresAt && { expiresAt: new Date(expiresAt) }),
      },
    ],
  };
}

// The token cache lasts for the whole module, so every test uses its own region
describe('modules/datasource/docker/ecr', () => {
  beforeEach(() => {
    ecrMock.reset();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime('2026-12-01T00:00:00.000Z');
  });

  afterEach(() => {
    vi.useRealTimers();
    clearGlobalSanitizedSecretsList();
  });

  describe('getECRAuthToken', () => {
    it('reuses the token until five minutes before it expires', async () => {
      ecrMock
        .on(GetAuthorizationTokenCommand)
        .resolvesOnce(authorizationData('token-1', '2026-12-01T12:00:00.000Z'))
        .resolvesOnce(authorizationData('token-2', '2026-12-02T00:00:00.000Z'));

      const first = await getECRAuthToken('us-east-1', {});
      vi.setSystemTime('2026-12-01T11:54:59.999Z');
      const beforeMargin = await getECRAuthToken('us-east-1', {});
      vi.setSystemTime('2026-12-01T11:55:00.000Z');
      const atMargin = await getECRAuthToken('us-east-1', {});

      expect(first).toBe('token-1');
      expect(beforeMargin).toBe('token-1');
      expect(atMargin).toBe('token-2');
      expect(ecrMock.commandCalls(GetAuthorizationTokenCommand)).toHaveLength(
        2,
      );
    });

    it('does not cache a token without expiry', async () => {
      ecrMock
        .on(GetAuthorizationTokenCommand)
        .resolvesOnce(authorizationData('token-1'))
        .resolvesOnce(authorizationData('token-2'));

      const first = await getECRAuthToken('us-east-2', {});
      const second = await getECRAuthToken('us-east-2', {});

      expect(first).toBe('token-1');
      expect(second).toBe('token-2');
    });

    it('does not cache a failed request', async () => {
      ecrMock
        .on(GetAuthorizationTokenCommand)
        .rejectsOnce(new Error('Could not load credentials from any providers'))
        .resolvesOnce(authorizationData('token-1', '2026-12-01T12:00:00.000Z'));

      const first = await getECRAuthToken('us-west-1', {});
      const second = await getECRAuthToken('us-west-1', {});

      expect(first).toBeNull();
      expect(second).toBe('token-1');
    });

    it('caches a token per region and credentials', async () => {
      ecrMock
        .on(GetAuthorizationTokenCommand)
        .resolvesOnce(authorizationData('token-1', '2026-12-01T12:00:00.000Z'))
        .resolvesOnce(authorizationData('token-2', '2026-12-01T12:00:00.000Z'))
        .resolvesOnce(authorizationData('token-3', '2026-12-01T12:00:00.000Z'));
      const credentials = { username: 'access-key', password: 'secret-key' };

      const tokens: (string | null)[] = [];
      for (let i = 0; i < 2; i++) {
        tokens.push(await getECRAuthToken('eu-west-1', {}));
        tokens.push(await getECRAuthToken('eu-west-1', credentials));
        tokens.push(await getECRAuthToken('eu-west-2', {}));
      }

      expect(tokens).toEqual([
        'token-1',
        'token-2',
        'token-3',
        'token-1',
        'token-2',
        'token-3',
      ]);
      expect(ecrMock.commandCalls(GetAuthorizationTokenCommand)).toHaveLength(
        3,
      );
    });

    it('shares one request between concurrent lookups', async () => {
      ecrMock
        .on(GetAuthorizationTokenCommand)
        .resolves(authorizationData('token-1', '2026-12-01T12:00:00.000Z'));

      const tokens = await Promise.all([
        getECRAuthToken('eu-central-1', {}),
        getECRAuthToken('eu-central-1', {}),
        getECRAuthToken('eu-central-1', {}),
      ]);

      expect(tokens).toEqual(['token-1', 'token-1', 'token-1']);
      expect(ecrMock.commandCalls(GetAuthorizationTokenCommand)).toHaveLength(
        1,
      );
    });

    it('keeps redacting a cached token in later repositories', async () => {
      ecrMock
        .on(GetAuthorizationTokenCommand)
        .resolves(authorizationData('token-1', '2026-12-01T12:00:00.000Z'));

      await getECRAuthToken('eu-north-1', {});
      clearRepoSanitizedSecretsList();
      const token = await getECRAuthToken('eu-north-1', {});

      expect(sanitize(`Basic ${token}`)).toBe('Basic **redacted**');
    });
  });
});
