import { createSign } from 'node:crypto';
import { createServer } from '@emulators/core';
import type { GitHubSeedConfig } from '@emulators/github';
import {
  createAppKeyResolver,
  getGitHubStore,
  githubPlugin,
  materializeGitHubSeedConfig,
  seedFromConfig,
} from '@emulators/github';
import * as httpMock from '~test/http-mock.ts';
import { fakeSha, git } from '~test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import * as repository from '../../../util/cache/repository/index.ts';
import type { CommitFilesConfig } from '../../../util/git/types.ts';
import * as hostRules from '../../../util/host-rules.ts';
import { setBaseUrl } from '../../../util/http/github.ts';
import { toLongCommitSha } from '../../../util/schema-utils/git.ts';
import * as github from './index.ts';
import { GithubScm } from './scm.ts';

// Runs the real GitHub platform and GithubScm against an in-process GitHub API emulator
// (@emulators/github), so the emulator's installation-scope rules decide which token may write
// to which repository. Limits: GraphQL is still mocked with nock, git is still mocked with
// util/git, and the emulator's 403 response is not GitHub's own 403 message.

vi.mock('timers/promises');
vi.mock('../../../util/http/queue.ts');

const githubApiHost = 'https://api.github.com';
const forkToken = 'ghp_forkowner';
const appId = 4242;
const installationId = 100;
const gitCommitSha = fakeSha('a1');
const fetchedSha = fakeSha('0abcdef');

const seedConfig: GitHubSeedConfig = {
  // unknown tokens get 401 instead of acting as anonymous; it is not what refuses the fork write
  strict_scopes: true,
  users: [{ login: 'fork-owner', name: 'Fork Owner' }],
  orgs: [{ login: 'upstream-org' }],
  repos: [{ owner: 'upstream-org', name: 'app', auto_init: true }],
  apps: [
    {
      app_id: appId,
      slug: 'renovate-app',
      name: 'Renovate App',
      permissions: {
        contents: 'write',
        pull_requests: 'write',
        metadata: 'read',
      },
      // installed on the upstream owner only: the emulator refuses App writes to the fork,
      // which is owned by fork-owner, because the installation does not cover it
      installations: [
        { installation_id: installationId, account: 'upstream-org' },
      ],
    },
  ],
};

interface EmulatorRequest {
  method: string;
  path: string;
  status: number;
  token: string | undefined;
}

let privateKey: string;
let materializedSeed: GitHubSeedConfig;
let emulator: ReturnType<typeof createServer>;
let requests: EmulatorRequest[];
let appToken: string;

