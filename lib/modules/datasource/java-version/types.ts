import type { Nullish } from '../../../types/index.ts';

/** Vendors whose versions come from the catalog mise resolves Java versions from */
export type MiseJavaVendor = 'oracle-graalvm' | 'temurin';
export type JavaVendor = 'adoptium' | MiseJavaVendor;
export type MiseJavaReleaseType = 'ga' | 'ea';

export interface PackageConfig {
  vendor: JavaVendor;
  imageType: string;
  architecture: Nullish<string>;
  os: Nullish<string>;
  releaseType?: MiseJavaReleaseType;
}
