import { logger } from '~test/util.ts';
import { ProvidersExtractor } from './providers.ts';

describe('modules/manager/terraform/extractors/others/providers', () => {
  const extractor = new ProvidersExtractor();

  it('return null if no provider returned', () => {
    const result = extractor.extract({}, [], {});
    expect(result).toBeArrayOfSize(0);
  });

  it('skips Terraform Stacks provider blocks keyed by alias', () => {
    const result = extractor.extract(
      {
        provider: {
          google: {
            this: [
              {
                config: [
                  {
                    region: 'europe-west3',
                  },
                ],
              },
            ],
          },
        },
      },
      [],
      {},
    );
    expect(result).toBeArrayOfSize(0);
    expect(logger.logger.debug).toHaveBeenCalledWith(
      { providerTypeName: 'google' },
      'Terraform: skipping non-array provider block (Stacks-style)',
    );
  });

  it('extracts classic provider blocks with version', () => {
    const result = extractor.extract(
      {
        provider: {
          azurerm: [
            {
              version: '1.36.1',
            },
          ],
        },
      },
      [],
      {},
    );
    expect(result).toEqual([
      {
        currentValue: '1.36.1',
        datasource: 'terraform-provider',
        depName: 'azurerm',
        packageName: 'hashicorp/azurerm',
        depType: 'provider',
        managerData: {
          moduleName: 'azurerm',
        },
      },
    ]);
  });
});
