import type { DescribeCacheEngineVersionsCommandOutput } from '@aws-sdk/client-elasticache';
import {
  DescribeCacheEngineVersionsCommand,
  ElastiCacheClient,
} from '@aws-sdk/client-elasticache';
import { mockClient } from 'aws-sdk-client-mock';
import { getPkgReleases } from '../index.ts';
import { AwsElastiCacheDatasource } from './index.ts';

const elastiCacheMock = mockClient(ElastiCacheClient);

function mockDescribeCacheEngineVersionsCommand(
  result: DescribeCacheEngineVersionsCommandOutput,
): void {
  elastiCacheMock.on(DescribeCacheEngineVersionsCommand).resolves(result);
}

describe('modules/datasource/aws-elasticache/index', () => {
  beforeEach(() => {
    elastiCacheMock.reset();
  });

  describe('getPkgReleases()', () => {
    it('without returned versions', async () => {
      mockDescribeCacheEngineVersionsCommand({
        $metadata: {},
      });

      const res = await getPkgReleases({
        datasource: AwsElastiCacheDatasource.id,
        packageName: 'valkey',
      });

      expect(res).toBeNull();
    });

    it('passes the package name as engine', async () => {
      mockDescribeCacheEngineVersionsCommand({
        $metadata: {},
        CacheEngineVersions: [{ Engine: 'valkey', EngineVersion: '8.0' }],
      });

      await getPkgReleases({
        datasource: AwsElastiCacheDatasource.id,
        packageName: 'valkey',
      });

      const calls = elastiCacheMock.commandCalls(
        DescribeCacheEngineVersionsCommand,
      );
      expect(calls).toHaveLength(1);
      expect(calls[0].args[0].input).toEqual({ Engine: 'valkey' });
    });

    it('returns all engine versions', async () => {
      mockDescribeCacheEngineVersionsCommand({
        $metadata: {},
        CacheEngineVersions: [
          {
            Engine: 'valkey',
            EngineVersion: '7.2',
            CacheParameterGroupFamily: 'valkey7',
          },
          {
            Engine: 'valkey',
            EngineVersion: '8.0',
            CacheParameterGroupFamily: 'valkey8',
          },
          {
            Engine: 'valkey',
            CacheParameterGroupFamily: 'valkey8',
          },
          {
            Engine: 'valkey',
            EngineVersion: '8.1',
            CacheParameterGroupFamily: 'valkey8',
          },
        ],
      });

      const res = await getPkgReleases({
        datasource: AwsElastiCacheDatasource.id,
        packageName: 'valkey',
      });

      expect(res).toEqual({
        releases: [{ version: '7.2' }, { version: '8.0' }, { version: '8.1' }],
      });
    });
  });
});
