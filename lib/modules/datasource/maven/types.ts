import type { UrlReplacement } from '../../../config/types.ts';
import type { Result } from '../../../util/result.ts';
import type { ReleaseResult } from '../types.ts';

export interface MetadataResults {
  tags?: Record<string, string>;
  versions?: string[];
  isPrivate?: boolean;
}

export interface MavenDependency {
  display: string;
  group?: string;
  name?: string;
  dependencyUrl: string;
}

export type DependencyInfo = Pick<
  ReleaseResult,
  | 'homepage'
  | 'sourceUrl'
  | 'packageScope'
  | 'replacementName'
  | 'replacementVersion'
  | 'deprecationMessage'
  | 'isPrivate'
>;

export interface MavenFetchSuccess<T = string> {
  isCacheable?: boolean;
  lastModified?: string;
  urlReplacement?: UrlReplacement;
  data: T;
}

export type MavenFetchError =
  | { type: 'invalid-url' }
  | { type: 'host-disabled' }
  | { type: 'not-found'; isMirror?: true }
  | { type: 'host-error' }
  | { type: 'permission-issue' }
  | { type: 'temporary-error' }
  | { type: 'maven-central-temporary-error'; err: Error }
  | { type: 'connection-error' }
  | { type: 'unsupported-host' }
  | { type: 'unsupported-format' }
  | { type: 'unsupported-protocol' }
  | { type: 'credentials-error' }
  | { type: 'missing-aws-region' }
  | { type: 'xml-parse-error'; err: Error }
  | { type: 'unknown'; err: Error };

export type MavenFetchResult<T = string> = Result<
  MavenFetchSuccess<T>,
  MavenFetchError
>;
