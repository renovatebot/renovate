import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { execa } from 'execa';

// This test is mounted next to the dist directory in the built image.
const githubModule = './dist/modules/platform/github/utils.js';
const giteaModule = './dist/modules/platform/gitea/utils.js';
const giteaSchema = './dist/modules/platform/gitea/schema.js';
const hostRulesModule = './dist/util/host-rules.js';
const loggerModule = './dist/logger/index.js';

const github: typeof import('../../lib/modules/platform/github/utils.ts') =
  await import(githubModule);
const gitea: typeof import('../../lib/modules/platform/gitea/utils.ts') =
  await import(giteaModule);
const { Repo }: typeof import('../../lib/modules/platform/gitea/schema.ts') =
  await import(giteaSchema);
const hostRules: typeof import('../../lib/util/host-rules.ts') = await import(
  hostRulesModule
);
const logger: typeof import('../../lib/logger/index.ts') = await import(
  loggerModule
);

await logger.init();

const repository = 'owner/fixture';
const gitPath = `/${repository}.git`;
const token = 'fixture-token';
const marker = 'authenticated clone fixture\n';

const gitEnv = {
  PATH: process.env.PATH,
  GIT_ALLOW_PROTOCOL: 'http',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
};

async function git(
  args: string[],
  cwd: string,
  operation: string,
  requests?: string[],
): Promise<void> {
  const result = await execa('git', args, {
    cwd,
    extendEnv: false,
    env: gitEnv,
    reject: false,
    timeout: 10_000,
    killDescendants: true,
  });
  // Git errors can contain a credentialed URL. Only report the operation.
  assert.ok(
    !result.failed,
    `Git ${operation} failed${requests ? ` (${requests.join(', ')})` : ''}`,
  );
}

async function serveGit(
  request: IncomingMessage,
  response: ServerResponse,
  root: string,
  credentials: Set<string>,
  requests: string[],
): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  // Preserve the slash before Git's /info/refs suffix when redirecting discovery.
  if (request.method === 'GET' && url.pathname === `${gitPath}/info/refs`) {
    requests.push('info/refs: redirect');
    response
      .writeHead(301, { Location: `${gitPath}//info/refs${url.search}` })
      .end();
    return;
  }

  const discovery =
    request.method === 'GET' && url.pathname === `${gitPath}//info/refs`;
  const uploadPackPaths = [
    `${gitPath}/git-upload-pack`,
    `${gitPath}//git-upload-pack`,
  ];
  const uploadPack =
    request.method === 'POST' && uploadPackPaths.includes(url.pathname);
  if (!discovery && !uploadPack) {
    response.writeHead(404).end();
    return;
  }

  const operation = discovery ? 'info/refs' : 'git-upload-pack';
  if (!credentials.has(request.headers.authorization ?? '')) {
    requests.push(`${operation}: authentication required`);
    response
      .writeHead(401, { 'WWW-Authenticate': 'Basic realm="fixture"' })
      .end();
    return;
  }

  const result = await execa('git', ['http-backend'], {
    cwd: root,
    extendEnv: false,
    env: {
      ...gitEnv,
      GIT_PROJECT_ROOT: root,
      GIT_HTTP_EXPORT_ALL: '1',
      PATH_INFO: `${gitPath}/${operation}`,
      QUERY_STRING: url.search.slice(1),
      REQUEST_METHOD: request.method,
      CONTENT_TYPE: request.headers['content-type'],
      CONTENT_LENGTH: request.headers['content-length'],
      HTTP_GIT_PROTOCOL: request.headersDistinct['git-protocol']?.join(':'),
    },
    input: request,
    encoding: 'buffer',
    stripFinalNewline: false,
    timeout: 5_000,
    killDescendants: true,
  });

  const output = Buffer.from(result.stdout);
  const endOfHeaders = output.indexOf('\r\n\r\n');
  assert.ok(endOfHeaders > 0, 'git http-backend did not return CGI headers');
  const headers = output.subarray(0, endOfHeaders).toString();
  for (const header of headers.split('\r\n')) {
    const separator = header.indexOf(':');
    const name = header.slice(0, separator);
    const value = header.slice(separator + 1).trim();
    if (name.toLowerCase() === 'status') {
      const code = Number.parseInt(value, 10);
      assert.ok(
        code >= 100 && code <= 599,
        'git http-backend returned an invalid CGI status',
      );
      response.statusCode = code;
    } else {
      response.setHeader(name, value);
    }
  }
  const code = response.statusCode;
  requests.push(
    code >= 200 && code < 300
      ? `${operation}: authenticated`
      : `${operation}: HTTP ${code}`,
  );
  response.end(output.subarray(endOfHeaders + 4));
}

