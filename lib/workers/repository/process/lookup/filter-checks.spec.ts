import { logger } from '~test/util.ts';
import * as _datasourceCommon from '../../../../modules/datasource/common.ts';
import { Datasource } from '../../../../modules/datasource/datasource.ts';
import type {
  GetReleasesConfig,
  PostprocessReleaseConfig,
  PostprocessReleaseResult,
  Release,
  ReleaseResult,
} from '../../../../modules/datasource/index.ts';
import * as allVersioning from '../../../../modules/versioning/index.ts';
import type { UpdateType } from '../../../../types/index.ts';
import { clone } from '../../../../util/clone.ts';
import * as _dateUtil from '../../../../util/date.ts';
import * as _mergeConfidence from '../../../../util/merge-confidence/index.ts';
import { toMs } from '../../../../util/pretty-time.ts';
import type { Timestamp } from '../../../../util/timestamp.ts';
import {
  checkMinimumConfidence,
  filterInternalChecks,
  isMinimumConfidenceApplicable,
  isMinimumReleaseAgeApplicable,
  resolveUpdateTypeConfig,
} from './filter-checks.ts';
import type { LookupUpdateConfig, UpdateResult } from './types.ts';

vi.mock('../../../../util/date.ts');
const dateUtil = vi.mocked(_dateUtil);

vi.mock('../../../../util/merge-confidence/index.ts');
const mergeConfidence = vi.mocked(_mergeConfidence);

vi.mock('../../../../modules/datasource/common.ts');
const { getDatasourceFor } = vi.mocked(_datasourceCommon);

class DummyDatasource extends Datasource {
  constructor() {
    super('some-datasource');
  }

  override getReleases(_: GetReleasesConfig): Promise<ReleaseResult | null> {
    return Promise.resolve(null);
  }
}

let config: Partial<LookupUpdateConfig & UpdateResult>;

const versioning = allVersioning.get('semver');

const releases: Release[] = [
  {
    version: '1.0.1',
    releaseTimestamp: '2021-01-01T00:00:01.000Z' as Timestamp,
  },
  {
    version: '1.0.2',
    releaseTimestamp: '2021-01-03T00:00:00.000Z' as Timestamp,
  },
  {
    version: '1.0.3',
    releaseTimestamp: '2021-01-05T00:00:00.000Z' as Timestamp,
  },
  {
    version: '1.0.4',
    releaseTimestamp: '2021-01-07T00:00:00.000Z' as Timestamp,
  },
];

