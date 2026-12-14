import type { ProxyEnv } from 'node:http';
import { HttpAgent, HttpsAgent } from 'agentkeepalive';
import type { Agents } from 'got';

const keepAliveAgents = {
  http: new HttpAgent(),
  https: new HttpsAgent(),
} satisfies Agents;

/**
 * Replaces the keep-alive agents with ones which send requests through the proxies in `proxyEnv`.
 */
export function setKeepAliveProxyEnv(proxyEnv: ProxyEnv | undefined): void {
  keepAliveAgents.http.destroy();
  keepAliveAgents.https.destroy();
  keepAliveAgents.http = new HttpAgent({ proxyEnv });
  // the base class reads the proxy settings for `protocol` before agentkeepalive sets it to https
  keepAliveAgents.https = new HttpsAgent({ protocol: 'https:', proxyEnv });
}

export { keepAliveAgents };
