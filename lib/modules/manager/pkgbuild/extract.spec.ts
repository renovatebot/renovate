import { codeBlock } from 'common-tags';
import { regEx } from '../../../util/regex.ts';
import { extractPackageFile } from './extract/index.ts';
import {
  extractArrays,
  extractVariables,
  sourceEntryToUrl,
} from './extract/utils.ts';

describe('modules/manager/pkgbuild/extract', () => {
  describe('extractPackageFile()', () => {
    it('returns null for empty content', () => {
      expect(extractPackageFile('')).toBeNull();
    });

    it('returns null for invalid PKGBUILD', () => {
      expect(extractPackageFile('invalid content')).toBeNull();
    });

    it('returns null when no pkgver found', () => {
      expect(
        extractPackageFile(
          'source=("https://github.com/test/test/archive/v1.0.0.tar.gz")',
        ),
      ).toBeNull();
    });

    it('returns null when no source found', () => {
      expect(extractPackageFile('pkgver=1.0.0')).toBeNull();
    });

    it('extracts dependency from simple PKGBUILD', () => {
      const content = codeBlock`
        pkgname=example-package
        pkgver=1.2.3
        pkgrel=1
        source=("https://github.com/example/example/archive/v\${pkgver}.tar.gz")
        sha256sums=('abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890')
      `;
      const result = extractPackageFile(content);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'example/example',
            currentValue: '1.2.3',
            extractVersion: '^v(?<version>.+)$',
            datasource: 'github-tags',
            registryUrls: ['https://github.com'],
            managerData: {
              pkgver: '1.2.3',
              versionVariables: [],
            },
          },
        ],
      });
    });

    it('extracts OpenSSL release download with prefixed tag', () => {
      const content = codeBlock`
        pkgver=4.1.0
        source=("https://github.com/openssl/openssl/releases/download/openssl-$pkgver/openssl-$pkgver.tar.gz")
      `;
      const dep = extractPackageFile(content)?.deps[0];
      expect(dep).toMatchObject({
        depName: 'openssl/openssl',
        currentValue: '4.1.0',
        datasource: 'github-tags',
        extractVersion: '^openssl-(?<version>.+)$',
      });
      const re = regEx(dep!.extractVersion!);
      expect(re.exec('openssl-4.1.1')?.groups?.version).toBe('4.1.1');
    });

    it('extracts SDL archive with release- prefix', () => {
      const content = codeBlock`
        pkgver=2.30.0
        source=("https://github.com/libsdl-org/SDL/archive/release-\${pkgver}.tar.gz")
      `;
      const dep = extractPackageFile(content)?.deps[0];
      expect(dep).toMatchObject({
        depName: 'libsdl-org/SDL',
        currentValue: '2.30.0',
        datasource: 'github-tags',
        extractVersion: '^release-(?<version>.+)$',
      });
      const re = regEx(dep!.extractVersion!);
      expect(re.exec('release-2.30.1')?.groups?.version).toBe('2.30.1');
    });

    it('extracts FFmpeg archive with n prefix', () => {
      const content = codeBlock`
        pkgver=7.1
        source=("https://github.com/FFmpeg/FFmpeg/archive/n\${pkgver}.tar.gz")
      `;
      const dep = extractPackageFile(content)?.deps[0];
      expect(dep).toMatchObject({
        depName: 'FFmpeg/FFmpeg',
        currentValue: '7.1',
        datasource: 'github-tags',
        extractVersion: '^n(?<version>.+)$',
      });
      const re = regEx(dep!.extractVersion!);
      expect(re.exec('n7.2')?.groups?.version).toBe('7.2');
    });

    it('returns null when tag does not end with pkgver', () => {
      const content = codeBlock`
        pkgver=1.0.0
        source=("https://github.com/owner/repo/archive/v1.0.1.tar.gz")
      `;
      expect(extractPackageFile(content)).toBeNull();
    });

    it('returns null when no source array found', () => {
      expect(extractPackageFile('pkgver=1.0.0\npkgname=foo')).toBeNull();
    });

    it('handles refs/tags format', () => {
      const content = codeBlock`
        pkgver=1.0.0
        source=("https://github.com/owner/repo/archive/refs/tags/v\${pkgver}.tar.gz")
        sha256sums=('abc123abc123abc123abc123abc123abc123abc123abc123abc123abc123abc1')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
        extractVersion: '^v(?<version>.+)$',
      });
    });

    it('handles github archive url without refs/tags', () => {
      const content = codeBlock`
        pkgver=1.0.0
        source=("https://github.com/owner/repo/archive/v1.0.0.tar.gz")
        sha256sums=('abc123abc123abc123abc123abc123abc123abc123abc123abc123abc123abc1')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
        extractVersion: '^v(?<version>.+)$',
      });
    });

    it('returns null for unsupported sources without pkgname', () => {
      const content = codeBlock`
        pkgver=1.0.0
        source=("https://example.com/package-1.0.0.tar.gz")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('extracts dependency from PyPI source', () => {
      const content = codeBlock`
        pkgname=python-requests
        pkgver=2.31.0
        source=("https://files.pythonhosted.org/packages/source/r/requests/requests-\${pkgver}.tar.gz")
        sha256sums=('942c5a758f98d5e4783a997e9c5b0e7e9c2d6f2e6d4e3b2c1a3f6e7d8a9b0c11')
      `;
      const result = extractPackageFile(content);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'requests',
            currentValue: '2.31.0',
            datasource: 'pypi',
            managerData: {
              pkgver: '2.31.0',
              versionVariables: [],
            },
          },
        ],
      });
    });

    it('extracts dependency from npm registry source', () => {
      const content = codeBlock`
        pkgname=nodejs-typescript
        pkgver=5.3.2
        source=("https://registry.npmjs.org/typescript/-/typescript-\${pkgver}.tgz")
        sha256sums=('1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef')
      `;
      const result = extractPackageFile(content);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'typescript',
            currentValue: '5.3.2',
            datasource: 'npm',
            managerData: {
              pkgver: '5.3.2',
              versionVariables: [],
            },
          },
        ],
      });
    });

    it('extracts dependency from scoped npm package', () => {
      const content = codeBlock`
        pkgname=nodejs-angular-core
        pkgver=17.0.5
        source=("https://registry.npmjs.org/@angular/core/-/core-\${pkgver}.tgz")
        sha256sums=('abcd1234abcd1234abcd1234abcd1234abcd1234abcd1234abcd1234abcd1234')
      `;
      const result = extractPackageFile(content);
      expect(result).toMatchObject({
        deps: [
          {
            depName: '@angular/core',
            currentValue: '17.0.5',
            datasource: 'npm',
            managerData: {
              pkgver: '17.0.5',
              versionVariables: [],
            },
          },
        ],
      });
    });

    it('extracts dependency from CPAN source', () => {
      const content = codeBlock`
        pkgname=perl-module-build
        pkgver=0.4234
        source=("https://cpan.metacpan.org/authors/id/L/LE/LEONT/Module-Build-\${pkgver}.tar.gz")
        sha256sums=('1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef')
      `;
      const result = extractPackageFile(content);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'Module::Build',
            currentValue: '0.4234',
            datasource: 'cpan',
            managerData: {
              pkgver: '0.4234',
              versionVariables: [],
            },
          },
        ],
      });
    });

    it('extracts dependency from generic Git repository', () => {
      const content = codeBlock`
        pkgname=custom-tool
        pkgver=1.5.0
        source=("https://git.example.com/owner/custom-tool/archive/v\${pkgver}.tar.gz")
        sha256sums=('fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210')
      `;
      const result = extractPackageFile(content);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'https://git.example.com/owner/custom-tool.git',
            currentValue: '1.5.0',
            extractVersion: '^v(?<version>.+)$',
            datasource: 'git-tags',
            managerData: {
              pkgver: '1.5.0',
              versionVariables: [],
            },
          },
        ],
      });
    });

    it('skips bare .git source without version', () => {
      const content = codeBlock`
        pkgname=gitea-package
        pkgver=2.0.0
        source=("https://gitea.example.com/org/repo.git")
        sha256sums=('1111111111111111111111111111111111111111111111111111111111111111')
      `;
      expect(extractPackageFile(content)).toBeNull();
    });

    it('extracts dependency from Gitea archive URL', () => {
      const content = codeBlock`
        pkgname=gitea-package
        pkgver=1.2.3
        source=("https://gitea.com/owner/repo/archive/v\${pkgver}.tar.gz")
        sha256sums=('1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef')
      `;
      const result = extractPackageFile(content);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'owner/repo',
            currentValue: '1.2.3',
            extractVersion: '^v(?<version>.+)$',
            datasource: 'gitea-tags',
            registryUrls: ['https://gitea.com'],
            managerData: {
              pkgver: '1.2.3',
              versionVariables: [],
            },
          },
        ],
      });
    });

    it('extracts dependency from Codeberg archive URL', () => {
      const content = codeBlock`
        pkgname=codeberg-package
        pkgver=2.0.0
        source=("https://codeberg.org/owner/repo/archive/v\${pkgver}.tar.gz")
        sha256sums=('abcd1234abcd1234abcd1234abcd1234abcd1234abcd1234abcd1234abcd1234')
      `;
      const result = extractPackageFile(content);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'owner/repo',
            currentValue: '2.0.0',
            extractVersion: '^v(?<version>.+)$',
            datasource: 'forgejo-tags',
            registryUrls: ['https://codeberg.org'],
            managerData: {
              pkgver: '2.0.0',
              versionVariables: [],
            },
          },
        ],
      });
    });

    it('extracts dependency from Forgejo archive URL', () => {
      const content = codeBlock`
        pkgname=forgejo-package
        pkgver=3.1.0
        source=("https://code.forgejo.org/owner/repo/archive/v\${pkgver}.tar.gz")
        sha512sums=('11111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111')
      `;
      const result = extractPackageFile(content);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'owner/repo',
            currentValue: '3.1.0',
            extractVersion: '^v(?<version>.+)$',
            datasource: 'forgejo-tags',
            registryUrls: ['https://code.forgejo.org'],
            managerData: {
              pkgver: '3.1.0',
              versionVariables: [],
            },
          },
        ],
      });
    });

    it('extracts dependency from self-hosted Gitea', () => {
      const content = codeBlock`
        pkgname=custom-package
        pkgver=1.0.0
        source=("https://gitea.mycompany.com/team/project/archive/v\${pkgver}.tar.gz")
        sha256sums=('fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210')
      `;
      const result = extractPackageFile(content);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'team/project',
            currentValue: '1.0.0',
            extractVersion: '^v(?<version>.+)$',
            datasource: 'gitea-tags',
            registryUrls: ['https://gitea.mycompany.com'],
            managerData: {
              pkgver: '1.0.0',
              versionVariables: [],
            },
          },
        ],
      });
    });

    it('extracts dependency from self-hosted Forgejo', () => {
      const content = codeBlock`
        pkgname=forge-package
        pkgver=2.5.0
        source=("https://forgejo.example.org/dev/tool/archive/\${pkgver}.tar.gz")
        sha256sums=('0987654321fedcba0987654321fedcba0987654321fedcba0987654321fedcba')
      `;
      const result = extractPackageFile(content);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'dev/tool',
            currentValue: '2.5.0',
            datasource: 'forgejo-tags',
            registryUrls: ['https://forgejo.example.org'],
            managerData: {
              pkgver: '2.5.0',
              versionVariables: [],
            },
          },
        ],
      });
    });

    it('handles PyPI with different hostname variations', () => {
      const content = codeBlock`
        pkgver=1.0.0
        source=("https://pypi.org/packages/source/p/package/package-\${pkgver}.tar.gz")
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'package',
        currentValue: '1.0.0',
        datasource: 'pypi',
      });
    });

    it('returns null for truly unsupported sources without pkgname', () => {
      const content = codeBlock`
        pkgver=1.0.0
        source=("ftp://ftp.example.com/package-1.0.0.tar.gz")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('extracts dependency from GitLab source', () => {
      const content = codeBlock`
        pkgname=example-gitlab-package
        pkgver=1.2.3
        source=("https://gitlab.com/test-owner/test-repo/-/archive/v\${pkgver}/test-repo-v\${pkgver}.tar.gz")
        sha256sums=('1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef')
      `;
      const result = extractPackageFile(content);
      expect(result).toMatchObject({
        deps: [
          {
            depName: 'test-owner/test-repo',
            currentValue: '1.2.3',
            extractVersion: '^v(?<version>.+)$',
            datasource: 'gitlab-tags',
            registryUrls: ['https://gitlab.com'],
            managerData: {
              pkgver: '1.2.3',
              versionVariables: [],
            },
          },
        ],
      });
    });

    it('handles GitLab nested subgroups', () => {
      const content = codeBlock`
        pkgname=nested-gitlab
        pkgver=1.0.0
        source=("https://gitlab.com/owner/group/sub-group/repo/-/archive/v\${pkgver}/repo-v\${pkgver}.tar.gz")
        sha256sums=('1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/group/sub-group/repo',
        currentValue: '1.0.0',
        extractVersion: '^v(?<version>.+)$',
        datasource: 'gitlab-tags',
        registryUrls: ['https://gitlab.com'],
        managerData: { pkgver: '1.0.0', versionVariables: [] },
      });
    });

    it('handles self-hosted GitLab instances', () => {
      const content = codeBlock`
        pkgver=2.5.0
        source=("https://gitlab.example.com/myorg/myproject/-/archive/v\${pkgver}/myproject-v\${pkgver}.tar.gz")
        sha256sums=('abc123abc123abc123abc123abc123abc123abc123abc123abc123abc123abc1')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'myorg/myproject',
        currentValue: '2.5.0',
        extractVersion: '^v(?<version>.+)$',
        datasource: 'gitlab-tags',
        registryUrls: ['https://gitlab.example.com'],
      });
    });

    it('returns null for GitHub URLs with insufficient path parts', () => {
      const content = codeBlock`
        pkgname=invalid-github
        pkgver=1.0.0
        source=("https://github.com/only-one-part")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null for GitHub URLs without version info', () => {
      const content = codeBlock`
        pkgname=no-version
        pkgver=1.0.0
        source=("https://github.com/owner/repo/somethingelse")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null for GitLab URLs with insufficient path parts', () => {
      const content = codeBlock`
        pkgname=invalid-gitlab
        pkgver=1.0.0
        source=("https://gitlab.com/only-one")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null for GitLab URLs without archive path', () => {
      const content = codeBlock`
        pkgname=no-archive
        pkgver=1.0.0
        source=("https://gitlab.com/owner/repo/somethingelse")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('handles tar.bz2 file extension in GitHub archive URLs', () => {
      const content = codeBlock`
        pkgver=1.0.0
        source=("https://github.com/owner/repo/archive/v\${pkgver}.tar.bz2")
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
        extractVersion: '^v(?<version>.+)$',
        datasource: 'github-tags',
      });
    });

    it('handles tar.xz file extension in GitHub archive URLs', () => {
      const content = codeBlock`
        pkgver=1.0.0
        source=("https://github.com/owner/repo/archive/v\${pkgver}.tar.xz")
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
        extractVersion: '^v(?<version>.+)$',
        datasource: 'github-tags',
      });
    });

    it('handles .zip file extension in GitHub archive URLs', () => {
      const content = codeBlock`
        pkgver=1.0.0
        source=("https://github.com/owner/repo/archive/v\${pkgver}.zip")
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
        extractVersion: '^v(?<version>.+)$',
        datasource: 'github-tags',
      });
    });

    it('handles tar.bz2 file extension in PyPI URLs', () => {
      const content = codeBlock`
        pkgver=1.0.0
        source=("https://files.pythonhosted.org/packages/source/p/package/package-1.0.0.tar.bz2")
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        datasource: 'pypi',
        currentValue: '1.0.0',
      });
    });

    it('handles .zip file extension in PyPI URLs', () => {
      const content = codeBlock`
        pkgver=1.0.0
        source=("https://files.pythonhosted.org/packages/source/p/package/package-1.0.0.zip")
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        datasource: 'pypi',
        currentValue: '1.0.0',
      });
    });

    it('returns null for npm URLs with insufficient path parts', () => {
      const content = codeBlock`
        pkgname=invalid-npm
        pkgver=1.0.0
        source=("https://registry.npmjs.org/package")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null for npm URLs with invalid filename', () => {
      const content = codeBlock`
        pkgname=invalid-npm-filename
        pkgver=1.0.0
        source=("https://registry.npmjs.org/package/-/invalid-filename")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null for npm scoped package with insufficient path parts', () => {
      const content = codeBlock`
        pkgname=invalid-scoped
        pkgver=1.0.0
        source=("https://registry.npmjs.org/@scope/package/-")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null for CPAN URLs without filename', () => {
      const content = codeBlock`
        pkgname=invalid-cpan
        pkgver=1.0.0
        source=("https://cpan.metacpan.org/authors/id/")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null for CPAN URLs with invalid filename format', () => {
      const content = codeBlock`
        pkgname=invalid-cpan-format
        pkgver=1.0.0
        source=("https://cpan.metacpan.org/authors/id/A/AB/ABC/invalidfile")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null for generic git URLs without archive path and not ending in .git', () => {
      const content = codeBlock`
        pkgname=invalid-git
        pkgver=1.0.0
        source=("https://git.example.com/owner/repo/something")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null for generic git URLs with insufficient path parts for .git', () => {
      const content = codeBlock`
        pkgname=invalid-git-path
        pkgver=1.0.0
        source=("https://git.example.com/repo.git")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null for Gitea URLs with archive but no version after extension removal', () => {
      const content = codeBlock`
        pkgname=gitea-noversion
        pkgver=1.0.0
        source=("https://gitea.com/owner/repo/archive/.tar.gz")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null for Forgejo URLs with archive but no version after extension removal', () => {
      const content = codeBlock`
        pkgname=forgejo-noversion
        pkgver=1.0.0
        source=("https://code.forgejo.org/owner/repo/archive/.tar.gz")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null for generic git URLs with archive but no version after extension removal', () => {
      const content = codeBlock`
        pkgname=git-noversion
        pkgver=1.0.0
        source=("https://git.example.com/owner/repo/archive/.tar.gz")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('handles pypi.python.org hostname variant', () => {
      const content = codeBlock`
        pkgver=1.0.0
        source=("https://pypi.python.org/packages/source/p/package/package-1.0.0.tar.gz")
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        datasource: 'pypi',
        currentValue: '1.0.0',
      });
    });

    it('handles registry.npmjs.com hostname variant', () => {
      const content = codeBlock`
        pkgver=1.0.0
        source=("https://registry.npmjs.com/package/-/package-1.0.0.tgz")
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        datasource: 'npm',
        currentValue: '1.0.0',
      });
    });

    it('does not match non-canonical cpan hostnames', () => {
      const content = codeBlock`
        pkgname=cpan-mirror
        pkgver=1.0.0
        source=("https://www.cpan.org/authors/id/A/AB/ABC/Module-Name-1.0.0.tar.gz")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('handles filename without version pattern as fallback', () => {
      const content = codeBlock`
        pkgname=simple-pkg
        pkgver=1.0.0
        source=("https://example.com/downloads/simple-archive.tar.gz")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null when unable to determine source data after all fallbacks', () => {
      const content = codeBlock`
        pkgver=1.0.0
        source=("https://example.com/")
      `;
      // No pkgname and URL can't extract package name
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null for CPAN URL with empty path', () => {
      const content = codeBlock`
        pkgname=empty-cpan
        pkgver=1.0.0
        source=("https://cpan.metacpan.org/")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null for Forgejo URL without archive path', () => {
      const content = codeBlock`
        pkgname=forgejo-no-archive
        pkgver=1.0.0
        source=("https://code.forgejo.org/owner/repo/releases")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('handles URL parsing errors gracefully', () => {
      const content = codeBlock`
        pkgname=invalid-url
        pkgver=1.0.0
        source=("not-a-valid-url-at-all")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null for filename-based source without pkgname', () => {
      const content = codeBlock`
        pkgver=1.0.0
        source=("https://example.com/downloads/mypackage.tar.gz")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null for PyPI URL with empty filename', () => {
      const content = codeBlock`
        pkgname=pypi-empty
        pkgver=1.0.0
        source=("https://files.pythonhosted.org/packages/source/p/package/")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null for PyPI URL with non-matching filename', () => {
      const content = codeBlock`
        pkgname=pypi-nomatch
        pkgver=1.0.0
        source=("https://files.pythonhosted.org/packages/source/p/package/README.txt")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null for filename that matches no pattern', () => {
      const content = codeBlock`
        pkgver=1.0.0
        source=("https://example.com/downloads/noextension")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null for PyPI URL with root path only', () => {
      const content = codeBlock`
        pkgname=pypi-root
        pkgver=1.0.0
        source=("https://files.pythonhosted.org/")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('extracts sources with unquoted URLs', () => {
      const content = codeBlock`
        pkgname=unquoted-source
        pkgver=1.0.0
        source=(https://github.com/owner/repo/archive/v\${pkgver}.tar.gz)
        sha256sums=('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
        extractVersion: '^v(?<version>.+)$',
        datasource: 'github-tags',
      });
    });

    it('handles GitHub archive URL with version directly without refs/tags', () => {
      const content = codeBlock`
        pkgver=1.0.0
        source=("https://github.com/owner/repo/archive/1.0.0.tar.gz")
        sha256sums=('abc123abc123abc123abc123abc123abc123abc123abc123abc123abc123abc1')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
        datasource: 'github-tags',
      });
    });

    it('handles GitLab version without file extension', () => {
      const content = codeBlock`
        pkgver=1.0.0
        source=("https://gitlab.com/owner/repo/-/archive/v1.0.0/repo-v1.0.0")
        sha256sums=('abc123abc123abc123abc123abc123abc123abc123abc123abc123abc123abc1')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
        extractVersion: '^v(?<version>.+)$',
        datasource: 'gitlab-tags',
      });
    });

    it('handles Gitea archive URL without version', () => {
      const content = codeBlock`
        pkgname=gitea-noversion2
        pkgver=1.0.0
        source=("https://gitea.com/owner/repo/archive/v1.0.0")
        sha256sums=('1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef')
      `;
      const result = extractPackageFile(content);
      // URL has version without extension, should work
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
        extractVersion: '^v(?<version>.+)$',
        datasource: 'gitea-tags',
      });
    });

    it('handles Forgejo archive URL without version', () => {
      const content = codeBlock`
        pkgname=forgejo-noversion2
        pkgver=1.0.0
        source=("https://code.forgejo.org/owner/repo/archive/v1.0.0")
        sha256sums=('1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
        extractVersion: '^v(?<version>.+)$',
        datasource: 'forgejo-tags',
      });
    });

    it('handles generic git archive URL without version', () => {
      const content = codeBlock`
        pkgname=git-noversion2
        pkgver=1.0.0
        source=("https://git.example.com/owner/repo/archive/v1.0.0")
        sha256sums=('1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'https://git.example.com/owner/repo.git',
        currentValue: '1.0.0',
        extractVersion: '^v(?<version>.+)$',
        datasource: 'git-tags',
      });
    });

    it('returns null when variable does not exist in URL', () => {
      const content = codeBlock`
        pkgname=test-novar
        pkgver=1.0.0
        source=("https://github.com/owner/repo/archive/\${nonexistent}.tar.gz")
        sha256sums=('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      `;
      const result = extractPackageFile(content);
      // URL with unexpanded variable can't be parsed, extraction fails
      expect(result).toBeNull();
    });

    it('handles variable expansion with non-matching prefix', () => {
      const content = codeBlock`
        pkgname=test-prefix-nomatch
        pkgver=1.0.0
        source=("https://github.com/owner/repo/archive/\${pkgver#v}.tar.gz")
        sha256sums=('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      `;
      const result = extractPackageFile(content);
      // Prefix 'v' doesn't match, should return original value
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
      });
    });

    it('handles variable expansion with non-matching suffix', () => {
      const content = codeBlock`
        pkgname=test-suffix-nomatch
        pkgver=1.0.0
        source=("https://github.com/owner/repo/archive/\${pkgver%-beta}.tar.gz")
        sha256sums=('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      `;
      const result = extractPackageFile(content);
      // Suffix '-beta' doesn't match, should return original value
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
      });
    });

    it('handles variable expansion with empty operator operand', () => {
      const content = codeBlock`
        pkgname=test-empty-operand
        pkgver=1.0.0
        source=("https://github.com/owner/repo/archive/\${pkgver#}.tar.gz")
        sha256sums=('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      `;
      const result = extractPackageFile(content);
      // Empty operand should just return the value
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
      });
    });

    it('handles multiple variable expansions in one URL', () => {
      const content = codeBlock`
        pkgname=multi-var
        pkgver=1.0.0
        _name=package
        source=("https://github.com/owner/repo/archive/\${_name}-\${pkgver}.tar.gz")
        sha256sums=('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
        extractVersion: '^package-(?<version>.+)$',
      });
    });

    it('handles simple $var expansion', () => {
      const content = codeBlock`
        pkgname=simple-var
        pkgver=1.0.0
        _name=package
        source=("https://github.com/owner/repo/archive/$_name-$pkgver.tar.gz")
        sha256sums=('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
        extractVersion: '^package-(?<version>.+)$',
      });
    });

    it('handles mixed ${var} and $var in same URL', () => {
      const content = codeBlock`
        pkgname=mixed-syntax
        pkgver=1.0.0
        _name=package
        source=("https://github.com/owner/repo/archive/$_name-\${pkgver}.tar.gz")
        sha256sums=('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
        extractVersion: '^package-(?<version>.+)$',
      });
    });

    it('handles prefix removal with matching prefix', () => {
      const content = codeBlock`
        pkgname=prefix-match
        pkgver=1.0.0
        _marker=xv
        source=("https://github.com/owner/repo/archive/\${_marker#x}\${pkgver}.tar.gz")
        sha256sums=('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
        extractVersion: '^v(?<version>.+)$',
      });
    });

    it('handles suffix removal with matching suffix', () => {
      const content = codeBlock`
        pkgname=suffix-match
        pkgver=1.0.0
        _name=repo-bin
        source=("https://github.com/owner/repo/archive/\${_name%-bin}-\${pkgver}.tar.gz")
        sha256sums=('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
        extractVersion: '^repo-(?<version>.+)$',
      });
    });

    it('handles complex variable patterns with pkgname', () => {
      const content = codeBlock`
        pkgname=complex-pkg
        pkgver=1.0.0
        source=("https://github.com/owner/repo/archive/\${pkgname}-\${pkgver}.tar.gz")
        sha256sums=('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
        extractVersion: '^complex-pkg-(?<version>.+)$',
      });
    });

    it('handles pkgname variable expansion in sources', () => {
      const content = codeBlock`
        pkgname=my-package
        pkgver=2.5.0
        source=("https://github.com/owner/repo/archive/\${pkgname}-\${pkgver}.tar.gz")
        sha256sums=('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0].datasource).toBe('github-tags');
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '2.5.0',
        extractVersion: '^my-package-(?<version>.+)$',
      });
    });

    it('expands _pkgname variable in sources', () => {
      const content = codeBlock`
        pkgname=test-pkg
        pkgver=1.0.0
        _pkgname=actual-package
        source=("https://github.com/owner/repo/archive/\${_pkgname}-\${pkgver}.tar.gz")
        sha256sums=('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
        extractVersion: '^actual-package-(?<version>.+)$',
      });
    });

    it('handles variable expansion in filename extraction', () => {
      const content = codeBlock`
        pkgname=filename-var
        pkgver=3.2.1
        _name=myapp
        source=("https://github.com/owner/repo/archive/\${_name}-\${pkgver}.tar.gz")
        sha256sums=('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '3.2.1',
        extractVersion: '^myapp-(?<version>.+)$',
      });
    });

    it('handles suffix removal at the beginning of string', () => {
      const content = codeBlock`
        pkgname=suffix-begin
        pkgver=1.0.0
        _name=name-package
        source=("https://github.com/owner/\${_name%-package}/archive/v\${pkgver}.tar.gz")
        sha256sums=('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/name',
        currentValue: '1.0.0',
        extractVersion: '^v(?<version>.+)$',
      });
    });

    it('handles source array with extra whitespace', () => {
      const content = codeBlock`
        pkgname=spaces-test
        pkgver=1.0.0
        source=(   "https://github.com/owner/repo/archive/v\${pkgver}.tar.gz"   )
        sha256sums=('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0].depName).toBe('owner/repo');
      expect(result?.deps[0].currentValue).toBe('1.0.0');
    });

    it('extracts pkgver and version variables into managerData', () => {
      const content = codeBlock`
        pkgname=preserve-format
        pkgver=1.0.0
        source=("https://github.com/owner/repo/archive/v\${pkgver}.tar.gz")
        sha256sums=('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
        extractVersion: '^v(?<version>.+)$',
      });
      expect(result?.deps[0].managerData).toEqual({
        pkgver: '1.0.0',
        versionVariables: [],
      });
    });

    it('extracts dependency from GitHub release download URL', () => {
      const content = codeBlock`
        pkgname=test-multi
        pkgver=2.0.0
        source=("https://github.com/test/multi/releases/download/v\${pkgver}/multi-\${pkgver}.tar.gz")
      `;
      expect(extractPackageFile(content)?.deps[0]).toMatchObject({
        depName: 'test/multi',
        currentValue: '2.0.0',
        extractVersion: '^v(?<version>.+)$',
        datasource: 'github-tags',
        registryUrls: ['https://github.com'],
      });
    });

    it('uses the first definition of a variable', () => {
      const content = codeBlock`
        pkgname=first
        pkgver=1.0.0
        pkgname=second
        source=("https://github.com/owner/repo/archive/$pkgname-$pkgver.tar.gz")
      `;
      expect(extractPackageFile(content)?.deps[0]).toMatchObject({
        currentValue: '1.0.0',
        extractVersion: '^first-(?<version>.+)$',
      });
    });

    it('collects underscore variables aliasing pkgver', () => {
      const content = codeBlock`
        pkgname=aliases
        pkgver=1.0.0
        _pkgver=1.0.0
        _basever=1.0.0
        _other=2.0
        source=("https://github.com/owner/repo/archive/v$_pkgver.tar.gz")
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0].managerData).toEqual({
        pkgver: '1.0.0',
        versionVariables: ['_pkgver', '_basever'],
      });
    });

    it('handles pkgver with inline comment', () => {
      const content = codeBlock`
        pkgname=comment-pkg
        pkgver=1.0.0 # this is a comment
        source=("https://github.com/owner/repo/archive/v\${pkgver}.tar.gz")
        sha256sums=('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
        extractVersion: '^v(?<version>.+)$',
        datasource: 'github-tags',
      });
    });

    it('returns null when pkgver contains bash $_ variable', () => {
      const content = codeBlock`
        pkgname=bash-var-pkg
        pkgver=$_custom_version
        source=("https://github.com/owner/repo/archive/v\${pkgver}.tar.gz")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null when pkgver contains bash $( subshell', () => {
      const content = codeBlock`
        pkgname=subshell-pkg
        pkgver=$(git describe --tags)
        source=("https://github.com/owner/repo/archive/v\${pkgver}.tar.gz")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('handles parameter substitution with unknown variable', () => {
      const content = codeBlock`
        pkgname=test-unknown-param
        pkgver=1.0.0
        source=("https://example.com/\${_unknown_var%suffix}/file-\${pkgver}.tar.gz")
      `;
      const result = extractPackageFile(content);
      // Unknown variable in ${var%suffix} pattern should leave it unexpanded,
      // which then triggers the unexpanded variable check
      expect(result).toBeNull();
    });

    it('handles source with filename::url format', () => {
      const content = codeBlock`
        pkgname=filename-url
        pkgver=1.0.0
        source=("custom-name.tar.gz::https://github.com/owner/repo/archive/v\${pkgver}.tar.gz")
        sha256sums=('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      `;
      const result = extractPackageFile(content);
      expect(result?.deps[0]).toMatchObject({
        depName: 'owner/repo',
        currentValue: '1.0.0',
        extractVersion: '^v(?<version>.+)$',
        datasource: 'github-tags',
      });
    });

    it('handles source block with empty parentheses for extractSource', () => {
      const content = codeBlock`
        pkgname=empty-source
        pkgver=1.0.0
        source=()
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('returns null when pkgver contains ${ bash variable', () => {
      const content = codeBlock`
        pkgname=braced-var-pkg
        pkgver=\${_upstream_version}
        source=("https://github.com/owner/repo/archive/v\${pkgver}.tar.gz")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('handles GitHub archive URL with no version segment', () => {
      const content = codeBlock`
        pkgname=gh-no-version
        pkgver=1.0.0
        source=("https://github.com/owner/repo/archive/")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('handles GitLab archive URL with missing version segment', () => {
      const content = codeBlock`
        pkgname=gl-no-version
        pkgver=1.0.0
        source=("https://gitlab.com/owner/repo/-/archive/")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('handles Gitea archive URL with missing version after archive', () => {
      const content = codeBlock`
        pkgname=gitea-missing-ver
        pkgver=1.0.0
        source=("https://gitea.com/owner/repo/archive/")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('handles Forgejo archive URL with missing version after archive', () => {
      const content = codeBlock`
        pkgname=forgejo-missing-ver
        pkgver=1.0.0
        source=("https://code.forgejo.org/owner/repo/archive/")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('handles generic git archive URL with missing version after archive', () => {
      const content = codeBlock`
        pkgname=git-missing-ver
        pkgver=1.0.0
        source=("https://git.example.com/owner/repo/archive/")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('handles GitHub refs/tags URL with missing tag version', () => {
      const content = codeBlock`
        pkgname=gh-refs-tags-noversion
        pkgver=1.0.0
        source=("https://github.com/owner/repo/archive/refs/tags/")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });

    it('handles source URL with $_ that cannot be expanded', () => {
      const content = codeBlock`
        pkgname=underscore-unexpanded
        pkgver=1.0.0
        source=("https://example.com/$_unknown/file.tar.gz")
      `;
      const result = extractPackageFile(content);
      // Source URL with unexpanded $_ should return null from extractSource
      expect(result).toBeNull();
    });

    it('handles source URL with ${ that cannot be expanded', () => {
      const content = codeBlock`
        pkgname=braced-url
        pkgver=1.0.0
        source=("https://example.com/\${_unknown_base}/file.tar.gz")
      `;
      const result = extractPackageFile(content);
      // Source URL with unexpanded \${} variable should return null from extractSource
      expect(result).toBeNull();
    });

    it('handles Gitea URL with archive as last path segment', () => {
      const content = codeBlock`
        pkgname=gitea-archive-end
        pkgver=1.0.0
        source=("https://gitea.com/owner/repo/extra/archive")
      `;
      const result = extractPackageFile(content);
      // archive is the last segment, no version after it
      expect(result).toBeNull();
    });

    it('handles Forgejo URL with archive as last path segment', () => {
      const content = codeBlock`
        pkgname=forgejo-archive-end
        pkgver=1.0.0
        source=("https://code.forgejo.org/owner/repo/extra/archive")
      `;
      const result = extractPackageFile(content);
      // archive is the last segment, no version after it
      expect(result).toBeNull();
    });

    it('handles generic git URL with archive as last path segment (trailing slash)', () => {
      const content = codeBlock`
        pkgname=git-archive-end
        pkgver=1.0.0
        source=("https://git.example.com/owner/repo/extra/archive/")
      `;
      const result = extractPackageFile(content);
      // archive is the last segment, no version after it (version undefined)
      expect(result).toBeNull();
    });

    it('returns null for GitLab URL where version is only an extension', () => {
      const content = codeBlock`
        pkgname=gl-ext-only
        pkgver=1.0.0
        source=("https://gitlab.com/owner/repo/-/archive/.tar.gz")
      `;
      const result = extractPackageFile(content);
      expect(result).toBeNull();
    });
  });

  describe('extractArrays()', () => {
    it('returns empty array when content has no arrays', () => {
      const content = codeBlock`
        pkgname=no-source
        pkgver=1.0.0
      `;
      expect(extractArrays(content)).toEqual([]);
    });

    it('extracts source and checksum arrays with arch suffixes', () => {
      const content = codeBlock`
        source=("a.tar.gz")
        sha256sums=('aaa')
        b2sums_x86_64=("bbb")
        md5sums_aarch64=(ccc)
      `;
      expect(
        extractArrays(content).map(({ name, suffix, entries }) => ({
          name,
          suffix,
          values: entries.map((e) => e.value),
        })),
      ).toEqual([
        { name: 'source', suffix: '', values: ['a.tar.gz'] },
        { name: 'sha256sums', suffix: '', values: ['aaa'] },
        { name: 'b2sums', suffix: '_x86_64', values: ['bbb'] },
        { name: 'md5sums', suffix: '_aarch64', values: ['ccc'] },
      ]);
    });

    it('handles mixed quoted and unquoted entries across lines', () => {
      const content = codeBlock`
        source=("https://github.com/owner/repo/archive/v\${pkgver}.tar.gz"
                unquoted-local.patch
                'single-quoted.patch')
      `;
      const [source] = extractArrays(content);
      expect(source.entries.map((e) => e.value)).toEqual([
        'https://github.com/owner/repo/archive/v${pkgver}.tar.gz',
        'unquoted-local.patch',
        'single-quoted.patch',
      ]);
    });

    it('skips comments inside arrays', () => {
      const content = codeBlock`
        source=("a.tar.gz" # first comment
                # whole line
                "b.patch")
      `;
      const [source] = extractArrays(content);
      expect(source.entries.map((e) => e.value)).toEqual([
        'a.tar.gz',
        'b.patch',
      ]);
    });

    it('returns entry positions without quotes', () => {
      const content = `source=("a.tar.gz" b.patch)`;
      const [source] = extractArrays(content);
      for (const { value, start, end } of source.entries) {
        expect(content.slice(start, end)).toBe(value);
      }
      expect(source.entries).toHaveLength(2);
    });

    it('handles empty arrays', () => {
      const [sums] = extractArrays('sha256sums=()');
      expect(sums.entries).toEqual([]);
    });
  });

  describe('sourceEntryToUrl()', () => {
    it('strips name:: prefix', () => {
      expect(
        sourceEntryToUrl('custom.tar.gz::https://x.org/a.tar.gz', new Map()),
      ).toBe('https://x.org/a.tar.gz');
    });

    it('expands variables with ${var%x}, ${var#x}, ${var} and $var', () => {
      const vars = extractVariables(codeBlock`
        pkgname=foo
        pkgver=v1.0.0-rc1
        _name=bar-pkg
      `);
      expect(
        sourceEntryToUrl(
          'https://x.org/${_name%-pkg}/$pkgname-${pkgver#v}/${pkgver%-rc1}/${pkgname}',
          vars,
        ),
      ).toBe('https://x.org/bar/foo-1.0.0-rc1/v1.0.0/foo');
    });

    it('leaves unknown variables unexpanded', () => {
      expect(
        sourceEntryToUrl('https://x.org/${_unknown%x}/$_nope', new Map()),
      ).toBe('https://x.org/${_unknown%x}/$_nope');
    });

    it('keeps value when pattern does not match or is empty', () => {
      const vars = new Map([['pkgver', '1.0.0']]);
      expect(
        sourceEntryToUrl('${pkgver#v}-${pkgver%-beta}-${pkgver#}', vars),
      ).toBe('1.0.0-1.0.0-1.0.0');
    });
  });
});
