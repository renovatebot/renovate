import { isNullOrUndefined, isString } from '@sindresorhus/is';
import type { ExtractConfig, PackageDependency } from '../../../types.ts';
import { TerraformProviderExtractor } from '../../base.ts';
import type {
  TerraformDefinitionFile,
  TerraformRequiredProvider,
  TerraformRequiredProviderBlock,
} from '../../hcl/types.ts';
import type { ProviderLock } from '../../lockfile/types.ts';
import type { TerraformManagerData } from '../../types.ts';

export class RequiredProviderExtractor extends TerraformProviderExtractor {
  getCheckList(): string[] {
    return ['required_providers'];
  }

  extract(
    hclRoot: TerraformDefinitionFile,
    locks: ProviderLock[],
    config: ExtractConfig,
  ): PackageDependency[] {
    return [
      ...this.extractWorkspaceRequiredProviders(hclRoot, locks, config),
      ...this.extractStacksRequiredProviders(hclRoot, locks, config),
    ];
  }

  /**
   * Classic Terraform workspaces: `terraform { required_providers { ... } }`.
   */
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

  /**
   * Terraform Stacks: top-level `required_providers` in `.tfcomponent.hcl`.
   */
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
    if (isNullOrUndefined(requiredProviders)) {
      return [];
    }

    const dependencies: PackageDependency[] = [];
    const entries: [string, TerraformRequiredProvider | string][] =
      requiredProviders.flatMap(Object.entries);
    for (const [requiredProviderName, value] of entries) {
      // name = version declaration method
      let dep: PackageDependency<TerraformManagerData>;
      if (isString(value)) {
        dep = {
          currentValue: value,
          managerData: {
            moduleName: requiredProviderName,
          },
        };
      } else {
        // block declaration aws = { source = 'aws', version = '2.0.0' }
        dep = {
          currentValue: value.version,
          managerData: {
            moduleName: requiredProviderName,
            source: value.source,
          },
        };
      }
      dependencies.push(
        this.analyzeTerraformProvider(dep, locks, 'required_provider', config),
      );
    }
    return dependencies;
  }
}
