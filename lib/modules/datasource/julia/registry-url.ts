import { regEx } from '../../../util/regex.ts';
import { isHttpUrl } from '../../../util/url.ts';

// Pkg knows General by its UUID and its name: `pkg> registry add General`.
const generalRegistryUuid = '23338594-aafe-5451-b93e-139f81909106';
const generalRegistryRegex = regEx(
  /^(?:General|https:\/\/github\.com\/JuliaRegistries\/General(?:\.git)?)$/,
);

// `ssh://host/path` or scp-like `git@host:path`. A word character comes
// first, so that git cannot take the URL for an option.
const sshUrlRegex = regEx(/^(?:ssh:\/\/|\w[\w.-]*@[\w.-]+:)/);

/**
 * Returns whether the registry URL is General: its name, its URL or its UUID.
 */
export function isGeneralRegistryUrl(registryUrl: string): boolean {
  return (
    generalRegistryRegex.test(registryUrl) ||
    registryUrl.toLowerCase() === generalRegistryUuid
  );
}

/**
 * Returns whether the registry URL is one that Renovate clones: an HTTP(S) or
 * SSH URL. Other transports, such as `file://`, would clone from the Renovate
 * host.
 */
export function isCloneableRegistryUrl(registryUrl: string): boolean {
  return isHttpUrl(registryUrl) || sshUrlRegex.test(registryUrl);
}
