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
    const dependencies: PackageDependency[] = [];

    // Classic Terraform: terraform { required_providers { ... } }
    const terraformBlocks = hclRoot.terraform;
    if (!isNullOrUndefined(terraformBlocks)) {
      for (const terraformBlock of terraformBlocks) {
        dependencies.push(
          ...this.extractRequiredProviders(
            terraformBlock.required_providers,
            locks,
            config,
          ),
        );
      }
    }

    // Terraform Stacks: top-level required_providers in .tfcomponent.hcl
    dependencies.push(
      ...this.extractRequiredProviders(
        hclRoot.required_providers,
        locks,
        config,
      ),
    );

    return dependencies;
  }

  private extractRequiredProviders(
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
