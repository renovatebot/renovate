import { Fixtures } from '~test/fixtures.ts';
import * as httpMock from '~test/http-mock.ts';
import * as memCache from '../../../util/cache/memory/index.ts';
import { HexDatasource } from './index.ts';

const registryUrl = 'https://repo.hex.pm';
const freshness = Fixtures.get('root-keys/freshness.txt').trim();

describe('modules/datasource/hex/rotation', () => {
  beforeEach(() => {
    memCache.init();
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-07T18:18:13Z'));
  });

  afterEach(() => {
    memCache.reset();
    vi.restoreAllMocks();
  });

  it.each([
    ['new signature only', freshness, true],
    ['missing freshness proof', '', false],
    ['invalid freshness signature', freshness.replace('sig=M', 'sig=N'), false],
    ['duplicate parameter', `${freshness};expires=0`, false],
    ['too many entries', Array(17).fill(freshness).join(','), false],
  ] as const)('%s', async (_label, header, valid) => {
    const registry = httpMock.scope(registryUrl);
    registry
      .get('/keys/intermediate')
      .optionally()
      .reply(200, Fixtures.getBinary('root-keys/intermediate.gz'));
    registry
      .get('/keys/signing')
      .optionally()
      .reply(200, Fixtures.getBinary('root-keys/signing.gz'));
    registry
      .get('/packages/jason')
      .reply(200, Fixtures.getBinary('root-keys/jason.gz'), {
        'x-hex-freshness': header,
      });
    const result = await new HexDatasource().getReleases({
      packageName: 'jason',
      registryUrl,
    });
    expect(
      result?.releases.some(({ version }) => version === '1.4.4') ?? false,
    ).toBe(valid);
  });
});
