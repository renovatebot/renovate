import { codeBlock } from 'common-tags';
import { computeChecksums } from './hash.ts';
import type { PkgbuildManagerData } from './types.ts';
import { updateDependency } from './update.ts';

vi.mock('./hash.ts');

const mockComputeChecksums = vi.mocked(computeChecksums);

function fakeChecksums(char: string) {
  return {
    sha256: char.repeat(64),
    sha512: char.repeat(128),
    b2: char.repeat(128),
    md5: char.repeat(32),
  };
}

function sha256(char: string): string {
  return char.repeat(64);
}

function update(
  fileContent: string,
  managerData: PkgbuildManagerData,
  newValue = '2.0.0',
) {
  return updateDependency({
    fileContent,
    packageFile: 'PKGBUILD',
    upgrade: { depName: 'test/test', newValue, managerData },
  });
}

const defaultData: PkgbuildManagerData = {
  pkgver: '1.0.0',
  versionVariables: [],
};

describe('modules/manager/pkgbuild/update', () => {
  beforeEach(() => {
    mockComputeChecksums.mockResolvedValue(fakeChecksums('f'));
  });

  it('returns null without newValue', async () => {
    await expect(
      updateDependency({
        fileContent: 'pkgver=1.0.0',
        packageFile: 'PKGBUILD',
        upgrade: { depName: 'test/test', managerData: defaultData },
      }),
    ).resolves.toBeNull();
  });

  it('returns null without managerData', async () => {
    await expect(
      updateDependency({
        fileContent: 'pkgver=1.0.0',
        packageFile: 'PKGBUILD',
        upgrade: { depName: 'test/test', newValue: '2.0.0' },
      }),
    ).resolves.toBeNull();
  });

  it('updates pkgver, resets pkgrel and updates checksums', async () => {
    const content = codeBlock`
      pkgname=test
      pkgver=1.0.0
      pkgrel=3
      source=("https://github.com/test/test/archive/v\${pkgver}.tar.gz")
      sha256sums=('${sha256('a')}')
      sha512sums=('${'a'.repeat(128)}')
      b2sums=('${'a'.repeat(128)}')
      md5sums=('${'a'.repeat(32)}')
    `;

    await expect(update(content, defaultData)).resolves.toBe(codeBlock`
      pkgname=test
      pkgver=2.0.0
      pkgrel=1
      source=("https://github.com/test/test/archive/v\${pkgver}.tar.gz")
      sha256sums=('${sha256('f')}')
      sha512sums=('${'f'.repeat(128)}')
      b2sums=('${'f'.repeat(128)}')
      md5sums=('${'f'.repeat(32)}')
    `);
    expect(mockComputeChecksums).toHaveBeenCalledExactlyOnceWith(
      'https://github.com/test/test/archive/v2.0.0.tar.gz',
    );
  });

  it('updates pkgver for prefixed tag sources without touching the source line', async () => {
    const content = codeBlock`
      pkgver=4.1.0
      source=("https://github.com/openssl/openssl/releases/download/openssl-$pkgver/openssl-$pkgver.tar.gz")
      sha256sums=('${sha256('a')}')
    `;

    await expect(
      update(content, { pkgver: '4.1.0', versionVariables: [] }, '4.1.1'),
    ).resolves.toBe(codeBlock`
      pkgver=4.1.1
      source=("https://github.com/openssl/openssl/releases/download/openssl-$pkgver/openssl-$pkgver.tar.gz")
      sha256sums=('${sha256('f')}')
    `);
    expect(mockComputeChecksums).toHaveBeenCalledExactlyOnceWith(
      'https://github.com/openssl/openssl/releases/download/openssl-4.1.1/openssl-4.1.1.tar.gz',
    );
  });

  it('keeps quotes, comments and CRLF line endings', async () => {
    const content = [
      'pkgver="1.0.0" # upstream version',
      "pkgrel='2'",
      'source=("https://example.com/test-$pkgver.tar.gz")',
      `sha256sums=('${sha256('a')}')`,
      '',
    ].join('\r\n');

    await expect(update(content, defaultData)).resolves.toBe(
      [
        'pkgver="2.0.0" # upstream version',
        "pkgrel='1'",
        'source=("https://example.com/test-$pkgver.tar.gz")',
        `sha256sums=('${sha256('f')}')`,
        '',
      ].join('\r\n'),
    );
  });

  it('returns null when pkgver assignment is not found', async () => {
    const content = codeBlock`
      pkgver=1.0.0
      source=("https://example.com/test-$pkgver.tar.gz")
    `;
    await expect(
      update(content, { ...defaultData, pkgver: '0.9.0' }),
    ).resolves.toBeNull();
  });

  it('updates version variables', async () => {
    const content = codeBlock`
      pkgver=1.0.0
      _basever=1.0.0
      source=("https://example.com/test-\${_basever}.tar.gz")
      sha256sums=('${sha256('a')}')
    `;

    await expect(
      update(content, { ...defaultData, versionVariables: ['_basever'] }),
    ).resolves.toBe(codeBlock`
      pkgver=2.0.0
      _basever=2.0.0
      source=("https://example.com/test-\${_basever}.tar.gz")
      sha256sums=('${sha256('f')}')
    `);
    expect(mockComputeChecksums).toHaveBeenCalledExactlyOnceWith(
      'https://example.com/test-2.0.0.tar.gz',
    );
  });

  it('returns null when a version variable is not found', async () => {
    const content = codeBlock`
      pkgver=1.0.0
      source=("https://example.com/test-$pkgver.tar.gz")
    `;
    await expect(
      update(content, { ...defaultData, versionVariables: ['_ver'] }),
    ).resolves.toBeNull();
  });

  it('replaces every literal version in the source URL', async () => {
    const content = codeBlock`
      pkgver=1.0.0
      source=("https://github.com/test/multi/releases/download/v1.0.0/multi-1.0.0.tar.gz")
      sha256sums=('${sha256('a')}')
    `;

    await expect(update(content, defaultData)).resolves.toBe(codeBlock`
      pkgver=2.0.0
      source=("https://github.com/test/multi/releases/download/v2.0.0/multi-2.0.0.tar.gz")
      sha256sums=('${sha256('f')}')
    `);
    expect(mockComputeChecksums).toHaveBeenCalledExactlyOnceWith(
      'https://github.com/test/multi/releases/download/v2.0.0/multi-2.0.0.tar.gz',
    );
  });

  it('normalises name::url sources and expands variables', async () => {
    const content = codeBlock`
      pkgname=test
      pkgver=1.0.0
      url="https://github.com/test/test"
      source=("$pkgname-$pkgver.tar.gz::$url/archive/v$pkgver.tar.gz")
      sha256sums=('${sha256('a')}')
    `;

    await expect(update(content, defaultData)).resolves.toBe(codeBlock`
      pkgname=test
      pkgver=2.0.0
      url="https://github.com/test/test"
      source=("$pkgname-$pkgver.tar.gz::$url/archive/v$pkgver.tar.gz")
      sha256sums=('${sha256('f')}')
    `);
    expect(mockComputeChecksums).toHaveBeenCalledExactlyOnceWith(
      'https://github.com/test/test/archive/v2.0.0.tar.gz',
    );
  });

  it('computes checksums per architecture-specific source', async () => {
    mockComputeChecksums.mockImplementation((url) =>
      Promise.resolve(fakeChecksums(url.includes('aarch64') ? 'b' : 'c')),
    );
    const content = codeBlock`
      pkgver=1.0.0
      source_x86_64=("https://example.com/test-$pkgver-x86_64.tar.gz")
      source_aarch64=("https://example.com/test-$pkgver-aarch64.tar.gz")
      sha256sums_x86_64=('${sha256('a')}')
      sha256sums_aarch64=('${sha256('a')}')
    `;

    await expect(update(content, defaultData)).resolves.toBe(codeBlock`
      pkgver=2.0.0
      source_x86_64=("https://example.com/test-$pkgver-x86_64.tar.gz")
      source_aarch64=("https://example.com/test-$pkgver-aarch64.tar.gz")
      sha256sums_x86_64=('${sha256('c')}')
      sha256sums_aarch64=('${sha256('b')}')
    `);
    expect(mockComputeChecksums).toHaveBeenCalledTimes(2);
  });

  it('only updates checksums of changed sources and skips SKIP', async () => {
    const content = codeBlock`
      pkgver=1.0.0
      source=(
        "https://example.com/test-$pkgver.tar.gz" # main tarball
        "git+https://example.com/assets.git#tag=v$pkgver"
        fix.patch
      )
      sha256sums=('${sha256('a')}'
                  '${sha256('b')}'
                  '${sha256('c')}')
      b2sums=('${'a'.repeat(128)}'
              'SKIP'
              '${'c'.repeat(128)}')
    `;

    await expect(update(content, defaultData)).resolves.toBe(codeBlock`
      pkgver=2.0.0
      source=(
        "https://example.com/test-$pkgver.tar.gz" # main tarball
        "git+https://example.com/assets.git#tag=v$pkgver"
        fix.patch
      )
      sha256sums=('${sha256('f')}'
                  '${sha256('b')}'
                  '${sha256('c')}')
      b2sums=('${'f'.repeat(128)}'
              'SKIP'
              '${'c'.repeat(128)}')
    `);
    expect(mockComputeChecksums).toHaveBeenCalledExactlyOnceWith(
      'https://example.com/test-2.0.0.tar.gz',
    );
  });

  it('updates pkgver only when there are no checksums', async () => {
    const content = codeBlock`
      pkgver=1.0.0
      source=(https://example.com/test-$pkgver.tar.gz)
    `;

    await expect(update(content, defaultData)).resolves.toBe(codeBlock`
      pkgver=2.0.0
      source=(https://example.com/test-$pkgver.tar.gz)
    `);
    expect(mockComputeChecksums).not.toHaveBeenCalled();
  });

  it('returns null when the source URL does not change', async () => {
    const content = codeBlock`
      pkgver=1.0.0
      source=("https://example.com/test-latest.tar.gz")
      sha256sums=('${sha256('a')}')
    `;
    await expect(update(content, defaultData)).resolves.toBeNull();
  });

  it('returns null when checksum download fails', async () => {
    mockComputeChecksums.mockRejectedValue(new Error('404'));
    const content = codeBlock`
      pkgver=1.0.0
      source=("https://example.com/test-$pkgver.tar.gz")
      sha256sums=('${sha256('a')}')
    `;
    await expect(update(content, defaultData)).resolves.toBeNull();
  });

  it('returns null when a checksum entry is missing', async () => {
    const content = codeBlock`
      pkgver=1.0.0
      source=("https://example.com/test.tar.gz" "https://example.com/test-$pkgver.tar.gz")
      sha256sums=('${sha256('a')}')
    `;
    await expect(update(content, defaultData)).resolves.toBeNull();
  });

  it('returns null when a changed source cannot be downloaded', async () => {
    const content = codeBlock`
      pkgver=1.0.0
      source=("git+https://example.com/test.git#tag=v$pkgver")
      sha256sums=('${sha256('a')}')
    `;
    await expect(update(content, defaultData)).resolves.toBeNull();
    expect(mockComputeChecksums).not.toHaveBeenCalled();
  });
});
