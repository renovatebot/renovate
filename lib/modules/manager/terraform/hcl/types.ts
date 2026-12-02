export interface TerraformDefinitionFile {
  terraform?: TerraformBlock[];
  // Terraform Stacks top-level block in `.tfcomponent.hcl`
  required_providers?: TerraformRequiredProviderBlock[];
  module?: Record<string, TerraformModule[]>;
  resource?: TerraformResources;
  data?: Record<string, unknown>; // generic docker data sources
  // Classic array of blocks, or Stacks nested map keyed by provider alias
  provider?: Record<string, TerraformProvider[] | Record<string, unknown>>;
}

export interface TerraformBlock {
  required_providers?: TerraformRequiredProviderBlock[];
  required_version?: string;
}

export type TerraformRequiredProviderBlock = Record<
  string,
  TerraformRequiredProvider | string
>;

export interface TerraformRequiredProvider {
  source?: string;
  version?: string;
}

export interface TerraformModule {
  source?: string;
  version?: string;
}

export interface TerraformResources {
  helm_release?: Record<string, TerraformHelmRelease>;
  tfe_workspace?: Record<string, TerraformWorkspace>;
  [s: string]: unknown; // generic docker resources
}

export interface TerraformProvider {
  alias?: string;
  version?: string;
}

export interface TerraformHelmRelease {
  version?: string;
  repository?: string;
  chart?: string;
}

export interface TerraformWorkspace {
  terraform_version?: string;
}
