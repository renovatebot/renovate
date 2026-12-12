import { fs, logger } from '~test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import { InheritConfig } from '../../../config/inherit.ts';
import * as _merge from '../init/merge.ts';
import { getReconfigureBranchName, getReconfigureConfig } from './utils.ts';

vi.mock('../../../util/fs/index.ts');
vi.mock('../init/merge.ts');

const merge = vi.mocked(_merge);
const reconfigureBranch = 'renovate/reconfigure';

describe('workers/repository/reconfigure/utils', () => {
  describe('getReconfigureConfig()', () => {
    beforeEach(() => {
      GlobalConfig.reset();
      InheritConfig.reset();
      merge.detectConfigFile.mockResolvedValue('renovate.json');
    });

    it('no config file found', async () => {
      merge.detectConfigFile.mockResolvedValue(null);
      const res = await getReconfigureConfig(reconfigureBranch);
      expect(res).toMatchObject({
        ok: false,
        errMessage: 'Validation Failed - No config file found',
      });
    });

    it('fails if no config file found and requireConfig=required', async () => {
      GlobalConfig.set({ requireConfig: 'required' });
      merge.detectConfigFile.mockResolvedValue(null);
      const res = await getReconfigureConfig(reconfigureBranch);
      expect(res).toEqual({
        ok: false,
        errMessage: 'Validation Failed - No config file found',
      });
    });

    it.each(['optional', 'ignored'] as const)(
      'uses only the global and inherited config if no config file found and requireConfig=%s',
      async (requireConfig) => {
        GlobalConfig.set({ requireConfig });
        merge.detectConfigFile.mockResolvedValue(null);
        const res = await getReconfigureConfig(reconfigureBranch);
        expect(res).toEqual({ ok: true, config: {}, configFileName: null });
        expect(logger.logger.debug).toHaveBeenCalledWith(
          `Config file is not required (requireConfig=${requireConfig}), the repository will use only the global and inherited config`,
        );
      },
    );

    it('uses the inherited requireConfig value', async () => {
      GlobalConfig.set({ requireConfig: 'required' });
      InheritConfig.set({ requireConfig: 'optional' });
      merge.detectConfigFile.mockResolvedValue(null);
      const res = await getReconfigureConfig(reconfigureBranch);
      expect(res).toEqual({ ok: true, config: {}, configFileName: null });
    });

    it.each(['required', 'optional', 'ignored'] as const)(
      'reads the config file if present and requireConfig=%s',
      async (requireConfig) => {
        GlobalConfig.set({ requireConfig });
        fs.readLocalFile.mockResolvedValue('{"labels": ["label"]}');
        const res = await getReconfigureConfig(reconfigureBranch);
        expect(res).toEqual({
          ok: true,
          config: { labels: ['label'] },
          configFileName: 'renovate.json',
        });
      },
    );

    it('handles error while reading reconfigure config file', async () => {
      fs.readLocalFile.mockResolvedValue(null);
      const res = await getReconfigureConfig(reconfigureBranch);
      expect(res).toMatchObject({
        ok: false,
        errMessage: 'Validation Failed - Invalid config file',
        configFileName: 'renovate.json',
      });
    });

    it('handles invalid reconfigure config', async () => {
      fs.readLocalFile.mockResolvedValue('{');
      const res = await getReconfigureConfig(reconfigureBranch);
      expect(res).toMatchObject({
        ok: false,
        errMessage: 'Validation Failed - Unparsable config file',
        configFileName: 'renovate.json',
      });

      expect(logger.logger.debug).toHaveBeenCalledWith(
        { err: expect.any(Object) },
        'Error while parsing config file',
      );
    });

    it('return config', async () => {
      merge.detectConfigFile.mockResolvedValue('package.json'); // using package.json for coverage
      fs.readLocalFile.mockResolvedValue('{renovate: {}}');
      const res = await getReconfigureConfig(reconfigureBranch);
      expect(res).toMatchObject({
        ok: true,
        config: {},
        configFileName: 'package.json',
      });
    });
  });

  describe('getReconfigureBranchName()', () => {
    it('returns reconfigure branch name', () => {
      expect(getReconfigureBranchName('renovate/')).toBe(
        'renovate/reconfigure',
      );
      expect(getReconfigureBranchName('prefix/')).toBe('prefix/reconfigure');
    });
  });
});
