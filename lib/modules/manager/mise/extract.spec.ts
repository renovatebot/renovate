import { codeBlock } from 'common-tags';
import { Fixtures } from '~test/fixtures.ts';
import { fs } from '~test/util.ts';
import { coerceArray } from '../../../util/array.ts';
import { extractPackageFile } from './index.ts';

vi.mock('../../../util/fs/index.ts');

const miseFilename = 'mise.toml';

const mise1toml = Fixtures.get('Mise.1.toml');

describe('modules/manager/mise/extract', () => {
  describe('extractPackageFile()', () => {
    it('returns null for empty', async () => {
      await expect(extractPackageFile('', miseFilename)).resolves.toBeNull();
    });

    it('returns null for invalid TOML', async () => {
      await expect(extractPackageFile('foo', miseFilename)).resolves.toBeNull();
    });

    it('returns null for empty tools section', async () => {
      const content = codeBlock`
      [tools]
    `;
      await expect(
        extractPackageFile(content, miseFilename),
      ).resolves.toBeNull();
    });

    it('extracts tools - mise core plugins', async () => {
      const content = codeBlock`
      [tools]
      erlang = '23.3'
      node = '16'
      swift = '6.3.3'
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'erlang',
            depType: 'tools',
            currentValue: '23.3',
            datasource: 'github-tags',
          },
          {
            depName: 'node',
            depType: 'tools',
            currentValue: '16',
            datasource: 'node-version',
          },
          {
            depName: 'swift',
            depType: 'tools',
            currentValue: '6.3.3',
            datasource: 'github-releases',
            packageName: 'swiftlang/swift',
            extractVersion: '^swift-(?<version>.+)-RELEASE$',
          },
        ],
      });
    });

    it('extracts tools - mise registry tools', async () => {
      const content = codeBlock`
      [tools]
      actionlint = "1.7.7"
      astro = "1.34.0"
      aws-cli = "2.25.10"
      aws-vault = "6.6.1"
      buf = "1.27.0"
      caddy = "2.10.2"
      ccache = "4.11.3"
      clang-format = "20.1.0"
      committed = "1.1.7"
      conan = "2.24.0"
      consul = "1.14.3"
      gh = "2.87.0"
      dotenv-linter = "3.3.0"
      hivemind = "1.1.0"
      hk = "1.1.2"
      jq = "1.7.1"
      kafka = "apache-3.9.0"
      lefthook = "1.11.13"
      localstack = "4.3.0"
      lychee = "0.19.1"
      npm = "11.2.0"
      opentofu = "1.6.1"
      openfga = "1.14.0"
      packer = "1.15.0"
      pipx = "1.7.1"
      pkl = "0.28.2"
      protoc = "30.2"
      redis = "8.0.1"
      ruff = "0.11.12"
      rumdl = "0.1.58"
      shellcheck = "0.10.0"
      skeema = "1.12.3"
      sops = "3.10.2"
      sqlite = "3.50.1"
      stripe = "1.25.0"
      swiftformat = "0.58.0"
      swiftlint = "0.55.1"
      taplo = "0.10.0"
      tart = "2.31.0"
      terragrunt = "0.72.6"
      tilt = "0.34.0"
      tusd = "2.8.0"
      usage = "2.1.1"
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            currentValue: '1.7.7',
            datasource: 'github-releases',
            depName: 'actionlint',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'rhysd/actionlint',
          },
          {
            currentValue: '1.34.0',
            datasource: 'github-releases',
            depName: 'astro',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'astronomer/astro-cli',
          },
          {
            currentValue: '2.25.10',
            datasource: 'github-tags',
            depName: 'aws-cli',
            packageName: 'aws/aws-cli',
          },
          {
            currentValue: '6.6.1',
            datasource: 'github-releases',
            depName: 'aws-vault',
            extractVersion: '^v(?<version>\\S+)',
            packageName: '99designs/aws-vault',
          },
          {
            currentValue: '1.27.0',
            datasource: 'github-releases',
            depName: 'buf',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'bufbuild/buf',
          },
          {
            currentValue: '2.10.2',
            datasource: 'github-releases',
            depName: 'caddy',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'caddyserver/caddy',
          },
          {
            currentValue: '4.11.3',
            datasource: 'github-releases',
            depName: 'ccache',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'ccache/ccache',
          },
          {
            currentValue: '20.1.0',
            datasource: 'github-releases',
            depName: 'clang-format',
            extractVersion: '^llvmorg-(?<version>\\S+)',
            packageName: 'llvm/llvm-project',
          },
          {
            currentValue: '1.1.7',
            datasource: 'github-releases',
            depName: 'committed',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'crate-ci/committed',
          },
          {
            currentValue: '2.24.0',
            datasource: 'github-releases',
            depName: 'conan',
            packageName: 'conan-io/conan',
          },
          {
            currentValue: '1.14.3',
            datasource: 'github-releases',
            depName: 'consul',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'hashicorp/consul',
          },
          {
            currentValue: '2.87.0',
            datasource: 'github-releases',
            depName: 'gh',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'cli/cli',
          },
          {
            currentValue: '3.3.0',
            datasource: 'github-releases',
            depName: 'dotenv-linter',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'dotenv-linter/dotenv-linter',
          },
          {
            currentValue: '1.1.0',
            datasource: 'github-releases',
            depName: 'hivemind',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'DarthSim/hivemind',
          },
          {
            currentValue: '1.1.2',
            datasource: 'github-releases',
            depName: 'hk',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'jdx/hk',
          },
          {
            currentValue: '1.7.1',
            datasource: 'github-releases',
            depName: 'jq',
            extractVersion: '^jq-(?<version>\\S+)',
            packageName: 'jqlang/jq',
          },
          {
            currentValue: '3.9.0',
            datasource: 'github-tags',
            depName: 'kafka',
            packageName: 'apache/kafka',
          },
          {
            currentValue: '1.11.13',
            datasource: 'github-releases',
            depName: 'lefthook',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'evilmartians/lefthook',
          },
          {
            currentValue: '4.3.0',
            datasource: 'github-releases',
            depName: 'localstack',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'localstack/localstack',
          },
          {
            currentValue: '0.19.1',
            datasource: 'github-releases',
            depName: 'lychee',
            extractVersion: '^lychee-v(?<version>\\S+)',
            packageName: 'lycheeverse/lychee',
          },
          {
            currentValue: '11.2.0',
            datasource: 'npm',
            depName: 'npm',
            packageName: 'npm',
          },
          {
            currentValue: '1.6.1',
            datasource: 'github-releases',
            depName: 'opentofu',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'opentofu/opentofu',
          },
          {
            currentValue: '1.14.0',
            datasource: 'github-releases',
            depName: 'openfga',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'openfga/openfga',
          },
          {
            currentValue: '1.15.0',
            datasource: 'github-releases',
            depName: 'packer',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'hashicorp/packer',
          },
          {
            currentValue: '1.7.1',
            datasource: 'github-releases',
            depName: 'pipx',
            packageName: 'pypa/pipx',
          },
          {
            currentValue: '0.28.2',
            datasource: 'github-releases',
            depName: 'pkl',
            packageName: 'apple/pkl',
          },
          {
            currentValue: '30.2',
            datasource: 'github-releases',
            depName: 'protoc',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'protocolbuffers/protobuf',
          },
          {
            currentValue: '8.0.1',
            datasource: 'github-releases',
            depName: 'redis',
            packageName: 'redis/redis',
          },
          {
            currentValue: '0.11.12',
            datasource: 'github-releases',
            depName: 'ruff',
            packageName: 'astral-sh/ruff',
          },
          {
            currentValue: '0.1.58',
            datasource: 'github-releases',
            depName: 'rumdl',
            packageName: 'rvben/rumdl',
          },
          {
            currentValue: '0.10.0',
            datasource: 'github-releases',
            depName: 'shellcheck',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'koalaman/shellcheck',
          },
          {
            currentValue: '1.12.3',
            datasource: 'github-releases',
            depName: 'skeema',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'skeema/skeema',
          },
          {
            currentValue: '3.10.2',
            datasource: 'github-releases',
            depName: 'sops',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'getsops/sops',
          },
          {
            currentValue: '3.50.1',
            datasource: 'github-tags',
            depName: 'sqlite',
            extractVersion: '^version-(?<version>\\S+)',
            packageName: 'sqlite/sqlite',
          },
          {
            currentValue: '1.25.0',
            datasource: 'github-releases',
            depName: 'stripe',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'stripe/stripe-cli',
          },
          {
            currentValue: '0.58.0',
            datasource: 'github-releases',
            depName: 'swiftformat',
            packageName: 'nicklockwood/SwiftFormat',
          },
          {
            currentValue: '0.55.1',
            datasource: 'github-releases',
            depName: 'swiftlint',
            packageName: 'realm/SwiftLint',
          },
          {
            currentValue: '0.10.0',
            datasource: 'github-releases',
            depName: 'taplo',
            packageName: 'tamasfe/taplo',
          },
          {
            currentValue: '2.31.0',
            datasource: 'github-releases',
            depName: 'tart',
            packageName: 'cirruslabs/tart',
          },
          {
            currentValue: '0.72.6',
            datasource: 'github-releases',
            depName: 'terragrunt',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'gruntwork-io/terragrunt',
          },
          {
            currentValue: '0.34.0',
            datasource: 'github-releases',
            depName: 'tilt',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'tilt-dev/tilt',
          },
          {
            currentValue: '2.8.0',
            datasource: 'github-releases',
            depName: 'tusd',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'tus/tusd',
          },
          {
            currentValue: '2.1.1',
            datasource: 'github-releases',
            depName: 'usage',
            extractVersion: '^v(?<version>\\S+)',
            packageName: 'jdx/usage',
          },
        ],
      });
    });

    it('extracts tools - asdf plugins', async () => {
      const content = codeBlock`
      [tools]
      terraform = '1.8.0'
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'terraform',
            currentValue: '1.8.0',
          },
        ],
      });
    });

    it('extracts tools with multiple versions', async () => {
      const content = codeBlock`
      [tools]
      erlang = ['23.3', '24.0']
      node = ['16', 'prefix:20', 'ref:master', 'path:~/.nodes/14']
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'erlang',
            currentValue: '23.3',
            datasource: 'github-tags',
          },
          {
            depName: 'node',
            currentValue: '16',
            datasource: 'node-version',
          },
        ],
      });
    });

    it('extracts tools with plugin options', async () => {
      const content = codeBlock`
      [tools]
      python = {version='3.11', virtualenv='.venv'}
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'python',
            currentValue: '3.11',
          },
        ],
      });
    });

    it('extracts tools in the default registry with backends', async () => {
      const content = codeBlock`
      [tools]
      "core:node" = "16"
      "asdf:rust" = "1.82.0"
      "vfox:scala" = "3.5.2"
      "aqua:act" = "0.2.70"
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'core:node',
            currentValue: '16',
            packageName: 'node',
            datasource: 'node-version',
          },
          {
            depName: 'asdf:rust',
            currentValue: '1.82.0',
            packageName: 'rust',
            datasource: 'rust-version',
          },
          {
            depName: 'vfox:scala',
            currentValue: '3.5.2',
            packageName: 'lampepfl/dotty',
            datasource: 'github-tags',
          },
          {
            depName: 'aqua:act',
            currentValue: '0.2.70',
            packageName: 'nektos/act',
            datasource: 'github-releases',
          },
        ],
      });
    });

    it('extracts aqua backend tool', async () => {
      const content = codeBlock`
      [tools]
      "aqua:BurntSushi/ripgrep" = "14.1.0"
      "aqua:cli/cli" = "v2.64.0"
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'aqua:BurntSushi/ripgrep',
            currentValue: '14.1.0',
            packageName: 'BurntSushi/ripgrep',
            datasource: 'github-tags',
            extractVersion: '^v?(?<version>.+)',
          },
          {
            depName: 'aqua:cli/cli',
            currentValue: '2.64.0',
            packageName: 'cli/cli',
            datasource: 'github-tags',
            extractVersion: '^v?(?<version>.+)',
          },
        ],
      });
    });

    it('extracts cargo backend tools', async () => {
      const content = codeBlock`
      [tools]
      "cargo:eza" = "0.18.21"
      "cargo:https://github.com/username/demo1" = "tag:v0.1.0"
      "cargo:https://github.com/username/demo2" = "branch:main"
      "cargo:https://github.com/username/demo3" = "rev:abcdef"
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'cargo:eza',
            currentValue: '0.18.21',
            packageName: 'eza',
            datasource: 'crate',
            versioning: 'semver',
          },
          {
            depName: 'cargo:https://github.com/username/demo1',
            currentValue: 'v0.1.0',
            packageName: 'https://github.com/username/demo1',
            datasource: 'git-tags',
          },
          {
            depName: 'cargo:https://github.com/username/demo2',
            currentValue: 'main',
            packageName: 'https://github.com/username/demo2',
            datasource: 'git-refs',
          },
          {
            depName: 'cargo:https://github.com/username/demo3',
            currentValue: 'abcdef',
            packageName: 'https://github.com/username/demo3',
            datasource: 'git-refs',
          },
        ],
      });
    });

    it('extracts conda backend tool', async () => {
      const content = codeBlock`
      [tools]
      "conda:ripgrep" = "13.0.0"
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'conda:ripgrep',
            currentValue: '13.0.0',
            packageName: 'ripgrep',
            datasource: 'conda',
          },
        ],
      });
    });

    it('extracts dotnet backend tool', async () => {
      const content = codeBlock`
      [tools]
      "dotnet:GitVersion.Tool" = "5.12.0"
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'dotnet:GitVersion.Tool',
            currentValue: '5.12.0',
            packageName: 'GitVersion.Tool',
            datasource: 'nuget',
          },
        ],
      });
    });

    it('extracts gem backend tool', async () => {
      const content = codeBlock`
      [tools]
      "gem:rubocop" = "1.69.2"
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'gem:rubocop',
            currentValue: '1.69.2',
            packageName: 'rubocop',
            datasource: 'rubygems',
          },
        ],
      });
    });

    it('extracts go backend tool', async () => {
      const content = codeBlock`
      [tools]
      "go:github.com/DarthSim/hivemind" = "1.0.6"
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'go:github.com/DarthSim/hivemind',
            currentValue: '1.0.6',
            packageName: 'github.com/DarthSim/hivemind',
            datasource: 'go',
            isGoPackagePath: true,
          },
        ],
      });
    });

    it('extracts npm backend tool', async () => {
      const content = codeBlock`
      [tools]
      "npm:prettier" = "3.3.2"
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'npm:prettier',
            currentValue: '3.3.2',
            packageName: 'prettier',
            datasource: 'npm',
          },
        ],
      });
    });

    it('extracts pipx backend tools', async () => {
      const content = codeBlock`
      [tools]
      "pipx:yamllint" = "1.35.0"
      "pipx:psf/black" = "24.4.1"
      "pipx:git+https://github.com/psf/black.git" = "24.4.1"
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'pipx:yamllint',
            currentValue: '1.35.0',
            packageName: 'yamllint',
            datasource: 'pypi',
          },
          {
            depName: 'pipx:psf/black',
            currentValue: '24.4.1',
            packageName: 'psf/black',
            datasource: 'github-tags',
          },
          {
            depName: 'pipx:git+https://github.com/psf/black.git',
            currentValue: '24.4.1',
            packageName: 'psf/black',
            datasource: 'github-tags',
          },
        ],
      });
    });

    it('extracts pypi backend tools', async () => {
      const content = codeBlock`
      [tools]
      "pypi:yamllint" = "1.35.0"
      "pypi:psf/black" = "24.4.1"
      "pypi:git+https://github.com/psf/black.git" = "24.4.1"
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'pypi:yamllint',
            currentValue: '1.35.0',
            packageName: 'yamllint',
            datasource: 'pypi',
          },
          {
            depName: 'pypi:psf/black',
            currentValue: '24.4.1',
            packageName: 'psf/black',
            datasource: 'github-tags',
          },
          {
            depName: 'pypi:git+https://github.com/psf/black.git',
            currentValue: '24.4.1',
            packageName: 'psf/black',
            datasource: 'github-tags',
          },
        ],
      });
    });

    it('extracts spm backend tools', async () => {
      const content = codeBlock`
      [tools]
      "spm:tuist/tuist" = "4.15.0"
      "spm:https://github.com/tuist/tuist.git" = "4.13.0"
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'spm:tuist/tuist',
            currentValue: '4.15.0',
            packageName: 'tuist/tuist',
            datasource: 'github-releases',
          },
          {
            depName: 'spm:https://github.com/tuist/tuist.git',
            currentValue: '4.13.0',
            packageName: 'tuist/tuist',
            datasource: 'github-releases',
          },
        ],
      });
    });

    it('extracts ubi backend tools', async () => {
      const content = codeBlock`
      [tools]
      "ubi:nekto/act" = "v0.2.70"
      "ubi:cli/cli" = { exe = "gh", version = "1.14.0" }
      "ubi:cli/cli[exe=gh]" = "1.14.0"
      "ubi:cargo-bins/cargo-binstall" = { tag_regex = "^\\\\d+\\\\.\\\\d+\\\\.", version = "1.0.0" }
      "ubi:cargo-bins/cargo-binstall[tag_regex=^\\\\d+\\\\.]" = "1.0.0"
      'ubi:cargo-bins/cargo-binstall[tag_regex=^\\d+\\.\\d+\\.]' = { tag_regex = '^\\d+\\.', version = "1.0.0" }
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'ubi:nekto/act',
            currentValue: 'v0.2.70',
            packageName: 'nekto/act',
            datasource: 'github-releases',
          },
          {
            depName: 'ubi:cli/cli',
            currentValue: '1.14.0',
            packageName: 'cli/cli',
            datasource: 'github-releases',
            extractVersion: '^v?(?<version>.+)',
          },
          {
            depName: 'ubi:cli/cli',
            currentValue: '1.14.0',
            packageName: 'cli/cli',
            datasource: 'github-releases',
            extractVersion: '^v?(?<version>.+)',
          },
          {
            depName: 'ubi:cargo-bins/cargo-binstall',
            currentValue: '1.0.0',
            packageName: 'cargo-bins/cargo-binstall',
            datasource: 'github-releases',
            extractVersion: '^v?(?<version>\\d+\\.\\d+\\.)',
          },
          {
            depName: 'ubi:cargo-bins/cargo-binstall',
            currentValue: '1.0.0',
            packageName: 'cargo-bins/cargo-binstall',
            datasource: 'github-releases',
            extractVersion: '^v?(?<version>\\d+\\.)',
          },
          {
            depName: 'ubi:cargo-bins/cargo-binstall',
            currentValue: '1.0.0',
            packageName: 'cargo-bins/cargo-binstall',
            datasource: 'github-releases',
            extractVersion: '^v?(?<version>\\d+\\.)',
          },
        ],
      });
    });

    it('extracts github backend tools', async () => {
      const content = codeBlock`
      [tools]
      "github:BurntSushi/ripgrep" = "14.1.1"
      "github:cli/cli" = "v2.64.0"
      "github:some/repo" = { version_prefix = "release-", version = "1.0.0" }
      "github:other/repo[version_prefix=v]" = "2.0.0"
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'github:BurntSushi/ripgrep',
            currentValue: '14.1.1',
            packageName: 'BurntSushi/ripgrep',
            datasource: 'github-releases',
          },
          {
            depName: 'github:cli/cli',
            currentValue: 'v2.64.0',
            packageName: 'cli/cli',
            datasource: 'github-releases',
          },
          {
            depName: 'github:some/repo',
            currentValue: '1.0.0',
            packageName: 'some/repo',
            datasource: 'github-releases',
            extractVersion: '^\\x72elease\\x2d(?<version>.+)',
          },
          {
            depName: 'github:other/repo',
            currentValue: '2.0.0',
            packageName: 'other/repo',
            datasource: 'github-releases',
            extractVersion: '^\\x76(?<version>.+)',
          },
        ],
      });
    });

    it('extracts gitlab backend tools', async () => {
      const content = codeBlock`
      [tools]
      "gitlab:gitlab-org/cli" = "v1.54.0"
      "gitlab:some/repo" = { version_prefix = "release-", version = "1.0.0" }
      "gitlab:other/repo[version_prefix=v]" = "2.0.0"
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'gitlab:gitlab-org/cli',
            currentValue: 'v1.54.0',
            packageName: 'gitlab-org/cli',
            datasource: 'gitlab-releases',
          },
          {
            depName: 'gitlab:some/repo',
            currentValue: '1.0.0',
            packageName: 'some/repo',
            datasource: 'gitlab-releases',
            extractVersion: '^\\x72elease\\x2d(?<version>.+)',
          },
          {
            depName: 'gitlab:other/repo',
            currentValue: '2.0.0',
            packageName: 'other/repo',
            datasource: 'gitlab-releases',
            extractVersion: '^\\x76(?<version>.+)',
          },
        ],
      });
    });

    it('provides skipReason for lines with unsupported tooling', async () => {
      const content = codeBlock`
      [tools]
      fake-tool = '1.0.0'
      'fake:tool' = '1.0.0'
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'fake-tool',
            skipReason: 'unsupported-datasource',
          },
          {
            depName: 'fake:tool',
            skipReason: 'unsupported-datasource',
          },
        ],
      });
    });

    it('provides skipReason for missing version - empty string', async () => {
      const content = codeBlock`
      [tools]
      python = ''
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'python',
            skipReason: 'unspecified-version',
          },
        ],
      });
    });

    it('provides skipReason for missing version - missing version in object', async () => {
      const content = codeBlock`
      [tools]
      python = {virtualenv='.venv'}
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'python',
            skipReason: 'unspecified-version',
          },
        ],
      });
    });

    it('provides skipReason for missing version - empty array', async () => {
      const content = codeBlock`
      [tools]
      java = '21.0.2'
      erlang = []
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'java',
            currentValue: '21.0.2',
          },
          {
            depName: 'erlang',
            skipReason: 'unspecified-version',
          },
        ],
      });
    });

    it('extracts the primary version from an array of inline tables', async () => {
      const content = codeBlock`
      [tools]
      rust = [
        { version = "1.98.1", targets = "aarch64-unknown-linux-gnu", components = "clippy,rustfmt" },
        { version = "nightly-2026-07-12", profile = "minimal", components = "rustfmt" },
      ]
      "github:cli/cli" = [
        { version = "v2.64.0", version_prefix = "v" },
        "v2.63.0",
      ]
      "ubi:tamasfe/taplo" = [
        "0.10.0",
        { version = "0.9.0", tag_regex = "^\\\\d+\\\\.\\\\d+\\\\.\\\\d+$" },
      ]
      python = [{ virtualenv = ".venv" }]
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'rust',
            currentValue: '1.98.1',
            datasource: 'rust-version',
          },
          {
            depName: 'github:cli/cli',
            packageName: 'cli/cli',
            currentValue: 'v2.64.0',
            datasource: 'github-releases',
            extractVersion: '^\\x76(?<version>.+)',
          },
          {
            depName: 'ubi:tamasfe/taplo',
            packageName: 'tamasfe/taplo',
            currentValue: '0.10.0',
            datasource: 'github-releases',
          },
          {
            depName: 'python',
            skipReason: 'unspecified-version',
          },
        ],
      });
    });

    it('complete mise.toml example', async () => {
      const result = await extractPackageFile(mise1toml, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'java',
            currentValue: '21.0.2',
            datasource: 'java-version',
          },
          {
            depName: 'erlang',
            currentValue: '23.3',
            datasource: 'github-tags',
          },
          {
            depName: 'node',
            currentValue: '16',
            datasource: 'node-version',
          },
        ],
      });
    });

    it('complete example with skip', async () => {
      const content = codeBlock`
      [tools]
      java = '21.0.2'
      erlang = ['23.3', '24.0']
      terraform = {version='1.8.0'}
      fake-tool = '1.6.2'
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'java',
            currentValue: '21.0.2',
            datasource: 'java-version',
          },
          {
            depName: 'erlang',
            currentValue: '23.3',
            datasource: 'github-tags',
          },
          {
            depName: 'terraform',
            currentValue: '1.8.0',
          },
          {
            depName: 'fake-tool',
            skipReason: 'unsupported-datasource',
          },
        ],
      });
    });

    it('core java plugin function', async () => {
      const content = codeBlock`
      [tools]
      java = "21.0.2"
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'java',
            currentValue: '21.0.2',
            datasource: 'java-version',
          },
        ],
      });

      const content2 = codeBlock`
      [tools]
      java = "openjdk-21.0.2"
    `;
      const result2 = await extractPackageFile(content2, miseFilename);
      expect(result2).toMatchObject({
        deps: [
          {
            depName: 'java',
            currentValue: '21.0.2',
            datasource: 'java-version',
          },
        ],
      });

      const content3 = codeBlock`
      [tools]
      java = "temurin-21.0.2"
    `;
      const result3 = await extractPackageFile(content3, miseFilename);
      expect(result3).toMatchObject({
        deps: [
          {
            depName: 'java',
            currentValue: '21.0.2',
            datasource: 'java-version',
          },
        ],
      });

      const content4 = codeBlock`
      [tools]
      java = "zulu-21.0.2"
    `;
      const result4 = await extractPackageFile(content4, miseFilename);
      expect(result4).toMatchObject({
        deps: [
          {
            depName: 'java',
            currentValue: '21.0.2',
            datasource: 'java-version',
          },
        ],
      });

      const content5 = codeBlock`
      [tools]
      java = "corretto-21.0.2"
    `;
      const result5 = await extractPackageFile(content5, miseFilename);
      expect(result5).toMatchObject({
        deps: [
          {
            depName: 'java',
            currentValue: '21.0.2',
            datasource: 'java-version',
          },
        ],
      });

      const content6 = codeBlock`
      [tools]
      java = "oracle-graalvm-21.0.2"
    `;
      const result6 = await extractPackageFile(content6, miseFilename);
      expect(result6).toMatchObject({
        deps: [
          {
            depName: 'java',
            currentValue: '21.0.2',
            datasource: 'java-version',
            packageName: 'oracle-graalvm-jdk',
          },
        ],
      });

      const content7 = codeBlock`
      [tools]
      java = "adoptopenjdk-21.0.2"
    `;
      const result7 = await extractPackageFile(content7, miseFilename);
      expect(result7).toMatchObject({
        deps: [
          {
            depName: 'java',
            currentValue: '21.0.2',
            datasource: 'java-version',
          },
        ],
      });

      // Test that fallback to asdf Plugin works
      const content8 = codeBlock`
      [tools]
      java = "adoptopenjdk-jre-16.0.0+36"
    `;
      const result8 = await extractPackageFile(content8, miseFilename);
      expect(result8).toMatchObject({
        deps: [
          {
            depName: 'java',
            currentValue: '16.0.0+36',
            datasource: 'java-version',
          },
        ],
      });
    });

    it.each`
      version            | currentValue
      ${'21'}            | ${'21'}
      ${'21.0'}          | ${'21.0'}
      ${'temurin-21'}    | ${'21'}
      ${'corretto-21.0'} | ${'21.0'}
    `(
      'uses semver-partial versioning for short java version $version',
      async ({ version, currentValue }) => {
        const content = codeBlock`
        [tools]
        java = "${version}"
      `;
        const result = await extractPackageFile(content, miseFilename);
        expect(result).toMatchObject({
          deps: [
            {
              depName: 'java',
              currentValue,
              datasource: 'java-version',
              versioning: 'semver-partial',
            },
          ],
        });
      },
    );

    it.each`
      version             | currentValue
      ${'21.0.2'}         | ${'21.0.2'}
      ${'temurin-21.0.2'} | ${'21.0.2'}
    `(
      'does not use semver-partial for full java version $version',
      async ({ version, currentValue }) => {
        const content = codeBlock`
        [tools]
        java = "${version}"
      `;
        const result = await extractPackageFile(content, miseFilename);
        expect(result).toMatchObject({
          deps: [
            {
              depName: 'java',
              currentValue,
              datasource: 'java-version',
            },
          ],
        });
        expect(result?.deps[0]).not.toHaveProperty('versioning');
      },
    );

    it('resolves tools from the mise registry data file via aqua backend', async () => {
      const content = codeBlock`
      [tools]
      zola = "0.19.2"
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'zola',
            currentValue: '0.19.2',
            datasource: 'github-tags',
            packageName: 'getzola/zola',
          },
        ],
      });
    });

    it('resolves tools from the mise registry data file via github backend', async () => {
      const content = codeBlock`
      [tools]
      allurectl = "2.14.0"
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'allurectl',
            currentValue: '2.14.0',
            datasource: 'github-releases',
            packageName: 'allure-framework/allurectl',
          },
        ],
      });
    });

    it('resolves a tool from the mise registry, prioritising the github backend over others', async () => {
      const content = codeBlock`
      [tools]
      bitwarden-secrets-manager = "1.2.3"
    `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'bitwarden-secrets-manager',
            currentValue: '1.2.3',
            datasource: 'github-releases',
            packageName: 'bitwarden/sdk',
          },
        ],
      });
    });
  });

  describe('extractPackageFile() with lock files', () => {
    const lockFileContent = codeBlock`
      [[tools.node]]
      version = "20.11.0"
      backend = "core:node"

      [[tools.python]]
      version = "3.10.17"
    `;

    it('extracts lockedVersion when lock file present', async () => {
      fs.readLocalFile.mockResolvedValueOnce(lockFileContent);
      const content = codeBlock`
        [tools]
        node = "20"
        python = "3.10"
      `;
      const result = await extractPackageFile(content, 'mise.toml');
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'node',
            currentValue: '20',
            lockedVersion: '20.11.0',
          },
          {
            depName: 'python',
            currentValue: '3.10',
            lockedVersion: '3.10.17',
          },
        ],
        lockFiles: ['mise.lock'],
      });
    });

    it('extracts tool versions as constraints, preferring the locked version', async () => {
      fs.readLocalFile.mockResolvedValueOnce(lockFileContent);
      const content = codeBlock`
        [tools]
        node = "20"
        python = "3.10"
        "npm:pnpm" = "10.16.1"
        "aqua:astral-sh/uv[bin=uv]" = "latest"
        rust = "stable"
        terraform = "1.9.0"

        [tasks.build]
        tools = { java = "21" }
      `;

      const result = await extractPackageFile(content, 'mise.toml');

      expect(result?.sharedConstraintsScope).toEqual({
        directory: '',
        precedence: expect.any(Number),
        constraints: {
          node: { depName: 'node', value: '20.11.0' },
          python: { depName: 'python', value: '3.10.17' },
          pnpm: { depName: 'npm:pnpm', value: '10.16.1' },
          uv: { depName: 'aqua:astral-sh/uv', value: null },
          rust: { depName: 'rust', value: null },
        },
      });
      expect(result).not.toHaveProperty('extractedConstraints');
    });

    it('shares the locked version of a tool alias, a selector and a tool without a version', async () => {
      fs.readLocalFile.mockResolvedValueOnce(lockFileContent);
      const content = codeBlock`
        [tools]
        nodejs = "lts"
        python = { virtualenv = ".venv" }
      `;

      const result = await extractPackageFile(content, 'mise.toml');

      expect(result?.sharedConstraintsScope?.constraints).toEqual({
        node: { depName: 'node', value: '20.11.0' },
        python: { depName: 'python', value: '3.10.17' },
      });
    });

    it('shares the configured version if the locked version does not start with it', async () => {
      fs.readLocalFile.mockResolvedValueOnce(lockFileContent);
      const content = codeBlock`
        [tools]
        node = "22.1.0"
        python = "3"
      `;

      const result = await extractPackageFile(content, 'mise.toml');

      expect(result?.sharedConstraintsScope?.constraints).toEqual({
        node: { depName: 'node', value: '22.1.0' },
        python: { depName: 'python', value: '3.10.17' },
      });
    });

    it('does not share the constraints of an environment config file', async () => {
      const content = codeBlock`
        [tools]
        node = "20"
      `;

      const result = await extractPackageFile(content, 'mise.production.toml');

      expect(result).not.toHaveProperty('sharedConstraintsScope');
      expect(result).not.toHaveProperty('extractedConstraints');
    });

    it('shares no value for tool versions which are no constraint', async () => {
      const content = codeBlock`
        [tools]
        node = "lts"
        python = "3.10"
        elixir = "1.17.3-otp-27"
        "npm:pnpm" = "ref:main"
        terraform = "1.9.0"
      `;

      const result = await extractPackageFile(content, 'apps/web/mise.toml');

      expect(result?.sharedConstraintsScope).toEqual({
        directory: 'apps/web',
        precedence: expect.any(Number),
        constraints: {
          node: { depName: 'node', value: null },
          python: { depName: 'python', value: null },
          elixir: { depName: 'elixir', value: null },
          pnpm: { depName: 'npm:pnpm', value: null },
        },
      });
    });

    it('does not share constraints of tools which are no Containerbase tools', async () => {
      const content = codeBlock`
        [tools]
        terraform = "1.9.0"
      `;

      const result = await extractPackageFile(content, 'mise.toml');

      expect(result).not.toHaveProperty('sharedConstraintsScope');
    });

    it('sets lockFiles array when lock file present', async () => {
      fs.readLocalFile.mockResolvedValueOnce(lockFileContent);
      const content = codeBlock`
        [tools]
        node = "20"
      `;
      const result = await extractPackageFile(content, 'mise.toml');
      expect(result?.lockFiles).toEqual(['mise.lock']);
    });

    it('reads the root lock file of a monorepo', async () => {
      fs.localPathExists.mockImplementation((path) =>
        Promise.resolve(path === 'mise.toml'),
      );
      fs.readLocalFile.mockImplementation((path) =>
        Promise.resolve(
          path === 'mise.toml'
            ? 'monorepo_root = true\n[monorepo]\nlockfile = true'
            : lockFileContent,
        ),
      );
      const content = codeBlock`
        [tools]
        node = "20"
      `;
      const result = await extractPackageFile(content, 'app/mise.toml');
      expect(result?.lockFiles).toEqual(['mise.lock']);
      expect(fs.readLocalFile).toHaveBeenCalledWith('mise.lock', 'utf8');
    });

    it('handles missing lock file gracefully', async () => {
      fs.readLocalFile.mockResolvedValueOnce(null);
      const content = codeBlock`
        [tools]
        node = "20"
      `;
      const result = await extractPackageFile(content, 'mise.toml');
      expect(result?.deps[0]).not.toHaveProperty('lockedVersion');
      expect(result?.lockFiles).toBeUndefined();
    });

    it('lists a malformed lock file without locked versions', async () => {
      fs.readLocalFile.mockResolvedValueOnce('invalid toml {{{{');
      const content = codeBlock`
        [tools]
        node = "20"
      `;
      const result = await extractPackageFile(content, 'mise.toml');
      expect(result?.deps[0]).not.toHaveProperty('lockedVersion');
      expect(result?.lockFiles).toEqual(['mise.lock']);
    });

    it('works with environment-specific lock files', async () => {
      const testLockFileContent = codeBlock`
        [[tools.node]]
        version = "18.19.0"
      `;
      fs.readLocalFile.mockResolvedValueOnce(testLockFileContent);
      const content = codeBlock`
        [tools]
        node = "18"
      `;
      const result = await extractPackageFile(content, 'mise.test.toml');
      expect(result?.lockFiles).toEqual(['mise.test.lock']);
      expect(result?.deps[0]).toMatchObject({
        depName: 'node',
        currentValue: '18',
        lockedVersion: '18.19.0',
      });
    });

    it('extracts lockedVersion for tools with backend prefix', async () => {
      fs.readLocalFile.mockResolvedValueOnce(lockFileContent);
      const content = codeBlock`
        [tools]
        "core:node" = "20"
      `;
      const result = await extractPackageFile(content, 'mise.toml');
      expect(result?.deps[0]).toMatchObject({
        depName: 'core:node',
        currentValue: '20',
        lockedVersion: '20.11.0',
      });
    });

    it('uses the normalized tool name for lockfile lookup', async () => {
      const ubiLockFileContent = codeBlock`
        [[tools."ubi:cli/cli"]]
        version = "2.63.0"
      `;
      fs.readLocalFile.mockResolvedValueOnce(ubiLockFileContent);
      const content = codeBlock`
        [tools]
        " ubi:cli/cli[exe=gh] " = "2"
      `;

      const result = await extractPackageFile(content, 'mise.toml');

      expect(result?.deps[0]).toMatchObject({
        depName: 'ubi:cli/cli',
        currentValue: '2',
        lockedVersion: '2.63.0',
        isLockfileOnly: true,
        rangeStrategy: 'update-lockfile',
      });
    });

    it('uses a tooling depName override for lockfile lookup', async () => {
      const asdfLockFileContent = codeBlock`
        [[tools.node]]
        version = "22.14.0"
        backend = "asdf:nodejs"
      `;
      fs.readLocalFile.mockResolvedValueOnce(asdfLockFileContent);
      const content = codeBlock`
        [tools]
        "asdf:nodejs" = "22"
      `;

      const result = await extractPackageFile(content, 'mise.toml');

      expect(result?.deps[0]).toMatchObject({
        depName: 'node',
        currentValue: '22',
        lockedVersion: '22.14.0',
        isLockfileOnly: true,
      });
    });

    it('skips lockedVersion when tool not in lock file', async () => {
      fs.readLocalFile.mockResolvedValueOnce(lockFileContent);
      const content = codeBlock`
        [tools]
        node = "20"
        ruby = "3.3"
      `;
      const result = await extractPackageFile(content, 'mise.toml');
      expect(result?.lockFiles).toEqual(['mise.lock']);
      expect(result?.deps[0]).toMatchObject({
        depName: 'node',
        lockedVersion: '20.11.0',
      });
      expect(result?.deps[1]).not.toHaveProperty('lockedVersion');
    });

    it('extracts first lockedVersion when multiple versions exist', async () => {
      const multiVersionLockFileContent = codeBlock`
        [[tools.python]]
        version = "3.10.17"

        [[tools.python]]
        version = "3.11.12"
      `;
      fs.readLocalFile.mockResolvedValueOnce(multiVersionLockFileContent);
      const content = codeBlock`
        [tools]
        python = ["3.10", "3.11"]
      `;
      const result = await extractPackageFile(content, 'mise.toml');
      expect(result?.deps[0]).toMatchObject({
        depName: 'python',
        currentValue: '3.10',
        lockedVersion: '3.10.17',
      });
    });

    it('treats fuzzy selectors as lockfile-only dependencies', async () => {
      const fuzzyLockFileContent = codeBlock`
        [[tools.node]]
        version = "22.14.0"

        [[tools.java]]
        version = "temurin-25.0.3+9.0.LTS"

        [[tools.protoc]]
        version = "30.2"
      `;
      fs.readLocalFile.mockResolvedValueOnce(fuzzyLockFileContent);
      const content = codeBlock`
        [tools]
        node = "lts"
        java = "temurin-25"
        protoc = "latest"
      `;

      const result = await extractPackageFile(content, 'mise.toml');

      expect(result?.deps).toMatchObject([
        {
          depName: 'node',
          currentValue: 'lts',
          lockedVersion: '22.14.0',
          ignoreUnstable: true,
          isLockfileOnly: true,
          rangeStrategy: 'update-lockfile',
        },
        {
          depName: 'java',
          currentValue: 'temurin-25',
          lockedVersion: '25.0.3+9.0.LTS',
          allowedVersions: '/^(?:\\x74emurin\\x2d)?25(?:\\.|-|\\+|$)/',
          isLockfileOnly: true,
          rangeStrategy: 'update-lockfile',
        },
        {
          depName: 'protoc',
          currentValue: 'latest',
          lockedVersion: '30.2',
          isLockfileOnly: true,
          rangeStrategy: 'update-lockfile',
        },
      ]);
    });

    it('treats a golangci-lint major selector as lockfile-only', async () => {
      const lockFileContent = codeBlock`
        [[tools.golangci-lint]]
        version = "2.12.0"
      `;
      fs.readLocalFile.mockResolvedValueOnce(lockFileContent);
      const content = codeBlock`
        [tools]
        golangci-lint = "2"
      `;

      const result = await extractPackageFile(content, 'mise.toml');

      expect(result?.deps[0]).toMatchObject({
        depName: 'golangci-lint',
        currentValue: '2',
        lockedVersion: '2.12.0',
        allowedVersions: '/^2(?:\\.|-|\\+|$)/',
        isLockfileOnly: true,
        rangeStrategy: 'update-lockfile',
      });
    });

    it('allows the node datasource v prefix for a bare locked version', async () => {
      const lockFileContent = codeBlock`
        [[tools.node]]
        version = "20.11.0"
      `;
      fs.readLocalFile.mockResolvedValueOnce(lockFileContent);
      const content = codeBlock`
        [tools]
        node = "20"
      `;

      const result = await extractPackageFile(content, 'mise.toml');

      expect(result?.deps[0]).toMatchObject({
        depName: 'node',
        currentValue: '20',
        lockedVersion: '20.11.0',
        allowedVersions: '/^(?:\\x76)?20(?:\\.|-|\\+|$)/',
        isLockfileOnly: true,
      });
    });

    it('allows a datasource prefix from the locked version', async () => {
      const lockFileContent = codeBlock`
        [[tools."github:cli/cli"]]
        version = "v2.64.0"
      `;
      fs.readLocalFile.mockResolvedValueOnce(lockFileContent);
      const content = codeBlock`
        [tools]
        "github:cli/cli" = "2"
      `;

      const result = await extractPackageFile(content, 'mise.toml');

      expect(result?.deps[0]).toMatchObject({
        depName: 'github:cli/cli',
        currentValue: '2',
        lockedVersion: 'v2.64.0',
        allowedVersions: '/^(?:\\x76)?2(?:\\.|-|\\+|$)/',
        isLockfileOnly: true,
      });
    });

    it('allows the default v prefix for GitHub release selectors', async () => {
      const lockFileContent = codeBlock`
        [[tools."github:cli/cli"]]
        version = "2.64.0"
      `;
      fs.readLocalFile.mockResolvedValueOnce(lockFileContent);
      const content = codeBlock`
        [tools]
        "github:cli/cli" = "2"
      `;

      const result = await extractPackageFile(content, 'mise.toml');

      expect(result?.deps[0]).toMatchObject({
        allowedVersions: '/^(?:\\x76)?2(?:\\.|-|\\+|$)/',
        currentValue: '2',
        lockedVersion: '2.64.0',
      });
    });

    it('supports Java LTS selectors and leaves unsupported LTS tools unchanged', async () => {
      const ltsLockFileContent = codeBlock`
        [[tools.java]]
        version = "25.0.3+9.0.LTS"

        [[tools.erlang]]
        version = "27.0.0"

        [[tools.unknown]]
        version = "1.0.0"

        [[tools."vfox:unknown"]]
        version = "1.0.0"
      `;
      fs.readLocalFile.mockResolvedValueOnce(ltsLockFileContent);
      const content = codeBlock`
        [tools]
        java = "lts"
        erlang = "lts"
        "core:unknown" = "lts"
        "vfox:unknown" = "lts"
      `;

      const result = await extractPackageFile(content, 'mise.toml');

      expect(result?.deps).toMatchObject([
        {
          depName: 'java',
          currentValue: 'lts',
          lockedVersion: '25.0.3+9.0.LTS',
          allowedVersions: '/^(?:8|11|17|21|25)(?:\\.|-|\\+|$)/',
          ignoreUnstable: true,
          isLockfileOnly: true,
        },
        {
          depName: 'erlang',
          currentValue: 'lts',
          lockedVersion: '27.0.0',
        },
        {
          depName: 'core:unknown',
          lockedVersion: '1.0.0',
        },
        {
          depName: 'vfox:unknown',
          lockedVersion: '1.0.0',
        },
      ]);
      expect(result?.deps[1]).not.toHaveProperty('isLockfileOnly');
      expect(result?.deps[2]).not.toHaveProperty('isLockfileOnly');
      expect(result?.deps[3]).not.toHaveProperty('isLockfileOnly');
    });

    it('leaves a selector unchanged when the locked version is unsupported', async () => {
      const lockFile = codeBlock`
        [[tools.java]]
        version = "not-a-version"
      `;
      fs.readLocalFile.mockResolvedValueOnce(lockFile);
      const content = codeBlock`
        [tools]
        java = "lts"
      `;

      const result = await extractPackageFile(content, 'mise.toml');

      expect(result?.deps[0]).toMatchObject({
        depName: 'java',
        lockedVersion: 'not-a-version',
        skipReason: 'unsupported-datasource',
      });
      expect(result?.deps[0]).not.toHaveProperty('isLockfileOnly');
    });

    it('does not treat mise non-version selectors as partial versions', async () => {
      const lockFile = codeBlock`
        [[tools.node]]
        version = "22.14.0"

        [[tools.python]]
        version = "3.13.0"

        [[tools.ruby]]
        version = "3.4.0"
      `;
      fs.readLocalFile.mockResolvedValueOnce(lockFile);
      const content = codeBlock`
        [tools]
        node = "ref:main2"
        python = "path:/opt/tools/1.2"
        ruby = "sub-1"
      `;

      const result = await extractPackageFile(content, 'mise.toml');

      for (const dep of coerceArray(result?.deps)) {
        expect(dep).not.toHaveProperty('isLockfileOnly');
        expect(dep).not.toHaveProperty('allowedVersions');
      }
    });

    it('does not reinterpret a value that is exact in the lockfile', async () => {
      const lockFile = codeBlock`
        [[tools.node]]
        version = "20.11"
      `;
      fs.readLocalFile.mockResolvedValueOnce(lockFile);
      const content = codeBlock`
        [tools]
        node = "20.11"
      `;

      const result = await extractPackageFile(content, 'mise.toml');

      expect(result?.deps[0]).toMatchObject({
        depName: 'node',
        currentValue: '20.11',
        lockedVersion: '20.11',
      });
      expect(result?.deps[0]).not.toHaveProperty('isLockfileOnly');
    });

    it('keeps concrete versions on the normal update path', async () => {
      const lockFile = codeBlock`
        [[tools.node]]
        version = "20.11.1"
      `;
      fs.readLocalFile.mockResolvedValueOnce(lockFile);
      const content = codeBlock`
        [tools]
        node = "20.11.0"
      `;

      const result = await extractPackageFile(content, 'mise.toml');

      expect(result?.deps[0]).toMatchObject({
        depName: 'node',
        currentValue: '20.11.0',
        lockedVersion: '20.11.1',
      });
      expect(result?.deps[0]).not.toHaveProperty('isLockfileOnly');
      expect(result?.deps[0]).not.toHaveProperty('currentRawValue');
    });

    it('skips kafka tool when version has no apache- prefix', async () => {
      const content = codeBlock`
        [tools]
        kafka = "3.5.0"
      `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result?.deps).toEqual([
        expect.objectContaining({
          depName: 'kafka',
          skipReason: 'unsupported-datasource',
        }),
      ]);
    });
  });

  // https://mise.jdx.dev/tasks/task-configuration.html#task-properties
  describe('extractPackageFile() with tasks', () => {
    const RUST_197 = { depName: 'rust', currentValue: '1.97.0' };
    const ZOXIDE = { depName: 'cargo:zoxide', currentValue: '0.9.6' };

    it.each([
      {
        description: 'inline tools table on a task',
        content: codeBlock`
          [tasks.build]
          run = "cargo build"
          tools = {rust = "1.97.0"}
        `,
        expectedDeps: [{ ...RUST_197, depType: 'task-build-tools' }],
      },
      {
        description: 'dotted key tools under [tasks.build]',
        content: codeBlock`
          [tasks.build]
          tools.rust = "1.97.0"
        `,
        expectedDeps: [{ ...RUST_197, depType: 'task-build-tools' }],
      },
      {
        description: 'subtable [tasks.<name>.tools]',
        content: codeBlock`
          [tasks.build.tools]
          rust = "1.97.0"
          "cargo:zoxide" = "0.9.6"
        `,
        expectedDeps: [
          { ...RUST_197, depType: 'task-build-tools' },
          { ...ZOXIDE, depType: 'task-build-tools' },
        ],
      },
      {
        description: 'top level and task tools',
        content: codeBlock`
          [tools]
          rust = "1.97.0"

          [tasks.lint.tools]
          rust = "1.80.0"
        `,
        expectedDeps: [
          { ...RUST_197, depType: 'tools' },
          { ...RUST_197, depType: 'task-lint-tools', currentValue: '1.80.0' },
        ],
      },
      {
        description: 'inline table task with top level tools',
        content: codeBlock`
          [tools]
          rust = "1.97.0"

          [tasks]
          build = { run = "cargo build" }
        `,
        expectedDeps: [{ ...RUST_197, depType: 'tools' }],
      },
      {
        description: 'string shorthand task with top level tools',
        content: codeBlock`
          [tools]
          rust = "1.97.0"

          [tasks]
          build = "echo 'rust is a must'"
        `,
        expectedDeps: [{ ...RUST_197, depType: 'tools' }],
      },
      {
        description: 'array shorthand task with top level tools',
        content: codeBlock`
          [tools]
          rust = "1.97.0"

          [tasks]
          test = ["echo '🦀🦀🦀'"]
        `,
        expectedDeps: [{ ...RUST_197, depType: 'tools' }],
      },
    ])(
      'extracts task tools - $description',
      async ({ content, expectedDeps }) => {
        const result = await extractPackageFile(content, miseFilename);
        expect(result).toMatchObject({ deps: expectedDeps });
      },
    );
  });

  describe('include', () => {
    const sha = 'a'.repeat(64);

    it.each([
      {
        description: 'github git',
        include: 'git::https://github.com/org/cfg.git//mise.toml?ref=v1.2.0',
        expected: {
          depName: 'github.com/org/cfg',
          packageName: 'org/cfg',
          datasource: 'github-tags',
          currentValue: 'v1.2.0',
          replaceString:
            'git::https://github.com/org/cfg.git//mise.toml?ref=v1.2.0',
          autoReplaceStringTemplate:
            'git::https://github.com/org/cfg.git//mise.toml?ref={{newValue}}',
        },
      },
      {
        description: 'github git over ssh with sha ref',
        include:
          'git::ssh://git@github.com/org/cfg.git//base/tools.toml?ref=0123456789abcdef0123456789abcdef01234567',
        expected: {
          depName: 'github.com/org/cfg',
          packageName: 'org/cfg',
          datasource: 'github-tags',
          currentDigest: '0123456789abcdef0123456789abcdef01234567',
          skipReason: 'unversioned-reference',
        },
      },
      {
        description: 'gitlab https',
        include: 'git::https://gitlab.com/group/sub/cfg.git//mise.toml?ref=1.0',
        expected: {
          depName: 'gitlab.com/group/sub/cfg',
          packageName: 'group/sub/cfg',
          datasource: 'gitlab-tags',
          currentValue: '1.0',
          replaceString:
            'git::https://gitlab.com/group/sub/cfg.git//mise.toml?ref=1.0',
          autoReplaceStringTemplate:
            'git::https://gitlab.com/group/sub/cfg.git//mise.toml?ref={{newValue}}',
        },
      },
      {
        description: 'gitlab ssh',
        include: 'git::ssh://git@gitlab.com/group/cfg.git//mise.toml?ref=main',
        expected: {
          depName: 'gitlab.com/group/cfg',
          packageName: 'group/cfg',
          datasource: 'gitlab-tags',
          currentValue: 'main',
          replaceString:
            'git::ssh://git@gitlab.com/group/cfg.git//mise.toml?ref=main',
          autoReplaceStringTemplate:
            'git::ssh://git@gitlab.com/group/cfg.git//mise.toml?ref={{newValue}}',
        },
      },
      {
        description: 'bitbucket',
        include: 'git::https://bitbucket.org/org/cfg.git//mise.toml?ref=v2',
        expected: {
          depName: 'bitbucket.org/org/cfg',
          packageName: 'org/cfg',
          datasource: 'bitbucket-tags',
          currentValue: 'v2',
          replaceString:
            'git::https://bitbucket.org/org/cfg.git//mise.toml?ref=v2',
          autoReplaceStringTemplate:
            'git::https://bitbucket.org/org/cfg.git//mise.toml?ref={{newValue}}',
        },
      },
      {
        description: 'git without ref',
        include: 'git::https://github.com/org/cfg.git//mise.toml',
        expected: {
          depName: 'github.com/org/cfg',
          packageName: 'org/cfg',
          datasource: 'github-tags',
          skipReason: 'unspecified-version',
        },
      },
      {
        description: 'git without path and ref',
        include: 'git::https://git.example.com/org/cfg.git?depth=1',
        expected: {
          depName: 'git.example.com/org/cfg',
          packageName: 'https://git.example.com/org/cfg.git',
          datasource: 'git-tags',
          skipReason: 'unspecified-version',
        },
      },
      {
        description: 'oci tag',
        include: 'oci::ghcr.io/org/base:1.0',
        expected: {
          depName: 'ghcr.io/org/base',
          packageName: 'ghcr.io/org/base',
          datasource: 'docker',
          currentValue: '1.0',
          replaceString: 'ghcr.io/org/base:1.0',
          autoReplaceStringTemplate:
            '{{depName}}{{#if newValue}}:{{newValue}}{{/if}}{{#if newDigest}}@{{newDigest}}{{/if}}',
        },
      },
      {
        description: 'oci digest',
        include: `oci::ghcr.io/org/base@sha256:${sha}`,
        expected: {
          depName: 'ghcr.io/org/base',
          packageName: 'ghcr.io/org/base',
          datasource: 'docker',
          currentDigest: `sha256:${sha}`,
          replaceString: `ghcr.io/org/base@sha256:${sha}`,
          autoReplaceStringTemplate:
            '{{depName}}{{#if newValue}}:{{newValue}}{{/if}}{{#if newDigest}}@{{newDigest}}{{/if}}',
        },
      },
      {
        description: 'oci tag and digest',
        include: `oci::ghcr.io/org/base:1.0@sha256:${sha}`,
        expected: {
          depName: 'ghcr.io/org/base',
          packageName: 'ghcr.io/org/base',
          datasource: 'docker',
          currentValue: '1.0',
          currentDigest: `sha256:${sha}`,
          replaceString: `ghcr.io/org/base:1.0@sha256:${sha}`,
          autoReplaceStringTemplate:
            '{{depName}}{{#if newValue}}:{{newValue}}{{/if}}{{#if newDigest}}@{{newDigest}}{{/if}}',
        },
      },
      {
        description: 'invalid entry',
        include: 'https://example.com/mise.toml',
        expected: {
          depName: 'https://example.com/mise.toml',
          skipReason: 'unsupported-url',
        },
      },
      {
        description: 'git over http',
        include: 'git::http://git.acme.com:8080/org/cfg.git//mise.toml?ref=v1',
        expected: {
          depName: 'git.acme.com/org/cfg',
          packageName: 'http://git.acme.com:8080/org/cfg.git',
          datasource: 'git-tags',
          currentValue: 'v1',
          replaceString:
            'git::http://git.acme.com:8080/org/cfg.git//mise.toml?ref=v1',
          autoReplaceStringTemplate:
            'git::http://git.acme.com:8080/org/cfg.git//mise.toml?ref={{newValue}}',
        },
      },
      {
        description: 'azure devops https',
        include:
          'git::https://dev.azure.com/org/proj/_git/cfg//mise.toml?ref=v1',
        expected: {
          depName: 'dev.azure.com/org/proj/_git/cfg',
          packageName: 'https://dev.azure.com/org/proj/_git/cfg',
          datasource: 'git-tags',
          currentValue: 'v1',
          replaceString:
            'git::https://dev.azure.com/org/proj/_git/cfg//mise.toml?ref=v1',
          autoReplaceStringTemplate:
            'git::https://dev.azure.com/org/proj/_git/cfg//mise.toml?ref={{newValue}}',
        },
      },
      {
        description: 'azure devops ssh',
        include: 'git::git@ssh.dev.azure.com:v3/org/proj/cfg//mise.toml?ref=v1',
        expected: {
          depName: 'ssh.dev.azure.com/org/proj/cfg',
          packageName: 'git@ssh.dev.azure.com:v3/org/proj/cfg',
          datasource: 'git-tags',
          currentValue: 'v1',
          replaceString:
            'git::git@ssh.dev.azure.com:v3/org/proj/cfg//mise.toml?ref=v1',
          autoReplaceStringTemplate:
            'git::git@ssh.dev.azure.com:v3/org/proj/cfg//mise.toml?ref={{newValue}}',
        },
      },
      {
        description: 'azure devops ssh without ref',
        include: 'git::git@ssh.dev.azure.com:v3/org/proj/cfg//mise.toml',
        expected: {
          depName: 'ssh.dev.azure.com/org/proj/cfg',
          packageName: 'git@ssh.dev.azure.com:v3/org/proj/cfg',
          datasource: 'git-tags',
          skipReason: 'unspecified-version',
        },
      },
      {
        description: 'git without protocol',
        include: 'git::git@github.com:org/cfg.git//mise.toml?ref=v1',
        expected: {
          depName: 'git::git@github.com:org/cfg.git//mise.toml?ref=v1',
          skipReason: 'unsupported-url',
        },
      },
      {
        description: 'git without repository',
        include: 'git::https://github.com//mise.toml?ref=v1',
        expected: {
          depName: 'git::https://github.com//mise.toml?ref=v1',
          skipReason: 'unsupported-url',
        },
      },
    ])('extracts $description', async ({ include, expected }) => {
      const content = `include = ["${include}"]`;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toEqual({
        deps: [{ depType: 'include', ...expected }],
      });
    });

    describe('sha refs with comment hints', () => {
      const sha = '0123456789abcdef0123456789abcdef01234567';
      const gh = `git::https://github.com/org/cfg.git//mise.toml?ref=${sha}`;
      const gl = `git::https://gitlab.com/org/cfg.git//mise.toml?ref=${sha}`;
      const bb = `git::https://bitbucket.org/org/cfg.git//mise.toml?ref=${sha}`;
      const digestTpl =
        '{{#if newDigest}}{{newDigest}}{{else}}{{newValue}}{{/if}}';

      async function extractOne(entry: string, comment = '', tail = ',') {
        const content = `include = [\n  "${entry}"${tail}${comment}\n]\n`;
        const res = await extractPackageFile(content, miseFilename);
        return res!.deps[0];
      }

      it('extracts a version comment', async () => {
        const dep = await extractOne(gh, ' # v0.5.0');
        expect(dep).toMatchObject({
          datasource: 'github-tags',
          packageName: 'org/cfg',
          currentDigest: sha,
          currentValue: 'v0.5.0',
          replaceString: `${gh}", # v0.5.0`,
          autoReplaceStringTemplate: `git::https://github.com/org/cfg.git//mise.toml?ref=${digestTpl}", # {{newValue}}`,
        });
        expect(dep.skipReason).toBeUndefined();
      });

      it.each([
        ' # tag=v0.5.0',
        ' # renovate: tag=v0.5.0',
        ' # pin @v0.5.0',
        ' # v0.5.0 trailing words',
      ])('ignores unsupported comment %s', async (comment) => {
        const dep = await extractOne(gh, comment);
        expect(dep).toMatchObject({
          currentDigest: sha,
          skipReason: 'unversioned-reference',
        });
        expect(dep.currentValue).toBeUndefined();
      });

      it('extracts a version comment of the last entry without comma', async () => {
        const dep = await extractOne(gh, ' # v0.5.0', '');
        expect(dep).toMatchObject({
          currentValue: 'v0.5.0',
          replaceString: `${gh}" # v0.5.0`,
          autoReplaceStringTemplate: `git::https://github.com/org/cfg.git//mise.toml?ref=${digestTpl}" # {{newValue}}`,
        });
      });

      it('tracks a branch on github', async () => {
        const dep = await extractOne(gh, ' # main');
        expect(dep).toMatchObject({
          datasource: 'github-digest',
          packageName: 'org/cfg',
          versioning: 'exact',
          currentDigest: sha,
          currentValue: 'main',
        });
      });

      it('tracks a branch on other hosts', async () => {
        const dep = await extractOne(gl, ' # main');
        expect(dep).toMatchObject({
          datasource: 'git-refs',
          packageName: 'https://gitlab.com/org/cfg.git',
          versioning: 'exact',
          currentDigest: sha,
          currentValue: 'main',
        });
      });

      it('tracks a branch on bitbucket using git-refs', async () => {
        const dep = await extractOne(bb, ' # main');
        expect(dep).toMatchObject({
          datasource: 'git-refs',
          packageName: 'https://bitbucket.org/org/cfg.git',
        });
      });

      it('uses the tag datasource of the host for version comments', async () => {
        const dep = await extractOne(gl, ' # v1.0.0');
        expect(dep).toMatchObject({
          datasource: 'gitlab-tags',
          packageName: 'org/cfg',
          currentValue: 'v1.0.0',
        });
      });

      it('supports short shas', async () => {
        const dep = await extractOne(
          'git::https://github.com/org/cfg.git//mise.toml?ref=0123456',
          ' # v1.0.0',
        );
        expect(dep).toMatchObject({
          currentDigestShort: '0123456',
          currentValue: 'v1.0.0',
        });
        expect(dep.currentDigest).toBeUndefined();
      });

      it.each([
        { description: 'no comment', comment: '' },
        { description: 'an empty comment', comment: ' #' },
        { description: 'a multi word comment', comment: ' # see the docs' },
      ])('skips a sha ref with $description', async ({ comment }) => {
        const dep = await extractOne(gh, comment);
        expect(dep).toMatchObject({
          currentDigest: sha,
          skipReason: 'unversioned-reference',
        });
        expect(dep.currentValue).toBeUndefined();
      });

      it('ignores the comment of a non-sha ref', async () => {
        const dep = await extractOne(
          'git::https://github.com/org/cfg.git//mise.toml?ref=v1.0.0',
          ' # v2.0.0',
        );
        expect(dep).toMatchObject({
          currentValue: 'v1.0.0',
          replaceString:
            'git::https://github.com/org/cfg.git//mise.toml?ref=v1.0.0',
        });
      });

      it('ignores comments of single line arrays', async () => {
        const content = `include = ["${gh}"] # v0.5.0`;
        const res = await extractPackageFile(content, miseFilename);
        expect(res!.deps[0]).toMatchObject({
          skipReason: 'unversioned-reference',
        });
      });

      it('finds the commented occurrence of a repeated entry', async () => {
        const content = `# ${gh}\ninclude = [\n  "${gh}", # v0.5.0\n]\n`;
        const res = await extractPackageFile(content, miseFilename);
        expect(res!.deps[0].currentValue).toBe('v0.5.0');
      });
    });

    it('extracts includes together with tools', async () => {
      const content = codeBlock`
        include = ["oci::ghcr.io/org/base:1.0"]

        [tools]
        erlang = '23.3'
      `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result?.deps.map((dep) => dep.depType)).toEqual([
        'tools',
        'include',
      ]);
    });

    it('ignores invalid include values', async () => {
      const content = codeBlock`
        include = "not-an-array"
      `;
      await expect(
        extractPackageFile(content, miseFilename),
      ).resolves.toBeNull();
    });
  });

  describe('task_config includes', () => {
    it('extracts a github git ref and ignores local paths', async () => {
      const content = codeBlock`
        [task_config]
        includes = [
          "git::https://github.com/org/tasks.git//tasks?ref=v1.0.0",
          "local-tasks",
        ]
      `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toEqual({
        deps: [
          {
            depName: 'github.com/org/tasks',
            depType: 'task-include',
            packageName: 'org/tasks',
            datasource: 'github-tags',
            currentValue: 'v1.0.0',
            replaceString:
              'git::https://github.com/org/tasks.git//tasks?ref=v1.0.0',
            autoReplaceStringTemplate:
              'git::https://github.com/org/tasks.git//tasks?ref={{newValue}}',
          },
        ],
      });
    });

    it('ignores files with only local task_config includes', async () => {
      const content = codeBlock`
        [task_config]
        includes = [".mise/tasks", "./tasks"]
      `;
      await expect(
        extractPackageFile(content, miseFilename),
      ).resolves.toBeNull();
    });

    it('extracts an oci ref', async () => {
      const content = codeBlock`
        [task_config]
        includes = ["oci::ghcr.io/org/tasks:1.0"]
      `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toEqual({
        deps: [
          {
            depName: 'ghcr.io/org/tasks',
            depType: 'task-include',
            packageName: 'ghcr.io/org/tasks',
            datasource: 'docker',
            currentValue: '1.0',
            replaceString: 'ghcr.io/org/tasks:1.0',
            autoReplaceStringTemplate:
              '{{depName}}{{#if newValue}}:{{newValue}}{{/if}}{{#if newDigest}}@{{newDigest}}{{/if}}',
          },
        ],
      });
    });

    it('skips remote forms without versioning support', async () => {
      const content = codeBlock`
        [task_config]
        includes = ["zip::https://example.com/shared-tasks-1.0.0.zip"]
      `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toEqual({
        deps: [
          {
            depName: 'zip::https://example.com/shared-tasks-1.0.0.zip',
            depType: 'task-include',
            skipReason: 'unsupported-url',
          },
        ],
      });
    });

    it('extracts a sha ref with a comment hint', async () => {
      const sha = '0123456789abcdef0123456789abcdef01234567';
      const content = codeBlock`
        [task_config]
        includes = [
          "git::https://github.com/org/tasks.git//tasks?ref=${sha}", # v1.0.0
        ]
      `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result?.deps[0]).toMatchObject({
        depType: 'task-include',
        datasource: 'github-tags',
        currentDigest: sha,
        currentValue: 'v1.0.0',
      });
      expect(result?.deps[0].skipReason).toBeUndefined();
    });

    it('extracts task_config includes together with tools and includes', async () => {
      const content = codeBlock`
        include = ["oci::ghcr.io/org/base:1.0"]

        [task_config]
        includes = ["git::https://github.com/org/tasks.git//tasks?ref=v1.0.0"]

        [tools]
        erlang = '23.3'
      `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result?.deps.map((dep) => dep.depType)).toEqual([
        'tools',
        'include',
        'task-include',
      ]);
    });

    it('ignores invalid task_config include values', async () => {
      const content = codeBlock`
        [task_config]
        includes = "not-an-array"
      `;
      await expect(
        extractPackageFile(content, miseFilename),
      ).resolves.toBeNull();
    });
  });

  describe('remote task files', () => {
    const sha = '0123456789abcdef0123456789abcdef01234567';

    it('extracts a github tag ref', async () => {
      const content = codeBlock`
        [tasks.build]
        file = "git::https://github.com/org/tasks.git//scripts/build.sh?ref=v1.0.0"
      `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result).toEqual({
        deps: [
          {
            depName: 'github.com/org/tasks',
            depType: 'task-build-file',
            datasource: 'github-tags',
            packageName: 'org/tasks',
            currentValue: 'v1.0.0',
            replaceString:
              'git::https://github.com/org/tasks.git//scripts/build.sh?ref=v1.0.0',
            autoReplaceStringTemplate:
              'git::https://github.com/org/tasks.git//scripts/build.sh?ref={{newValue}}',
          },
        ],
      });
    });

    it('extracts a gitlab ssh ref', async () => {
      const content = codeBlock`
        [tasks.lint]
        file = "git::ssh://git@gitlab.com/group/tasks.git//lint.sh?ref=v2.1"
      `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result?.deps).toMatchObject([
        {
          depName: 'gitlab.com/group/tasks',
          depType: 'task-lint-file',
          datasource: 'gitlab-tags',
          packageName: 'group/tasks',
          currentValue: 'v2.1',
        },
      ]);
    });

    it('extracts a sha ref with a version comment', async () => {
      const content = `[tasks.build]\nfile = "git::https://github.com/org/tasks.git//build.sh?ref=${sha}" # v1.0.0\n`;
      const result = await extractPackageFile(content, miseFilename);
      expect(result?.deps).toMatchObject([
        {
          depType: 'task-build-file',
          datasource: 'github-tags',
          currentDigest: sha,
          currentValue: 'v1.0.0',
          replaceString: `git::https://github.com/org/tasks.git//build.sh?ref=${sha}" # v1.0.0`,
          autoReplaceStringTemplate:
            'git::https://github.com/org/tasks.git//build.sh?ref={{#if newDigest}}{{newDigest}}{{else}}{{newValue}}{{/if}}" # {{newValue}}',
        },
      ]);
    });

    it('extracts a sha ref with a branch comment', async () => {
      const content = `[tasks.build]\nfile = "git::https://github.com/org/tasks.git//build.sh?ref=${sha}" # main\n`;
      const result = await extractPackageFile(content, miseFilename);
      expect(result?.deps).toMatchObject([
        {
          depType: 'task-build-file',
          datasource: 'github-digest',
          versioning: 'exact',
          currentDigest: sha,
          currentValue: 'main',
        },
      ]);
    });

    it('skips a ref-less file', async () => {
      const content = codeBlock`
        [tasks.build]
        file = "git::https://github.com/org/tasks.git//build.sh"
      `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result?.deps).toMatchObject([
        { depType: 'task-build-file', skipReason: 'unspecified-version' },
      ]);
    });

    it('ignores local and http files', async () => {
      const content = codeBlock`
        [tasks.local]
        file = "scripts/build.sh"

        [tasks.remote]
        file = "https://example.com/build.sh"
      `;
      await expect(
        extractPackageFile(content, miseFilename),
      ).resolves.toBeNull();
    });

    it('extracts task files together with tools', async () => {
      const content = codeBlock`
        [tools]
        erlang = '23.3'

        [tasks.build]
        file = "git::https://github.com/org/tasks.git//build.sh?ref=v1.0.0"
        tools = { node = "20" }
      `;
      const result = await extractPackageFile(content, miseFilename);
      expect(result?.deps.map((dep) => dep.depType)).toEqual([
        'tools',
        'task-build-tools',
        'task-build-file',
      ]);
    });
  });
});
