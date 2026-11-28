import { partial } from '../../test/util.ts';
import { getConfig, getDefault } from './defaults.ts';
import type { RenovateOptions } from './types.ts';

describe('config/defaults', () => {
  describe('getConfig()', () => {
    it('leaves Sentinel settings unset so redisUrl controls TLS', () => {
      const config = getConfig();

      expect(config).toMatchObject({
        redisSentinelName: null,
        redisSentinelNodes: null,
        redisSentinelUsername: null,
        redisSentinelPassword: null,
        redisSentinelTls: null,
      });
    });

    it('leaves the vulnerabilityAlerts concurrent limit unlimited', () => {
      expect(getConfig().vulnerabilityAlerts).toMatchObject({
        prConcurrentLimit: 0,
      });
    });
  });

  describe('getDefault()', () => {
    it('returns new instances of arrays when called repeatedly', () => {
      const option: RenovateOptions = {
        type: 'array',
        description: 'thing',
        name: 'thing',
        scopes: ['repo'],
      };
      const array1 = getDefault(option);
      const array2 = getDefault(option);

      // Equal values, different objects
      expect(array2).toEqual(array2);
      expect(array1).not.toBe(array2);
    });

    it('returns true for boolean values', () => {
      const option: RenovateOptions = {
        type: 'boolean',
        description: 'thing',
        name: 'thing',
        scopes: ['repo'],
      };
      const val = getDefault(option);

      expect(val).toBe(true);
    });

    it.each(['string', 'object', 'integer'])(
      'returns null for %s values',
      (type: string) => {
        const option = partial<RenovateOptions>({
          type: type as 'string' | 'object' | 'integer',
          description: 'thing',
          name: 'thing',
          scopes: ['repo'],
        });
        const val = getDefault(option);

        expect(val).toBeNull();
      },
    );
  });
});
