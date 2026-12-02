import { isNullOrUndefined, isString } from '@sindresorhus/is';
import { coerceArray } from '../../../../../util/array.ts';
import type { ExtractConfig, PackageDependency } from '../../../types.ts';
import { TerraformProviderExtractor } from '../../base.ts';
import type {
  TerraformDefinitionFile,
  TerraformRequiredProvider,
  TerraformRequiredProviderBlock,
} from '../../hcl/types.ts';
import type { ProviderLock } from '../../lockfile/types.ts';

export class RequiredProviderExtractor extends TerraformProviderExtractor {
  getCheckList(): string[] {
    return ['required_providers'];
  }

  extract(
    hclRoot: TerraformDefinitionFile,
    locks: ProviderLock[],
    config: ExtractConfig,
  ): PackageDependency[] {
    const workspaceProviders = this.extractWorkspaceRequiredProviders(
      hclRoot,
      locks,
      config,
    );
    const stackProviders = this.extractStacksRequiredProviders(
      hclRoot,
      locks,
      config,
    );

    return workspaceProviders.concat(stackProviders);
  }

  private extractWorkspaceRequiredProviders(
    hclRoot: TerraformDefinitionFile,
    locks: ProviderLock[],
    config: ExtractConfig,
  ): PackageDependency[] {
    const terraformBlocks = hclRoot.terraform;
    if (isNullOrUndefined(terraformBlocks)) {
      return [];
    }

    const dependencies: PackageDependency[] = [];
    for (const terraformBlock of terraformBlocks) {
      dependencies.push(
        ...this.parseRequiredProviderBlocks(
          terraformBlock.required_providers,
          locks,
          config,
        ),
      );
    }
    return dependencies;
  }

  private extractStacksRequiredProviders(
    hclRoot: TerraformDefinitionFile,
    locks: ProviderLock[],
    config: ExtractConfig,
  ): PackageDependency[] {
    return this.parseRequiredProviderBlocks(
      hclRoot.required_providers,
      locks,
      config,
    );
  }

  private parseRequiredProviderBlocks(
    requiredProviders: TerraformRequiredProviderBlock[] | undefined,
    locks: ProviderLock[],
    config: ExtractConfig,
  ): PackageDependency[] {
    return coerceArray(requiredProviders)
      .flatMap(Object.entries)
      .map(([requiredProviderName, value]) => {
        const provider: TerraformRequiredProvider = isString(value)
          ? { version: value }
          : value;
        return this.analyzeTerraformProvider(
          {
            currentValue: provider.version,
            managerData: {
              moduleName: requiredProviderName,
              source: provider.source,
            },
          },
          locks,
          'required_provider',
          config,
        );
      });
  }
}