describe('workers/repository/process/lookup/filter-checks', () => {
  let sortedReleases: Release[];

  beforeEach(() => {
    config = { currentVersion: '1.0.0' };
    sortedReleases = clone(releases);
    dateUtil.getElapsedMs.mockReturnValueOnce(toMs('3 days') ?? 0);
    dateUtil.getElapsedMs.mockReturnValueOnce(toMs('5 days') ?? 0);
    dateUtil.getElapsedMs.mockReturnValueOnce(toMs('7 days') ?? 0);
    dateUtil.getElapsedMs.mockReturnValueOnce(toMs('9 days') ?? 0);
  });

  describe('.filterInternalChecks()', () => {
    it('returns latest release if internalChecksFilter=none', async () => {
      config.internalChecksFilter = 'none';
      const res = await filterInternalChecks(
        config,
        versioning,
        'patch',
        sortedReleases,
      );
      expect(res.pendingChecks).toBeFalse();
      expect(res.pendingReleases).toHaveLength(0);
      expect(res.release?.version).toBe('1.0.4');
    });

    it('uses datasource-level interception mechanism', async () => {
      config.datasource = 'some-datasource';
      config.packageName = 'some-package';
      config.internalChecksFilter = 'strict';

      class SomeDatasource extends DummyDatasource {
        override postprocessRelease(
          _: PostprocessReleaseConfig,
          release: Release,
        ): Promise<PostprocessReleaseResult> {
          if (release.version !== '1.0.2') {
            return Promise.resolve('reject');
          }

          release.isStable = true;
          return Promise.resolve(release);
        }
      }
      getDatasourceFor.mockReturnValue(new SomeDatasource());

      const { release } = await filterInternalChecks(
        config,
        versioning,
        'patch',
        sortedReleases,
      );

      expect(release).toEqual({
        version: '1.0.2',
        releaseTimestamp: '2021-01-03T00:00:00.000Z',
        isStable: true,
      });
    });

    it('returns non-pending latest release if internalChecksFilter=flexible and none pass checks', async () => {
      config.internalChecksFilter = 'flexible';
      config.minimumReleaseAge = '10 days';
      const res = await filterInternalChecks(
        config,
        versioning,
        'patch',
        sortedReleases,
      );
      expect(res.pendingChecks).toBeFalse();
      expect(res.pendingReleases).toHaveLength(0);
      expect(res.release?.version).toBe('1.0.4');
    });

    it('returns pending latest release if internalChecksFilter=strict and none pass checks', async () => {
      config.internalChecksFilter = 'strict';
      config.minimumReleaseAge = '10 days';
      const res = await filterInternalChecks(
        config,
        versioning,
        'patch',
        sortedReleases,
      );
      expect(res.pendingChecks).toBeTrue();
      expect(res.pendingReleases).toHaveLength(0);
      expect(res.release?.version).toBe('1.0.4');
      expect(res.minimumReleaseAgeMs).toBe(toMs('10 days'));
    });

    it('returns the minimumReleaseAge a packageRule sets for a pending release', async () => {
      config.internalChecksFilter = 'strict';
      config.minimumReleaseAge = '1 day';
      config.packageRules = [
        { matchUpdateTypes: ['patch'], minimumReleaseAge: '30 days' },
      ];
      const res = await filterInternalChecks(
        config,
        versioning,
        'patch',
        sortedReleases,
      );
      expect(res.pendingChecks).toBeTrue();
      expect(res.release?.version).toBe('1.0.4');
      expect(res.minimumReleaseAgeMs).toBe(toMs('30 days'));
    });

    it('returns non-latest release if internalChecksFilter=strict and some pass checks', async () => {
      config.internalChecksFilter = 'strict';
      config.minimumReleaseAge = '6 days';
      const res = await filterInternalChecks(
        config,
        versioning,
        'patch',
        sortedReleases,
      );
      expect(res.pendingChecks).toBeFalse();
      expect(res.pendingReleases).toHaveLength(2);
      expect(res.release?.version).toBe('1.0.2');
      expect(res.minimumReleaseAgeMs).toBeUndefined();
    });

    it('returns non-latest release if internalChecksFilter=flexible and some pass checks', async () => {
      config.internalChecksFilter = 'flexible';
      config.minimumReleaseAge = '6 days';
      const res = await filterInternalChecks(
        config,
        versioning,
        'patch',
        sortedReleases,
      );
      expect(res.pendingChecks).toBeFalse();
      expect(res.pendingReleases).toHaveLength(2);
      expect(res.release?.version).toBe('1.0.2');
    });

    it('picks up minimumReleaseAge settings from packageRules', async () => {
      config.internalChecksFilter = 'strict';
      config.minimumReleaseAge = '6 days';
      config.packageRules = [
        { matchUpdateTypes: ['patch'], minimumReleaseAge: '1 day' },
      ];
      const res = await filterInternalChecks(
        config,
        versioning,
        'patch',
        sortedReleases,
      );
      expect(res.pendingChecks).toBeFalse();
      expect(res.pendingReleases).toHaveLength(0);
      expect(res.release?.version).toBe('1.0.4');
    });

    it('picks up minimumReleaseAge settings from updateType', async () => {
      config.internalChecksFilter = 'strict';
      config.patch = { minimumReleaseAge: '4 days' };
      const res = await filterInternalChecks(
        config,
        versioning,
        'patch',
        sortedReleases,
      );
      expect(res.pendingChecks).toBeFalse();
      expect(res.pendingReleases).toHaveLength(1);
      expect(res.release?.version).toBe('1.0.3');
    });

    describe('if internalChecksFilter=strict, minimumReleaseAge is specified, and the latest release does not have a releaseTimestamp', () => {
      beforeEach(() => {
        // NOTE that we need to reset the existing test set up to make sure that we call `getElapsedMs` in the right order
        // oxlint-disable-next-line renovate/no-redundant-mock-reset -- discards the once-values queued by the outer beforeEach
        dateUtil.getElapsedMs.mockReset();
        // NOTE that we do NOT want to return 3 days, as we want the first release that has a timestamp (1.0.3) to be within the `minimumReleaseAge=4 days`
        dateUtil.getElapsedMs.mockReturnValueOnce(toMs('5 days') ?? 0);
        dateUtil.getElapsedMs.mockReturnValueOnce(toMs('7 days') ?? 0);
        dateUtil.getElapsedMs.mockReturnValueOnce(toMs('9 days') ?? 0);
      });

      it('does not return the latest release, if minimumReleaseAgeBehaviour=timestamp-required', async () => {
        const releasesWithMissingReleaseTimestamp: Release[] = [
          {
            version: '1.0.1',
            releaseTimestamp: '2021-01-01T00:00:01.000Z' as Timestamp,
          },
          {
            version: '1.0.2',
            releaseTimestamp: '2021-01-03T00:00:00.000Z' as Timestamp,
          },
          {
            version: '1.0.3',
            releaseTimestamp: '2021-01-05T00:00:00.000Z' as Timestamp,
          },
          {
            version: '1.0.4',
            // no releaseTimestamp
          },
        ];

        config.internalChecksFilter = 'strict';
        config.minimumReleaseAge = '4 days';
        config.minimumReleaseAgeBehaviour = 'timestamp-required';
        const res = await filterInternalChecks(
          config,
          versioning,
          'patch',
          releasesWithMissingReleaseTimestamp,
        );
        expect(res.pendingChecks).toBeFalse();
        expect(res.pendingReleases).toHaveLength(1);
        expect(res.release?.version).toBe('1.0.3');
      });

      it('returns the latest release, if minimumReleaseAgeBehaviour=timestamp-optional', async () => {
        const releasesWithMissingReleaseTimestamp: Release[] = [
          {
            version: '1.0.1',
            releaseTimestamp: '2021-01-01T00:00:01.000Z' as Timestamp,
          },
          {
            version: '1.0.2',
            releaseTimestamp: '2021-01-03T00:00:00.000Z' as Timestamp,
          },
          {
            version: '1.0.3',
            releaseTimestamp: '2021-01-05T00:00:00.000Z' as Timestamp,
          },
          {
            version: '1.0.4',
            // no releaseTimestamp
          },
        ];

        config.internalChecksFilter = 'strict';
        config.minimumReleaseAge = '100 days';
        config.minimumReleaseAgeBehaviour = 'timestamp-optional';
        const res = await filterInternalChecks(
          config,
          versioning,
          'patch',
          releasesWithMissingReleaseTimestamp,
        );
        expect(res.pendingChecks).toBeFalse();
        expect(res.pendingReleases).toHaveLength(0);
        expect(res.release?.version).toBe('1.0.4');
      });

      it('returns the latest release, if minimumReleaseAgeBehaviour is not set', async () => {
        const releasesWithMissingReleaseTimestamp: Release[] = [
          {
            version: '1.0.1',
            releaseTimestamp: '2021-01-01T00:00:01.000Z' as Timestamp,
          },
          {
            version: '1.0.2',
            releaseTimestamp: '2021-01-03T00:00:00.000Z' as Timestamp,
          },
          {
            version: '1.0.3',
            releaseTimestamp: '2021-01-05T00:00:00.000Z' as Timestamp,
          },
          {
            version: '1.0.4',
            // no releaseTimestamp
          },
        ];

        config.internalChecksFilter = 'strict';
        config.minimumReleaseAge = '100 days';
        // minimumReleaseAgeBehaviour deliberately left unset
        const res = await filterInternalChecks(
          config,
          versioning,
          'patch',
          releasesWithMissingReleaseTimestamp,
        );
        expect(res.pendingChecks).toBeFalse();
        expect(res.pendingReleases).toHaveLength(0);
        expect(res.release?.version).toBe('1.0.4');
        // the release is not recorded against either behavior, so neither is reported
        expect(logger.logger.once.warn).not.toHaveBeenCalledWith(
          expect.stringContaining(
            'minimumReleaseAgeBehaviour=timestamp-optional',
          ),
        );
        expect(logger.logger.once.debug).not.toHaveBeenCalledWith(
          expect.objectContaining({ check: 'minimumReleaseAge' }),
          expect.any(String),
        );
      });

      it('returns latest release, if minimumReleaseAgeBehaviour=timestamp-required but minimumReleaseAge=0 days', async () => {
        const releasesWithMissingReleaseTimestamp: Release[] = [
          {
            version: '1.0.1',
            releaseTimestamp: '2021-01-01T00:00:01.000Z' as Timestamp,
          },
          {
            version: '1.0.2',
            releaseTimestamp: '2021-01-03T00:00:00.000Z' as Timestamp,
          },
          {
            version: '1.0.3',
            releaseTimestamp: '2021-01-05T00:00:00.000Z' as Timestamp,
          },
          {
            version: '1.0.4',
            // no releaseTimestamp
          },
        ];

        config.internalChecksFilter = 'strict';
        config.minimumReleaseAge = '0 days';
        config.minimumReleaseAgeBehaviour = 'timestamp-required';
        const res = await filterInternalChecks(
          config,
          versioning,
          'patch',
          releasesWithMissingReleaseTimestamp,
        );
        expect(res.pendingChecks).toBeFalse();
        expect(res.pendingReleases).toHaveLength(0);
        expect(res.release?.version).toBe('1.0.4');
      });
    });

    it('picks up minimumConfidence settings from updateType', async () => {
      config.internalChecksFilter = 'strict';
      config.minimumConfidence = 'high';
      mergeConfidence.isActiveConfidenceLevel.mockReturnValue(true);
      mergeConfidence.satisfiesConfidenceLevel.mockReturnValueOnce(false);
      mergeConfidence.satisfiesConfidenceLevel.mockReturnValueOnce(false);
      mergeConfidence.satisfiesConfidenceLevel.mockReturnValueOnce(false);
      mergeConfidence.satisfiesConfidenceLevel.mockReturnValueOnce(true);
      const res = await filterInternalChecks(
        config,
        versioning,
        'patch',
        sortedReleases,
      );
      expect(res.pendingChecks).toBeFalse();
      expect(res.pendingReleases).toHaveLength(3);
      expect(res.release?.version).toBe('1.0.1');
    });

    it('returns no minimumReleaseAge for a release pending only on minimumConfidence', async () => {
      config.internalChecksFilter = 'strict';
      config.minimumConfidence = 'high';
      mergeConfidence.isActiveConfidenceLevel.mockReturnValue(true);
      mergeConfidence.satisfiesConfidenceLevel.mockReturnValue(false);
      const res = await filterInternalChecks(
        config,
        versioning,
        'patch',
        sortedReleases,
      );
      expect(res.pendingChecks).toBeTrue();
      expect(res.release?.version).toBe('1.0.4');
      expect(res.minimumReleaseAgeMs).toBeUndefined();
    });
  });

  describe('.isMinimumReleaseAgeApplicable()', () => {
    // Exhaustive by construction, so we get a type error if we add a new UpdateType
    const expectedByUpdateType: Record<UpdateType, boolean> = {
      major: true,
      minor: true,
      patch: true,
      digest: true,
      pinDigest: true,
      pin: false,
      replacement: false,
      lockFileMaintenance: false,
      lockfileUpdate: false,
      rollback: false,
      bump: false,
    };

    it.each(Object.entries(expectedByUpdateType))(
      'updateType=%s returns %s',
      (updateType, expected) => {
        expect(isMinimumReleaseAgeApplicable(updateType as UpdateType)).toBe(
          expected,
        );
      },
    );

    it('returns true for updateType=undefined', () => {
      expect(isMinimumReleaseAgeApplicable(undefined)).toBeTrue();
    });
  });

  describe('.isMinimumConfidenceApplicable()', () => {
    // Exhaustive by construction, so we get a type error if we add a new UpdateType
    const expectedByUpdateType: Record<UpdateType, boolean> = {
      digest: false,
      pinDigest: false,
      major: true,
      minor: true,
      patch: true,
      pin: true,
      rollback: true,
      replacement: true,
      lockFileMaintenance: true,
      lockfileUpdate: true,
      bump: true,
    };

    it.each(Object.entries(expectedByUpdateType))(
      'updateType=%s returns %s',
      (updateType, expected) => {
        expect(isMinimumConfidenceApplicable(updateType as UpdateType)).toBe(
          expected,
        );
      },
    );

    it('returns true for updateType=undefined', () => {
      expect(isMinimumConfidenceApplicable(undefined)).toBeTrue();
    });
  });

  describe('.checkMinimumConfidence()', () => {
    it('is not pending if minimumConfidence is not active', async () => {
      mergeConfidence.isActiveConfidenceLevel.mockReturnValue(false);
      const res = await checkMinimumConfidence(
        { minimumConfidence: 'high' },
        '1.0.0',
        '1.0.1',
        'patch',
      );
      expect(res).toEqual({ isPending: false });
    });

    it('is pending if the confidence level does not satisfy minimumConfidence', async () => {
      mergeConfidence.isActiveConfidenceLevel.mockReturnValue(true);
      mergeConfidence.getMergeConfidenceLevel.mockResolvedValueOnce('low');
      mergeConfidence.satisfiesConfidenceLevel.mockReturnValueOnce(false);
      const res = await checkMinimumConfidence(
        {
          minimumConfidence: 'high',
          datasource: 'npm',
          packageName: 'some-package',
        },
        '1.0.0',
        '1.0.1',
        'patch',
      );
      expect(res).toEqual({ isPending: true });
    });

    it('is not pending if the confidence level satisfies minimumConfidence', async () => {
      mergeConfidence.isActiveConfidenceLevel.mockReturnValue(true);
      mergeConfidence.getMergeConfidenceLevel.mockResolvedValueOnce('high');
      mergeConfidence.satisfiesConfidenceLevel.mockReturnValueOnce(true);
      const res = await checkMinimumConfidence(
        {
          minimumConfidence: 'high',
          datasource: 'npm',
          packageName: 'some-package',
        },
        '1.0.0',
        '1.0.1',
        'patch',
      );
      expect(res).toEqual({ isPending: false });
    });
  });

  describe('.resolveUpdateTypeConfig()', () => {
    it('sets the updateType', async () => {
      const res = await resolveUpdateTypeConfig({ depName: 'foo' }, 'digest');

      expect(res).toEqual({ depName: 'foo', updateType: 'digest' });
    });

    it('merges the updateType-scoped sub-config', async () => {
      const res = await resolveUpdateTypeConfig(
        {
          minimumReleaseAge: '1 day',
          digest: { minimumReleaseAge: '3 days' },
          patch: { minimumReleaseAge: '7 days' },
        },
        'digest',
      );

      expect(res).toMatchObject({
        updateType: 'digest',
        minimumReleaseAge: '3 days',
      });
    });

    it('applies packageRules which match on updateType', async () => {
      const res = await resolveUpdateTypeConfig(
        {
          minimumReleaseAge: '1 day',
          packageRules: [
            { matchUpdateTypes: ['digest'], minimumReleaseAge: '5 days' },
            { matchUpdateTypes: ['patch'], minimumReleaseAge: '9 days' },
          ],
        },
        'digest',
      );

      expect(res).toMatchObject({
        updateType: 'digest',
        minimumReleaseAge: '5 days',
      });
    });

    it('does not mutate the input config', async () => {
      const config = { minimumReleaseAge: '1 day' };

      await resolveUpdateTypeConfig(config, 'digest');

      expect(config).toEqual({ minimumReleaseAge: '1 day' });
    });
  });
});