async function withGitFixture(
  acceptedCredentials: string[],
  run: (root: string, endpoint: string, requests: string[]) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'renovate-authenticated-clone-'));
  const requests: string[] = [];
  const credentials = new Set(
    acceptedCredentials.map(
      (value) => `Basic ${Buffer.from(value).toString('base64')}`,
    ),
  );
  const server = createServer((request, response) => {
    serveGit(request, response, root, credentials, requests).catch(() => {
      requests.push('git http-backend failed');
      response.writeHead(500).end();
    });
  });

  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    await run(root, `http://127.0.0.1:${address.port}`, requests);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    await rm(root, { recursive: true, force: true });
  }
}

function cloneTest(
  name: string,
  buildUrl: (endpoint: string) => string,
  ...acceptedCredentials: string[]
): void {
  void test(name, { timeout: 20_000 }, async () => {
    await withGitFixture(
      acceptedCredentials,
      async (root, endpoint, requests) => {
        const gitDir = join(root, `${repository}.git`);
        await mkdir(gitDir, { recursive: true });
        await git(['init', '--initial-branch=main'], gitDir, 'init');
        await writeFile(join(gitDir, 'marker.txt'), marker);
        await git(['add', 'marker.txt'], gitDir, 'add');
        await git(
          [
            '-c',
            'user.name=Fixture',
            '-c',
            'user.email=fixture@example.invalid',
            'commit',
            '-m',
            'Fixture',
          ],
          gitDir,
          'commit',
        );

        const url = buildUrl(endpoint);
        assert.ok(
          URL.parse(url)?.origin === endpoint,
          'Clone URL must target the fixture',
        );
        await git(
          ['-c', 'protocol.version=2', 'clone', url, 'clone'],
          root,
          'clone',
          requests,
        );
        assert.ok(
          requests.includes('info/refs: redirect'),
          'Git did not follow the discovery redirect',
        );
        assert.ok(
          requests.includes('git-upload-pack: authenticated'),
          'Git did not authenticate the pack request',
        );
        assert.equal(
          await readFile(join(root, 'clone/marker.txt'), 'utf8'),
          marker,
        );
      },
    );
  });
}

void test(
  'propagates a Git backend error for a missing repository',
  { timeout: 20_000 },
  async () => {
    const credential = `fixture:${token}`;
    await withGitFixture([credential], async (_root, endpoint, requests) => {
      const response = await fetch(
        `${endpoint}${gitPath}//info/refs?service=git-upload-pack`,
        {
          headers: {
            Authorization: `Basic ${Buffer.from(credential).toString('base64')}`,
          },
        },
      );

      assert.equal(response.status, 404);
      assert.equal(response.headers.get('status'), null);
      assert.deepEqual(requests, ['info/refs: HTTP 404']);
    });
  },
);

// The server accepts the legacy token-as-username form so clone success depends
// on Git/libcurl actually sending it, as it did before the upstream regression.
cloneTest(
  'GitHub PAT',
  (endpoint) =>
    github.getRepoUrl(repository, undefined, null, new URL(endpoint), token),
  `x-access-token:${token}`,
  `${token}:`,
);
cloneTest(
  'GitHub App token',
  (endpoint) =>
    github.getRepoUrl(
      repository,
      undefined,
      null,
      new URL(endpoint),
      `x-access-token:${token}`,
    ),
  `x-access-token:${token}`,
);
cloneTest(
  'Gitea/Forgejo token',
  (endpoint) => {
    hostRules.add({ hostType: 'gitea', matchHost: endpoint, token });
    const repo = Repo.parse({
      id: 1,
      full_name: repository,
      default_branch: 'main',
      clone_url: `${endpoint}${gitPath}`,
      owner: { id: 1, login: 'owner' },
      permissions: { admin: false, pull: true, push: false },
    });
    return gitea.getRepoUrl(repo, undefined, `${endpoint}/api/v1/`, 'gitea');
  },
  `${token}:x-oauth-basic`,
  `${token}:`,
);
