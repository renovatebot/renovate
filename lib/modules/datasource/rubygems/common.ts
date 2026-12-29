import { assignKeys } from '../../../util/assign-keys.ts';
import type { Http, SafeJsonError } from '../../../util/http/index.ts';
import type { AsyncResult } from '../../../util/result.ts';
import { joinUrlParts as join } from '../../../util/url.ts';
import type { ReleaseResult } from '../types.ts';
import type { GemVersionEntry } from './schema.ts';
import { GemMetadata, GemVersionEntries, toReleaseResult } from './schema.ts';

export function assignMetadata(
  releases: ReleaseResult,
  metadata: GemMetadata,
): ReleaseResult {
  return assignKeys(releases, metadata, [
    'changelogUrl',
    'sourceUrl',
    'homepage',
  ]);
}

export function getV1Metadata(
  http: Http,
  registryUrl: string,
  packageName: string,
): AsyncResult<GemMetadata, SafeJsonError> {
  const metadataUrl = join(registryUrl, '/api/v1/gems', `${packageName}.json`);
  return http.getJsonSafe(metadataUrl, GemMetadata);
}

export function getV1VersionEntries(
  http: Http,
  registryUrl: string,
  packageName: string,
): AsyncResult<GemVersionEntry[], SafeJsonError> {
  const versionsUrl = join(
    registryUrl,
    '/api/v1/versions',
    `${packageName}.json`,
  );
  return http.getJsonSafe(versionsUrl, GemVersionEntries);
}

export async function addV1Metadata(
  http: Http,
  registryUrl: string,
  packageName: string,
  releaseResult: ReleaseResult,
): Promise<ReleaseResult> {
  return await getV1Metadata(http, registryUrl, packageName)
    .transform((metadata) => assignMetadata(releaseResult, metadata))
    .unwrapOr(releaseResult);
}

export function getV1Releases(
  http: Http,
  registryUrl: string,
  packageName: string,
): AsyncResult<ReleaseResult, SafeJsonError | 'unsupported-api'> {
  return getV1VersionEntries(http, registryUrl, packageName).transform(
    (entries) =>
      addV1Metadata(http, registryUrl, packageName, toReleaseResult(entries)),
  );
}
