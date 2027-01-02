import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { codeBlock } from 'common-tags';
import fs from 'fs-extra';
import type { DirectoryResult } from 'tmp-promise';
import { dir } from 'tmp-promise';
import upath from 'upath';
import * as httpMock from '~test/http-mock.ts';
import { logger } from './logger/index.ts';
import { getPkgReleases } from './modules/datasource/index.ts';
import * as codeCommitClient from './modules/platform/codecommit/codecommit-client.ts';
import { bootstrap, hasProxy } from './proxy.ts';
import * as hostRules from './util/host-rules.ts';
import { Http } from './util/http/index.ts';
import { getS3Client } from './util/s3.ts';
import * as sanitize from './util/sanitize.ts';

const addSecretForSanitizing = vi.spyOn(sanitize, 'addSecretForSanitizing');

describe('proxy', () => {
  const httpProxy = 'http://example.org/http-proxy';
  const httpsProxy = 'http://example.org/https-proxy';
  const noProxy = 'http://example.org/no-proxy';

  // `bootstrap` replaces global http state, which is shared with every other spec running in this process
  let originalHttp: Pick<typeof http, 'request' | 'get' | 'globalAgent'>;
  let originalHttps: Pick<typeof https, 'request' | 'get' | 'globalAgent'>;

  function clearProxyEnv(): void {
    vi.stubEnv('HTTP_PROXY', undefined);
    vi.stubEnv('http_proxy', undefined);
    vi.stubEnv('HTTPS_PROXY', undefined);
    vi.stubEnv('https_proxy', undefined);
    vi.stubEnv('NO_PROXY', undefined);
    vi.stubEnv('no_proxy', undefined);
  }

  beforeAll(() => {
    // the routing tests need real connections
    httpMock.stopInterceptingRequests();
    originalHttp = {
      request: http.request,
      get: http.get,
      globalAgent: http.globalAgent,
    };
    originalHttps = {
      request: https.request,
      get: https.get,
      globalAgent: https.globalAgent,
    };
  });

  afterAll(() => {
    httpMock.interceptRequests();
  });

  beforeEach(() => {
    clearProxyEnv();
  });

  afterEach(() => {
    clearProxyEnv();
    bootstrap();
    Object.assign(http, originalHttp);
    Object.assign(https, originalHttps);
  });

  it('respects HTTP_PROXY', () => {
    vi.stubEnv('HTTP_PROXY', httpProxy);
    bootstrap();
    expect(hasProxy()).toBeTrue();
  });

  it('copies upper case HTTP_PROXY to http_proxy', () => {
    vi.stubEnv('HTTP_PROXY', httpProxy);
    bootstrap();
    expect(hasProxy()).toBeTrue();
    expect(process.env.HTTP_PROXY).toBeDefined();
    expect(process.env.http_proxy).toBeDefined();

    expect(process.env.HTTPS_PROXY).toBeUndefined();
    expect(process.env.https_proxy).toBeUndefined();
    expect(process.env.NO_PROXY).toBeUndefined();
    expect(process.env.no_proxy).toBeUndefined();
  });

  it('respects HTTPS_PROXY', () => {
    vi.stubEnv('HTTPS_PROXY', httpsProxy);
    bootstrap();
    expect(hasProxy()).toBeTrue();
  });

  it('copies upper case HTTPS_PROXY to https_proxy', () => {
    vi.stubEnv('HTTPS_PROXY', httpsProxy);
    bootstrap();
    expect(hasProxy()).toBeTrue();
    expect(process.env.HTTPS_PROXY).toBeDefined();
    expect(process.env.https_proxy).toBeDefined();

    expect(process.env.HTTP_PROXY).toBeUndefined();
    expect(process.env.http_proxy).toBeUndefined();
    expect(process.env.NO_PROXY).toBeUndefined();
    expect(process.env.no_proxy).toBeUndefined();
  });

  it('does nothing', () => {
    vi.stubEnv('no_proxy', noProxy);
    bootstrap();
    expect(hasProxy()).toBeFalse();
  });

  it('sanitizes password from HTTP_PROXY credentials', () => {
    vi.stubEnv('HTTP_PROXY', 'http://user:s3cr3t@example.org');
    bootstrap();
    expect(addSecretForSanitizing).toHaveBeenCalledWith('s3cr3t', 'global');
  });

  it('sanitizes password from HTTPS_PROXY credentials', () => {
    vi.stubEnv('HTTPS_PROXY', 'http://user:s3cr3t@example.org');
    bootstrap();
    expect(addSecretForSanitizing).toHaveBeenCalledWith('s3cr3t', 'global');
  });

  it('does not sanitize username-only proxy credentials', () => {
    vi.stubEnv('HTTP_PROXY', 'http://user@example.org');
    bootstrap();
    expect(addSecretForSanitizing).not.toHaveBeenCalled();
  });

  it('sanitizes password-only proxy credentials', () => {
    vi.stubEnv('HTTP_PROXY', 'http://:s3cr3t@example.org');
    bootstrap();
    expect(addSecretForSanitizing).toHaveBeenCalledWith('s3cr3t', 'global');
  });

  it('does not sanitize when proxy has no credentials', () => {
    vi.stubEnv('HTTP_PROXY', httpProxy);
    bootstrap();
    expect(addSecretForSanitizing).not.toHaveBeenCalled();
  });

  describe('routing', () => {
    // self-signed for example.com, *.example.com, localhost and 127.0.0.1, valid until 2126
    const certificate = codeBlock`
      -----BEGIN CERTIFICATE-----
      MIIBljCCATygAwIBAgIUI1M3LDtgKahqxBD5BLNsbKa1XTEwCgYIKoZIzj0EAwIw
      FDESMBAGA1UEAwwJbG9jYWxob3N0MCAXDTI2MTIxMjE1MzMxNVoYDzIxMjYxMTE4
      MTUzMzE1WjAUMRIwEAYDVQQDDAlsb2NhbGhvc3QwWTATBgcqhkjOPQIBBggqhkjO
      PQMBBwNCAATlnlJbuzC/8i2gw8bFSavYBmlVpp8h3d8Dc76xlpWHAQyeovIzREeZ
      n9lfCQzkW511IsFk2G2DpxgW+nNRoicko2owaDAdBgNVHQ4EFgQUSYCrOLN9Hnvb
      Tbxxa22yc2yXJSowDwYDVR0TAQH/BAUwAwEB/zA2BgNVHREELzAtgglsb2NhbGhv
      c3SCDSouZXhhbXBsZS5jb22CC2V4YW1wbGUuY29thwR/AAABMAoGCCqGSM49BAMC
      A0gAMEUCIET+DRrZKpEAu6Oxgu/n1HGZ9G6mMVXSP+UeOEwc2GLaAiEA4kXvcdyN
      IMJ5XUJz+9CtQomf4ZF41Dt05ISfZMMGwh8=
      -----END CERTIFICATE-----
    `;
    const privateKey = codeBlock`
      -----BEGIN PRIVATE KEY-----
      MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgKuvY2sda3xOagIrt
      d7RMlA1bOyEGG24TJm2M7oQqmrihRANCAATlnlJbuzC/8i2gw8bFSavYBmlVpp8h
      3d8Dc76xlpWHAQyeovIzREeZn9lfCQzkW511IsFk2G2DpxgW+nNRoick
      -----END PRIVATE KEY-----
    `;

    interface ProxiedRequest {
      method: string | undefined;
      url: string | undefined;
      proxyAuthorization: string | undefined;
    }

    interface ReceivedRequest {
      server: 'http' | 'https';
      host: string | undefined;
      url: string | undefined;
    }

    let proxied: ProxiedRequest[];
    // requests which reached the target servers, which answer with fixed bodies so that no request input is reflected
    let received: ReceivedRequest[];
    let proxyUrl: string;
    let httpPort: number;
    let httpsPort: number;
    let servers: net.Server[];
    let sockets: Set<net.Socket>;
    // proxy responses by `host:port`, for AWS SDK clients which parse what they get
    let replies: Map<string, { contentType: string; body: string }>;

    function track(socket: net.Socket): void {
      sockets.add(socket);
      socket.on('error', () => undefined);
    }

    async function listen(server: net.Server): Promise<number> {
      servers.push(server);
      server.on('connection', track);
      await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address() as net.AddressInfo;
      return address.port;
    }

    function record(req: http.IncomingMessage): void {
      proxied.push({
        method: req.method,
        url: req.url,
        proxyAuthorization: req.headers['proxy-authorization'],
      });
    }

    function respondDirect(
      server: ReceivedRequest['server'],
    ): http.RequestListener {
      return (req, res) => {
        received.push({ server, host: req.headers.host, url: req.url });
        res.end(server);
      };
    }

    function lookupLoopback(
      _hostname: string,
      options: dns.LookupOptions,
      callback: (
        err: null,
        address: string | dns.LookupAddress[],
        family?: number,
      ) => void,
    ): void {
      if (options.all) {
        callback(null, [{ address: '127.0.0.1', family: 4 }]);
        return;
      }
      callback(null, '127.0.0.1', 4);
    }

    async function get(url: string): Promise<string> {
      const { body } = await new Http('proxy-test').getText(url);
      return body;
    }

    function basicAuth(credentials: string): string {
      return `Basic ${Buffer.from(credentials).toString('base64')}`;
    }

    beforeEach(async () => {
      proxied = [];
      received = [];
      replies = new Map();
      servers = [];
      sockets = new Set();

      // every test hostname resolves to the local servers
      vi.spyOn(dns, 'lookup').mockImplementation(
        lookupLoopback as typeof dns.lookup,
      );
      // `lookup(hostname, { all: true })` resolves to a list
      vi.spyOn(dnsPromises, 'lookup').mockResolvedValue([
        { address: '127.0.0.1', family: 4 },
      ] as never);
      hostRules.add({ httpsCertificateAuthority: certificate });

      httpPort = await listen(http.createServer(respondDirect('http')));
      httpsPort = await listen(
        https.createServer(
          { cert: certificate, key: privateKey },
          respondDirect('https'),
        ),
      );

      // answers plain requests itself and tunnels every CONNECT to the local https server
      const proxy = http.createServer((req, res) => {
        record(req);
        const reply = replies.get(`${req.headers.host}`);
        if (reply) {
          res.setHeader('content-type', reply.contentType);
          res.end(reply.body);
          return;
        }
        res.end('proxy');
      });
      proxy.on(
        'connect',
        (req: http.IncomingMessage, socket: net.Socket, head: Buffer) => {
          record(req);
          const upstream = net.connect(httpsPort, '127.0.0.1', () => {
            socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            upstream.write(head);
            upstream.pipe(socket);
            socket.pipe(upstream);
          });
          track(upstream);
        },
      );
      const proxyPort = await listen(proxy);
      proxyUrl = `http://127.0.0.1:${proxyPort}`;
    });

    afterEach(async () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await Promise.all(
        servers.map(
          (server) =>
            new Promise((resolve) => {
              server.close(resolve);
            }),
        ),
      );
    });

    it('connects directly without proxy environment variables', async () => {
      bootstrap();

      const httpBody = await get(`http://example.com:${httpPort}/http`);
      const httpsBody = await get(`https://example.com:${httpsPort}/https`);

      expect(hasProxy()).toBeFalse();
      expect(httpBody).toBe('http');
      expect(httpsBody).toBe('https');
      expect(received).toEqual([
        { server: 'http', host: `example.com:${httpPort}`, url: '/http' },
        { server: 'https', host: `example.com:${httpsPort}`, url: '/https' },
      ]);
      expect(proxied).toEqual([]);
    });

    it('sends http requests through HTTP_PROXY', async () => {
      vi.stubEnv('HTTP_PROXY', proxyUrl);
      bootstrap();

      const body = await get(`http://example.com:${httpPort}/http`);

      expect(hasProxy()).toBeTrue();
      expect(body).toBe('proxy');
      expect(received).toEqual([]);
      expect(proxied).toEqual([
        {
          method: 'GET',
          url: `http://example.com:${httpPort}/http`,
          proxyAuthorization: undefined,
        },
      ]);
    });

    it('tunnels https requests through HTTP_PROXY when HTTPS_PROXY is not set', async () => {
      vi.stubEnv('HTTP_PROXY', proxyUrl);
      bootstrap();

      const body = await get(`https://example.com:${httpsPort}/https`);

      expect(body).toBe('https');
      expect(received).toEqual([
        { server: 'https', host: `example.com:${httpsPort}`, url: '/https' },
      ]);
      expect(proxied).toEqual([
        {
          method: 'CONNECT',
          url: `example.com:${httpsPort}`,
          proxyAuthorization: undefined,
        },
      ]);
    });

    it('tunnels https requests through HTTPS_PROXY and sends http requests directly', async () => {
      vi.stubEnv('HTTPS_PROXY', proxyUrl);
      bootstrap();

      const httpsBody = await get(`https://example.com:${httpsPort}/https`);
      const httpBody = await get(`http://example.com:${httpPort}/http`);

      expect(hasProxy()).toBeTrue();
      expect(httpsBody).toBe('https');
      expect(httpBody).toBe('http');
      expect(received).toEqual([
        { server: 'https', host: `example.com:${httpsPort}`, url: '/https' },
        { server: 'http', host: `example.com:${httpPort}`, url: '/http' },
      ]);
      expect(proxied).toEqual([
        {
          method: 'CONNECT',
          url: `example.com:${httpsPort}`,
          proxyAuthorization: undefined,
        },
      ]);
    });

    it('accepts proxy URLs with surrounding whitespace and an upper case scheme', async () => {
      const untidyProxyUrl = ` ${proxyUrl.replace('http://', 'HTTP://')}\n`;
      vi.stubEnv('HTTP_PROXY', untidyProxyUrl);
      vi.stubEnv('HTTPS_PROXY', untidyProxyUrl);
      bootstrap();

      const httpBody = await get(`http://example.com:${httpPort}/http`);
      const httpsBody = await get(`https://example.com:${httpsPort}/https`);

      expect(httpBody).toBe('proxy');
      expect(httpsBody).toBe('https');
      expect(proxied).toEqual([
        {
          method: 'GET',
          url: `http://example.com:${httpPort}/http`,
          proxyAuthorization: undefined,
        },
        {
          method: 'CONNECT',
          url: `example.com:${httpsPort}`,
          proxyAuthorization: undefined,
        },
      ]);
      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.fatal).not.toHaveBeenCalled();
    });

    it('uses lower case http_proxy and https_proxy', async () => {
      vi.stubEnv('http_proxy', proxyUrl);
      vi.stubEnv('https_proxy', proxyUrl);
      bootstrap();

      const httpBody = await get(`http://example.com:${httpPort}/http`);
      const httpsBody = await get(`https://example.com:${httpsPort}/https`);

      expect(hasProxy()).toBeTrue();
      expect(httpBody).toBe('proxy');
      expect(httpsBody).toBe('https');
      expect(received).toEqual([
        { server: 'https', host: `example.com:${httpsPort}`, url: '/https' },
      ]);
      expect(proxied).toEqual([
        {
          method: 'GET',
          url: `http://example.com:${httpPort}/http`,
          proxyAuthorization: undefined,
        },
        {
          method: 'CONNECT',
          url: `example.com:${httpsPort}`,
          proxyAuthorization: undefined,
        },
      ]);
    });

    it('sends the proxy credentials to the proxy and sanitizes the encoded and decoded password', async () => {
      const credentialsUrl = proxyUrl.replace('//', '//user:p%40ss@');
      vi.stubEnv('HTTP_PROXY', credentialsUrl);
      vi.stubEnv('HTTPS_PROXY', credentialsUrl);
      // the host rule with the certificate authority has registered secrets as well
      addSecretForSanitizing.mockClear();
      bootstrap();

      const httpBody = await get(`http://example.com:${httpPort}/http`);
      const httpsBody = await get(`https://example.com:${httpsPort}/https`);

      expect(httpBody).toBe('proxy');
      expect(httpsBody).toBe('https');
      expect(proxied).toEqual([
        {
          method: 'GET',
          url: `http://example.com:${httpPort}/http`,
          proxyAuthorization: basicAuth('user:p@ss'),
        },
        {
          method: 'CONNECT',
          url: `example.com:${httpsPort}`,
          proxyAuthorization: basicAuth('user:p@ss'),
        },
      ]);
      expect(addSecretForSanitizing.mock.calls).toEqual([
        ['p%40ss', 'global'],
        ['p@ss', 'global'],
        ['p%40ss', 'global'],
        ['p@ss', 'global'],
      ]);
    });

    it('proxies hosts with a keepAlive host rule', async () => {
      hostRules.add({ matchHost: 'keepalive.example.com', keepAlive: true });
      vi.stubEnv('HTTP_PROXY', proxyUrl);
      vi.stubEnv('HTTPS_PROXY', proxyUrl);
      bootstrap();

      const httpBody = await get(`http://keepalive.example.com:${httpPort}/a`);
      const httpsBody = await get(
        `https://keepalive.example.com:${httpsPort}/b`,
      );

      expect(httpBody).toBe('proxy');
      expect(httpsBody).toBe('https');
      expect(received).toEqual([
        {
          server: 'https',
          host: `keepalive.example.com:${httpsPort}`,
          url: '/b',
        },
      ]);
      expect(proxied).toEqual([
        {
          method: 'GET',
          url: `http://keepalive.example.com:${httpPort}/a`,
          proxyAuthorization: undefined,
        },
        {
          method: 'CONNECT',
          url: `keepalive.example.com:${httpsPort}`,
          proxyAuthorization: undefined,
        },
      ]);
    });

    it('bypasses hosts with a keepAlive host rule which match NO_PROXY', async () => {
      hostRules.add({ matchHost: 'keepalive.example.com', keepAlive: true });
      vi.stubEnv('HTTP_PROXY', proxyUrl);
      vi.stubEnv('HTTPS_PROXY', proxyUrl);
      vi.stubEnv('NO_PROXY', 'keepalive.example.com');
      bootstrap();

      const httpBody = await get(`http://keepalive.example.com:${httpPort}/a`);
      const httpsBody = await get(
        `https://keepalive.example.com:${httpsPort}/b`,
      );

      expect(httpBody).toBe('http');
      expect(httpsBody).toBe('https');
      expect(received).toEqual([
        {
          server: 'http',
          host: `keepalive.example.com:${httpPort}`,
          url: '/a',
        },
        {
          server: 'https',
          host: `keepalive.example.com:${httpsPort}`,
          url: '/b',
        },
      ]);
      expect(proxied).toEqual([]);
    });

    it('tunnels https requests to hosts not matching NO_PROXY', async () => {
      vi.stubEnv('HTTPS_PROXY', proxyUrl);
      vi.stubEnv('NO_PROXY', 'example.com');
      bootstrap();

      const directBody = await get(`https://example.com:${httpsPort}/a`);
      const proxiedBody = await get(`https://sub.example.com:${httpsPort}/b`);

      expect(directBody).toBe('https');
      expect(proxiedBody).toBe('https');
      expect(received).toEqual([
        { server: 'https', host: `example.com:${httpsPort}`, url: '/a' },
        { server: 'https', host: `sub.example.com:${httpsPort}`, url: '/b' },
      ]);
      expect(proxied).toEqual([
        {
          method: 'CONNECT',
          url: `sub.example.com:${httpsPort}`,
          proxyAuthorization: undefined,
        },
      ]);
    });

    it('reads lower case no_proxy', async () => {
      vi.stubEnv('HTTP_PROXY', proxyUrl);
      vi.stubEnv('no_proxy', 'example.com');
      bootstrap();

      const body = await get(`http://example.com:${httpPort}/a`);

      expect(body).toBe('http');
      expect(received).toEqual([
        { server: 'http', host: `example.com:${httpPort}`, url: '/a' },
      ]);
      expect(proxied).toEqual([]);
    });

    describe('AWS SDK', () => {
      let awsDir: DirectoryResult;

      beforeEach(async () => {
        // isolate the SDK from the AWS configuration of the machine running the tests
        awsDir = await dir({ unsafeCleanup: true });
        const configFile = upath.join(awsDir.path, 'config');
        await fs.writeFile(
          configFile,
          codeBlock`
            [profile proxy-test]
            role_arn = arn:aws:iam::123456789012:role/proxy-test
            credential_source = Environment
          `,
        );
        vi.stubEnv('AWS_CONFIG_FILE', configFile);
        vi.stubEnv(
          'AWS_SHARED_CREDENTIALS_FILE',
          upath.join(awsDir.path, 'credentials'),
        );
        vi.stubEnv('AWS_PROFILE', undefined);
        vi.stubEnv('AWS_REGION', 'us-east-1');
        vi.stubEnv('AWS_ACCESS_KEY_ID', 'AKIDPROXYTEST');
        vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'proxy-test-secret');
        vi.stubEnv('AWS_SESSION_TOKEN', undefined);
        vi.stubEnv('AWS_EC2_METADATA_DISABLED', 'true');
        vi.stubEnv('AWS_ENDPOINT_URL', undefined);
      });

      afterEach(async () => {
        await awsDir.cleanup();
      });

      it('sends S3 requests through the proxy', async () => {
        vi.stubEnv('HTTP_PROXY', proxyUrl);
        bootstrap();
        const client = getS3Client(`http://s3.example.com:${httpPort}`, true, {
          accessKeyId: 'AKIDS3',
          secretAccessKey: 's3-secret',
        });

        const response = await client.send(
          new GetObjectCommand({ Bucket: 'bucket', Key: 'key' }),
        );
        const body = await response.Body?.transformToString();

        expect(body).toBe('proxy');
        expect(received).toEqual([]);
        expect(proxied).toEqual([
          {
            method: 'GET',
            url: `http://s3.example.com:${httpPort}/bucket/key?x-id=GetObject`,
            proxyAuthorization: undefined,
          },
        ]);
      });

      it('tunnels https S3 requests through the proxy', async () => {
        vi.stubEnv('HTTPS_PROXY', proxyUrl);
        // the SDK has its own agents, which only trust the default certificate authorities
        const defaultCertificates = tls.getCACertificates('default');
        tls.setDefaultCACertificates([...defaultCertificates, certificate]);
        bootstrap();
        const client = getS3Client(
          `https://s3.example.com:${httpsPort}`,
          true,
          { accessKeyId: 'AKIDS3', secretAccessKey: 's3-secret' },
        );

        try {
          const response = await client.send(
            new GetObjectCommand({ Bucket: 'bucket', Key: 'key' }),
          );
          const body = await response.Body?.transformToString();

          expect(body).toBe('https');
        } finally {
          tls.setDefaultCACertificates(defaultCertificates);
        }
        expect(received).toEqual([
          {
            server: 'https',
            host: `s3.example.com:${httpsPort}`,
            url: '/bucket/key?x-id=GetObject',
          },
        ]);
        expect(proxied).toEqual([
          {
            method: 'CONNECT',
            url: `s3.example.com:${httpsPort}`,
            proxyAuthorization: undefined,
          },
        ]);
      });

      it('sends S3 requests directly without proxy', async () => {
        bootstrap();
        const client = getS3Client(`http://s3.example.com:${httpPort}`, true, {
          accessKeyId: 'AKIDS3',
          secretAccessKey: 's3-secret',
        });

        const response = await client.send(
          new GetObjectCommand({ Bucket: 'bucket', Key: 'key' }),
        );
        const body = await response.Body?.transformToString();

        expect(body).toBe('http');
        expect(received).toEqual([
          {
            server: 'http',
            host: `s3.example.com:${httpPort}`,
            url: '/bucket/key?x-id=GetObject',
          },
        ]);
        expect(proxied).toEqual([]);
      });

      it('sends CodeCommit requests through the proxy', async () => {
        vi.stubEnv('HTTP_PROXY', proxyUrl);
        vi.stubEnv(
          'AWS_ENDPOINT_URL_CODECOMMIT',
          `http://codecommit.example.com:${httpPort}`,
        );
        replies.set(`codecommit.example.com:${httpPort}`, {
          contentType: 'application/x-amz-json-1.1',
          body: '{"repositories":[{"repositoryName":"proxied"}]}',
        });
        bootstrap();
        codeCommitClient.buildCodeCommitClient();

        const response = await codeCommitClient.listRepositories();

        expect(response.repositories).toEqual([{ repositoryName: 'proxied' }]);
        expect(proxied).toEqual([
          {
            method: 'POST',
            url: `http://codecommit.example.com:${httpPort}/`,
            proxyAuthorization: undefined,
          },
        ]);
      });

      it('sends the role assumption of a credential provider through the proxy', async () => {
        vi.stubEnv('HTTP_PROXY', proxyUrl);
        vi.stubEnv(
          'AWS_ENDPOINT_URL_STS',
          `http://sts.example.com:${httpPort}`,
        );
        vi.stubEnv(
          'AWS_ENDPOINT_URL_EC2',
          `http://ec2.example.com:${httpPort}`,
        );
        replies.set(`sts.example.com:${httpPort}`, {
          contentType: 'text/xml',
          body: codeBlock`
            <AssumeRoleResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/">
              <AssumeRoleResult>
                <Credentials>
                  <AccessKeyId>AKIDASSUMED</AccessKeyId>
                  <SecretAccessKey>assumed-secret</SecretAccessKey>
                  <SessionToken>assumed-token</SessionToken>
                  <Expiration>2100-01-01T00:00:00Z</Expiration>
                </Credentials>
                <AssumedRoleUser>
                  <Arn>arn:aws:sts::123456789012:assumed-role/proxy-test/renovate</Arn>
                  <AssumedRoleId>AROAPROXYTEST:renovate</AssumedRoleId>
                </AssumedRoleUser>
              </AssumeRoleResult>
            </AssumeRoleResponse>
          `,
        });
        replies.set(`ec2.example.com:${httpPort}`, {
          contentType: 'text/xml',
          body: codeBlock`
            <DescribeImagesResponse xmlns="http://ec2.amazonaws.com/doc/2016-11-15/">
              <imagesSet>
                <item>
                  <imageId>ami-0123456789abcdef0</imageId>
                  <name>proxied-image</name>
                  <creationDate>2026-01-01T00:00:00.000Z</creationDate>
                </item>
              </imagesSet>
            </DescribeImagesResponse>
          `,
        });
        bootstrap();

        const result = await getPkgReleases({
          datasource: 'aws-machine-image',
          packageName:
            '[{"Name":"name","Values":["proxied-image"]},{"profile":"proxy-test","region":"us-east-1"}]',
        });

        expect(result).toEqual({
          releases: [
            {
              isDeprecated: false,
              newDigest: 'proxied-image',
              releaseTimestamp: '2026-01-01T00:00:00.000Z',
              version: 'ami-0123456789abcdef0',
            },
          ],
        });
        expect(proxied).toEqual([
          {
            method: 'POST',
            url: `http://sts.example.com:${httpPort}/`,
            proxyAuthorization: undefined,
          },
          {
            method: 'POST',
            url: `http://ec2.example.com:${httpPort}/`,
            proxyAuthorization: undefined,
          },
        ]);
      });
    });

    it.each`
      noProxy                     | host
      ${'example.com'}            | ${'example.com'}
      ${'EXAMPLE.COM'}            | ${'example.com'}
      ${'.example.com'}           | ${'example.com'}
      ${'.example.com'}           | ${'deep.sub.example.com'}
      ${'*.example.com'}          | ${'sub.example.com'}
      ${'*.example.com'}          | ${'deep.sub.example.com'}
      ${'*'}                      | ${'example.com'}
      ${'example.com:{port}'}     | ${'example.com'}
      ${'other.org,example.com'}  | ${'example.com'}
      ${'other.org, example.com'} | ${'example.com'}
      ${'other.org example.com'}  | ${'example.com'}
      ${'127.0.0.1'}              | ${'127.0.0.1'}
      ${'127.0.0.*'}              | ${'127.0.0.1'}
      ${'127.*'}                  | ${'127.0.0.1'}
    `(
      'NO_PROXY=$noProxy sends requests to $host directly',
      async ({ noProxy, host }: { noProxy: string; host: string }) => {
        vi.stubEnv('HTTP_PROXY', proxyUrl);
        vi.stubEnv('NO_PROXY', noProxy.replace('{port}', `${httpPort}`));
        bootstrap();

        const body = await get(`http://${host}:${httpPort}/no-proxy`);

        expect(body).toBe('http');
        expect(received).toEqual([
          { server: 'http', host: `${host}:${httpPort}`, url: '/no-proxy' },
        ]);
        expect(proxied).toEqual([]);
      },
    );

    it.each`
      noProxy            | host
      ${'example.com'}   | ${'sub.example.com'}
      ${'*.example.com'} | ${'example.com'}
      ${'example.com:1'} | ${'example.com'}
      ${'other.org'}     | ${'example.com'}
      ${'other.*'}       | ${'example.com'}
      ${'10.*'}          | ${'127.0.0.1'}
    `(
      'NO_PROXY=$noProxy sends requests to $host through the proxy',
      async ({ noProxy, host }: { noProxy: string; host: string }) => {
        vi.stubEnv('HTTP_PROXY', proxyUrl);
        vi.stubEnv('NO_PROXY', noProxy);
        bootstrap();
        const url = `http://${host}:${httpPort}/no-proxy`;

        const body = await get(url);

        expect(body).toBe('proxy');
        expect(received).toEqual([]);
        expect(proxied).toEqual([
          { method: 'GET', url, proxyAuthorization: undefined },
        ]);
      },
    );
  });
});
