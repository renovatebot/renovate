import { isArray, isNullOrUndefined, isPlainObject } from '@sindresorhus/is';
import { logger } from '../../../../../logger/index.ts';
import type { ExtractConfig, PackageDependency } from '../../../types.ts';
import { TerraformProviderExtractor } from '../../base.ts';
import type { TerraformDefinitionFile } from '../../hcl/types.ts';
import type { ProviderLock } from '../../lockfile/types.ts';

export class ProvidersExtractor extends TerraformProviderExtractor {
  getCheckList(): string[] {
    return ['provider'];
  }

  extract(
    hclRoot: TerraformDefinitionFile,
    locks: ProviderLock[],
    config: ExtractConfig,
  ): PackageDependency[] {
    const providerTypes = hclRoot?.provider;
    if (isNullOrUndefined(providerTypes)) {
      return [];
    }

    /* v8 ignore next -- needs test */
    if (!isPlainObject(providerTypes)) {
      logger.debug(
        { providerTypes },
        'Terraform: unexpected `providerTypes` value',
      );
      return [];
    }

    const dependencies = [];
    for (const providerTypeName of Object.keys(providerTypes)) {
      const providerTypeElements = providerTypes[providerTypeName];
      // Terraform Stacks uses `provider "name" "alias" { config {} }`, which
      // parses as a nested map keyed by alias instead of an array of blocks.
      if (!isArray(providerTypeElements)) {
        logger.debug(
          { providerTypeName },
          'Terraform: skipping non-array provider block (Stacks-style)',
        );
        continue;
      }
      for (const providerTypeElement of providerTypeElements) {
        const dep = this.analyzeTerraformProvider(
          {
            currentValue: providerTypeElement.version,
            managerData: {
              moduleName: providerTypeName,
            },
          },
          locks,
          'provider',
          config,
        );
        dependencies.push(dep);
      }
    }
    return dependencies;
  }
}
