import type { TerraformDefinitionFile } from './types.ts';

export async function parseHCL(
  content: string,
  fileName: string,
): Promise<TerraformDefinitionFile | null> {
  try {
    const { parse } = await import('@cdktf/hcl2json');
    return await parse(fileName, content);
  } catch {
    return null;
  }
}

export function parseJSON(content: string): TerraformDefinitionFile | null {
  return JSON.parse(content);
}
