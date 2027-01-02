import type { Release } from '../../../../modules/datasource/types.ts';
import * as allVersioning from '../../../../modules/versioning/index.ts';
import { generateUpdate } from './generate.ts';
import type { LookupUpdateConfig } from './types.ts';

const versioning = allVersioning.get('semver');

const config: LookupUpdateConfig = {
  datasource: 'npm',
  packageName: 'some-dep',
  currentValue: '1.0.0',
  versioning: 'semver',
  rangeStrategy: 'replace',
};

const allVersions = new Set(['1.0.0', '1.1.0']);

function release(overrides: Partial<Release> = {}): Release {
  return { version: '1.1.0', ...overrides };
}

describe('workers/repository/process/lookup/generate', () => {
  describe('generateUpdate()', () => {
    it('copies checksumUrl, downloadUrl and newDigest from the release', async () => {
      const res = await generateUpdate(
        config,
        '1.0.0',
        versioning,
        'replace',
        '1.0.0',
        'non-major',
        release({
          checksumUrl: 'https://example.com/some-dep-1.1.0.tgz.sha256',
          downloadUrl: 'https://example.com/some-dep-1.1.0.tgz',
          newDigest: 'sha512-abc',
        }),
        allVersions,
      );

      expect(res).toMatchObject({
        checksumUrl: 'https://example.com/some-dep-1.1.0.tgz.sha256',
        downloadUrl: 'https://example.com/some-dep-1.1.0.tgz',
        newDigest: 'sha512-abc',
        newValue: '1.1.0',
        newVersion: '1.1.0',
      });
    });

    it('omits checksumUrl, downloadUrl and newDigest when the release has none', async () => {
      const res = await generateUpdate(
        config,
        '1.0.0',
        versioning,
        'replace',
        '1.0.0',
        'non-major',
        release(),
        allVersions,
      );

      expect(res).not.toHaveProperty('checksumUrl');
      expect(res).not.toHaveProperty('downloadUrl');
      expect(res).not.toHaveProperty('newDigest');
    });

    it('falls back to the current value when getNewValue throws', async () => {
      const throwingVersioning = {
        ...versioning,
        getNewValue: (): string => {
          throw new Error('getNewValue error');
        },
      };

      const res = await generateUpdate(
        config,
        '^1.0.0',
        throwingVersioning,
        'replace',
        '1.0.0',
        'non-major',
        release(),
        allVersions,
      );

      expect(res.newValue).toBe('^1.0.0');
    });

    it('passes the resolved current version to getNewValue', async () => {
      const coercedVersioning = allVersioning.get('semver-coerced');
      const lockedConfig: LookupUpdateConfig = {
        ...config,
        currentValue: '2.7.1',
        lockedVersion: '2.7.1',
        versioning: 'semver-coerced',
      };

      const res = await generateUpdate(
        lockedConfig,
        '2.7.1',
        coercedVersioning,
        'replace',
        'v2.7.1',
        'non-major',
        { version: 'v2.7.2' },
        new Set(['v2.7.1', 'v2.7.2']),
      );

      expect(res.newValue).toBe('2.7.2');
      expect(res.updateType).toBe('patch');
    });

    it('classifies the update from the locked version when present', async () => {
      const lockedConfig: LookupUpdateConfig = {
        ...config,
        currentValue: '^1.1.0',
        lockedVersion: '1.1.9',
      };

      const res = await generateUpdate(
        lockedConfig,
        '^1.1.0',
        versioning,
        'replace',
        '1.2.0',
        'non-major',
        { version: '1.2.1' },
        new Set(['1.1.9', '1.2.0', '1.2.1']),
      );

      expect(res.updateType).toBe('minor');
    });

    it('returns early when there is no current version', async () => {
      const res = await generateUpdate(
        config,
        undefined,
        versioning,
        'replace',
        '',
        'non-major',
        release(),
        allVersions,
      );

      expect(res).toMatchObject({
        bucket: 'non-major',
        newVersion: '1.1.0',
      });
      expect(res.updateType).toBeUndefined();
    });
  });
});