async function emulatorFetch(
  method: string,
  path: string,
  token?: string,
  body?: unknown,
): Promise<Response> {
  return emulator.app.fetch(
    new Request(`${githubApiHost}${path}`, {
      method,
      headers: {
        ...(token && { authorization: `Bearer ${token}` }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}

function base64UrlJson(part: object): string {
  return Buffer.from(JSON.stringify(part)).toString('base64url');
}

// An App JWT signed with the App's key, as GitHub requires for minting installation tokens
function appJwt(): string {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${base64UrlJson({ alg: 'RS256', typ: 'JWT' })}.${base64UrlJson({ iat: now - 60, exp: now + 540, iss: appId })}`;
  const signature = createSign('RSA-SHA256')
    .update(unsigned)
    .sign(privateKey, 'base64url');
  return `${unsigned}.${signature}`;
}

async function startEmulator(): Promise<void> {
  emulator = createServer(githubPlugin, {
    baseUrl: githubApiHost,
    tokens: { [forkToken]: { login: 'fork-owner', id: 0, scopes: ['repo'] } },
    // App keys live in the store, which exists only once the server does
    appKeyResolver: (id) => createAppKeyResolver(emulator.store)(id),
  });
  githubPlugin.seed?.(emulator.store, githubApiHost);
  seedFromConfig(emulator.store, githubApiHost, materializedSeed);

  // the fork owner forks the upstream repository with their own token
  const fork = await emulatorFetch(
    'POST',
    '/repos/upstream-org/app/forks',
    forkToken,
    {},
  );
  expect(fork.status).toBe(202);

  const minted = await emulatorFetch(
    'POST',
    `/app/installations/${installationId}/access_tokens`,
    appJwt(),
    {},
  );
  expect(minted.status).toBe(201);
  appToken = ((await minted.json()) as { token: string }).token;
}

async function forwardToEmulator(
  this: { req: { method: string; headers: Record<string, string> } },
  path: string,
  body: httpMock.Body,
): Promise<[number, string, Record<string, string>]> {
  const { method, headers } = this.req;
  const token = headers.authorization?.replace(/^\S+\s+/, '');
  const res = await emulatorFetch(
    method,
    path,
    token,
    method === 'GET' || method === 'HEAD' ? undefined : body,
  );
  requests.push({ method, path, status: res.status, token });
  return [res.status, await res.text(), Object.fromEntries(res.headers)];
}

// Every REST request to api.github.com is answered by the emulator, GraphQL is left to nock.
// The interceptors are optional: they only stand in for the server, and each test asserts on
// the recorded `requests` and on the emulator state.
function forwardRestToEmulator(): void {
  for (const method of ['GET', 'HEAD', 'POST', 'PATCH']) {
    httpMock
      .scope(githubApiHost)
      .persist()
      .intercept((path) => !path.startsWith('/graphql'), method)
      .optionally()
      .reply(forwardToEmulator);
  }
}

function headOf(owner: string): { sha: string; treeSha: string } {
  const gh = getGitHubStore(emulator.store);
  const repo = gh.repos.findOneBy('full_name', `${owner}/app`)!;
  const sha = gh.refs
    .findBy('repo_id', repo.id)
    .find(({ ref }) => ref === 'refs/heads/main')!.sha;
  const commit = gh.commits
    .findBy('repo_id', repo.id)
    .find((c) => c.sha === sha)!;
  return { sha, treeSha: commit.tree_sha };
}

async function initGithub(withForkToken: boolean): Promise<void> {
  await github.initPlatform({
    token: appToken,
    username: 'renovate-app[bot]',
    gitAuthor: 'Renovate App <bot@example.com>',
  });
  hostRules.add({
    hostType: 'github',
    matchHost: githubApiHost,
    token: `x-access-token:${appToken}`,
  });
  // emulate has no GraphQL API, so the repository query initRepo sends stays mocked
  httpMock
    .scope(githubApiHost)
    .post('/graphql')
    .reply(200, {
      data: {
        repository: {
          isFork: false,
          sshUrl: 'git@github.com:upstream-org/app.git',
          isArchived: false,
          nameWithOwner: 'upstream-org/app',
          squashMergeAllowed: true,
          defaultBranchRef: {
            name: 'main',
            target: { oid: headOf('upstream-org').sha },
          },
        },
      },
    });
  forwardRestToEmulator();
  await github.initRepo({
    repository: 'upstream-org/app',
    forkToken: withForkToken ? forkToken : undefined,
  });
}

describe('modules/platform/github/scm.emulator', () => {
  const githubScm = new GithubScm();

  beforeAll(async () => {
    const materialized = await materializeGitHubSeedConfig(seedConfig);
    materializedSeed = materialized.config;
    privateKey = materialized.generatedPrivateKeys[0].private_key;
  });

  beforeEach(async () => {
    GlobalConfig.reset();
    github.resetConfigs();
    setBaseUrl(githubApiHost);
    delete repository.getCache().platform;
    requests = [];
    await startEmulator();
  });

  function commitConfig(): CommitFilesConfig {
    return {
      baseBranch: 'main',
      branchName: 'renovate/foo',
      files: [{ type: 'addition', path: 'foo.bar', contents: 'foobar' }],
      message: 'Foobar',
      platformCommit: 'auto',
    };
  }

  // The git side of a platform commit: git would push the parent commit's objects and the new
  // blob, so the test puts them where git would have pushed them.
  async function preparePlatformCommit(owner: string): Promise<void> {
    const blob = await emulatorFetch(
      'POST',
      `/repos/${owner}/app/git/blobs`,
      owner === 'fork-owner' ? forkToken : appToken,
      { content: 'foobar', encoding: 'utf-8' },
    );
    expect(blob.status).toBe(201);
    const { sha: blobSha } = (await blob.json()) as { sha: string };
    const { sha, treeSha } = headOf(owner);
    git.prepareCommit.mockResolvedValue({
      parentCommitSha: toLongCommitSha(sha),
      commitSha: fakeSha('7654321'),
      files: [],
    });
    git.pushCommitToRenovateRef.mockResolvedValue(undefined);
    git.getCommitTreeSha.mockResolvedValue(toLongCommitSha(treeSha));
    git.diffCommitTree.mockResolvedValue([
      {
        path: 'foo.bar',
        mode: '100644',
        type: 'blob',
        sha: toLongCommitSha(blobSha),
      },
    ]);
    git.fetchBranch.mockResolvedValue(fetchedSha);
  }

  it('the App token may write to the upstream repository but not to the fork', async () => {
    const tree = {
      tree: [{ path: 'a', mode: '100644', type: 'blob', content: 'a' }],
    };

    const upstream = await emulatorFetch(
      'POST',
      '/repos/upstream-org/app/git/trees',
      appToken,
      tree,
    );
    const fork = await emulatorFetch(
      'POST',
      '/repos/fork-owner/app/git/trees',
      appToken,
      tree,
    );

    expect(appToken).toStartWith('ghs_');
    expect(upstream.status).toBe(201);
    expect(fork.status).toBe(403);
  });

  it('does not send platform commit writes with the App token to the fork in fork mode', async () => {
    git.commitFiles.mockResolvedValue(gitCommitSha);
    await initGithub(true);
    await preparePlatformCommit('fork-owner');

    const res = await githubScm.commitAndPush(commitConfig());

    expect(requests.filter(({ method }) => method !== 'GET')).toEqual([]);
    expect(git.prepareCommit).not.toHaveBeenCalled();
    expect(res).toBe(gitCommitSha);
    expect(git.commitFiles).toHaveBeenCalledOnce();
    expect(requests).toContainEqual({
      method: 'GET',
      path: '/repos/upstream-org/app/forks?per_page=100',
      status: 200,
      token: forkToken,
    });
  });

  it('commits via the REST API with a GitHub App token outside fork mode', async () => {
    await initGithub(false);
    await preparePlatformCommit('upstream-org');
    const parentSha = headOf('upstream-org').sha;

    const res = await githubScm.commitAndPush(commitConfig());

    expect(res).toBe(fetchedSha);
    expect(git.commitFiles).not.toHaveBeenCalled();
    const gh = getGitHubStore(emulator.store);
    const repo = gh.repos.findOneBy('full_name', 'upstream-org/app')!;
    const branch = gh.refs
      .findBy('repo_id', repo.id)
      .find(({ ref }) => ref === 'refs/heads/renovate/foo')!;
    const commit = gh.commits
      .findBy('repo_id', repo.id)
      .find(({ sha }) => sha === branch.sha);
    expect(requests.filter(({ method }) => method !== 'GET')).toEqual([
      {
        method: 'POST',
        path: '/repos/upstream-org/app/git/trees',
        status: 201,
        token: appToken,
      },
      {
        method: 'POST',
        path: '/repos/upstream-org/app/git/commits',
        status: 201,
        token: appToken,
      },
      {
        method: 'HEAD',
        path: `/repos/upstream-org/app/git/commits/${branch.sha}`,
        status: 200,
        token: appToken,
      },
      {
        method: 'POST',
        path: '/repos/upstream-org/app/git/refs',
        status: 201,
        token: appToken,
      },
    ]);
    expect(commit).toMatchObject({
      message: 'Foobar',
      parent_shas: [parentSha],
    });
  });
});
