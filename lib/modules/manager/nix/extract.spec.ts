import { codeBlock } from 'common-tags';
import { ZodError } from 'zod';
import { fs, logger } from '~test/util.ts';
import { GitRefsDatasource } from '../../datasource/git-refs/index.ts';
import { id as nixpkgsVersioning } from '../../versioning/nixpkgs/index.ts';
import { extractPackageFile } from './index.ts';

vi.mock('../../../util/fs/index.ts');

describe('modules/manager/nix/extract', () => {
  beforeEach(() => {
    fs.getSiblingFileName.mockImplementation(
      (fileName, siblingName) => siblingName,
    );
  });

  it('returns null when flake.lock file cannot be read', async () => {
    fs.readLocalFile.mockResolvedValueOnce(null);
    await expect(extractPackageFile('', 'flake.nix')).resolves.toBeNull();
  });

  it('returns null when flake.lock cannot be parsed', async () => {
    fs.readLocalFile.mockResolvedValueOnce('{ invalid json');
    await expect(extractPackageFile('', 'flake.nix')).resolves.toBeNull();
    expect(logger.logger.debug).toHaveBeenCalledExactlyOnceWith(
      { flakeLockFile: 'flake.lock', err: expect.any(ZodError) },
      'invalid flake.lock file',
    );
  });

  it('returns null when flake.lock is missing root node', async () => {
    const flakeLock = codeBlock`{
      "nodes": {},
      "root": "root",
      "version": 7
    }`;
    fs.readLocalFile.mockResolvedValueOnce(flakeLock);
    await expect(extractPackageFile('', 'flake.nix')).resolves.toBeNull();
    expect(logger.logger.debug).toHaveBeenCalledExactlyOnceWith(
      { flakeLockFile: 'flake.lock' },
      'flake.lock is missing "root" node',
    );
  });

  it('uses the root pointer to find root inputs', async () => {
    const flakeLock = codeBlock`{
      "nodes": {
        "nixpkgs_2": {
          "locked": {
            "rev": "fb7944c166a3b630f177938e478f0378e64ce108",
            "type": "github"
          },
          "original": {
            "owner": "NixOS",
            "ref": "nixos-unstable",
            "repo": "nixpkgs",
            "type": "github"
          }
        },
        "root_2": {
          "inputs": {
            "nixpkgs": "nixpkgs_2"
          }
        }
      },
      "root": "root_2",
      "version": 7
    }`;
    fs.readLocalFile.mockResolvedValueOnce(flakeLock);

    await expect(extractPackageFile('', 'flake.nix')).resolves.toEqual({
      lockFiles: ['flake.lock'],
      deps: [
        {
          currentValue: 'nixos-unstable',
          datasource: GitRefsDatasource.id,
          digestPinningUnsupported: true,
          depName: 'nixpkgs',
          packageName: 'https://github.com/NixOS/nixpkgs',
          sourceUrl: 'https://github.com/NixOS/nixpkgs',
          versioning: nixpkgsVersioning,
        },
      ],
    });
  });

  it('skips transitive dependencies', async () => {
    const flakeLock = codeBlock`{
      "nodes": {
        "nixpkgs": {
          "locked": {
            "lastModified": 1743259260,
            "narHash": "sha256-ArWLUgRm1tKHiqlhnymyVqi5kLNCK5ghvm06mfCl4QY=",
            "owner": "NixOS",
            "repo": "nixpkgs",
            "rev": "eb0e0f21f15c559d2ac7633dc81d079d1caf5f5f",
            "type": "github"
          },
          "original": {
            "owner": "NixOS",
            "ref": "nixpkgs-unstable",
            "repo": "nixpkgs",
            "type": "github"
          }
        },
        "root": {
          "inputs": {
            "disko": "disko"
          }
        }
      },
      "root": "root",
      "version": 7
    }`;
    fs.readLocalFile.mockResolvedValueOnce(flakeLock);
    await expect(extractPackageFile('', 'flake.nix')).resolves.toEqual({
      lockFiles: ['flake.lock'],
      deps: [],
    });
  });

  it('returns empty deps when inputs are missing locked', async () => {
    const flakeLock = codeBlock`{
      "nodes": {
        "nixpkgs": {
          "original": {
            "owner": "NixOS",
            "ref": "nixos-unstable",
            "repo": "nixpkgs",
            "type": "github"
          }
        },
        "root": {
          "inputs": {
            "nixpkgs": "nixpkgs"
          }
        }
      },
      "root": "root",
      "version": 7
    }`;
    fs.readLocalFile.mockResolvedValueOnce(flakeLock);
    await expect(extractPackageFile('', 'flake.nix')).resolves.toEqual({
      lockFiles: ['flake.lock'],
      deps: [],
    });
    expect(logger.logger.debug).toHaveBeenCalledExactlyOnceWith(
      {
        flakeLockFile: 'flake.lock',
        flakeInput: {
          original: {
            owner: 'NixOS',
            ref: 'nixos-unstable',
            repo: 'nixpkgs',
            type: 'github',
          },
        },
      },
      'input is missing locked, skipping',
    );
  });

  it('returns empty deps when inputs are missing original', async () => {
    const flakeLock = codeBlock`{
      "nodes": {
        "nixpkgs": {
          "locked": {
            "lastModified": 1720031269,
            "narHash": "sha256-rwz8NJZV+387rnWpTYcXaRNvzUSnnF9aHONoJIYmiUQ=",
            "owner": "NixOS",
            "repo": "nixpkgs",
            "rev": "9f4128e00b0ae8ec65918efeba59db998750ead6",
            "type": "github"
          }
        },
        "root": {
          "inputs": {
            "nixpkgs": "nixpkgs"
          }
        }
      },
      "root": "root",
      "version": 7
    }`;
    fs.readLocalFile.mockResolvedValueOnce(flakeLock);
    await expect(extractPackageFile('', 'flake.nix')).resolves.toEqual({
      lockFiles: ['flake.lock'],
      deps: [],
    });
    expect(logger.logger.debug).toHaveBeenCalledExactlyOnceWith(
      {
        flakeLockFile: 'flake.lock',
        flakeInput: {
          locked: {
            rev: '9f4128e00b0ae8ec65918efeba59db998750ead6',
            type: 'github',
          },
        },
      },
      'input is missing original, skipping',
    );
  });

  it('returns empty deps when locked inputs are indirect', async () => {
    const flakeLock = codeBlock`{
      "nodes": {
        "nixpkgs": {
          "locked": {
            "lastModified": 1720031269,
            "narHash": "sha256-rwz8NJZV+387rnWpTYcXaRNvzUSnnF9aHONoJIYmiUQ=",
            "owner": "NixOS",
            "repo": "nixpkgs",
            "rev": "9f4128e00b0ae8ec65918efeba59db998750ead6",
            "type": "indirect"
          },
          "original": {
            "owner": "NixOS",
            "ref": "nixos-unstable",
            "repo": "nixpkgs",
            "type": "github"
          }
        },
        "root": {
          "inputs": {
            "nixpkgs": "nixpkgs"
          }
        }
      },
      "root": "root",
      "version": 7
    }`;
    fs.readLocalFile.mockResolvedValueOnce(flakeLock);
    await expect(extractPackageFile('', 'flake.nix')).resolves.toEqual({
      lockFiles: ['flake.lock'],
      deps: [],
    });
    expect(logger.logger.debug).toHaveBeenCalledExactlyOnceWith(
      {
        flakeLockFile: 'flake.lock',
        flakeInput: {
          locked: {
            rev: '9f4128e00b0ae8ec65918efeba59db998750ead6',
            type: 'indirect',
          },
          original: {
            owner: 'NixOS',
            ref: 'nixos-unstable',
            repo: 'nixpkgs',
            type: 'github',
          },
        },
      },
      'input is of type indirect, skipping',
    );
  });

  it('returns empty deps when locked inputs are from local path', async () => {
    const flakeLock = codeBlock`{
      "nodes": {
        "nixpkgs": {
          "locked": {
            "lastModified": 1720031269,
            "narHash": "sha256-rwz8NJZV+387rnWpTYcXaRNvzUSnnF9aHONoJIYmiUQ=",
            "owner": "NixOS",
            "repo": "nixpkgs",
            "rev": "9f4128e00b0ae8ec65918efeba59db998750ead6",
            "type": "path"
          },
          "original": {
            "owner": "NixOS",
            "ref": "nixos-unstable",
            "repo": "nixpkgs",
            "type": "github"
          }
        },
        "root": {
          "inputs": {
            "nixpkgs": "nixpkgs"
          }
        }
      },
      "root": "root",
      "version": 7
    }`;
    fs.readLocalFile.mockResolvedValueOnce(flakeLock);
    await expect(extractPackageFile('', 'flake.nix')).resolves.toEqual({
      lockFiles: ['flake.lock'],
      deps: [],
    });
    expect(logger.logger.debug).toHaveBeenCalledExactlyOnceWith(
      {
        flakeLockFile: 'flake.lock',
        flakeInput: {
          locked: {
            rev: '9f4128e00b0ae8ec65918efeba59db998750ead6',
            type: 'path',
          },
          original: {
            owner: 'NixOS',
            ref: 'nixos-unstable',
            repo: 'nixpkgs',
            type: 'github',
          },
        },
      },
      'input is of type path, skipping',
    );
  });

  it('returns empty deps when original inputs are from local path', async () => {
    const flakeLock = codeBlock`{
      "nodes": {
        "nixpkgs": {
          "locked": {
            "lastModified": 1720031269,
            "narHash": "sha256-rwz8NJZV+387rnWpTYcXaRNvzUSnnF9aHONoJIYmiUQ=",
            "owner": "NixOS",
            "repo": "nixpkgs",
            "rev": "9f4128e00b0ae8ec65918efeba59db998750ead6",
            "type": "github"
          },
          "original": {
            "owner": "NixOS",
            "ref": "nixos-unstable",
            "repo": "nixpkgs",
            "type": "path"
          }
        },
        "root": {
          "inputs": {
            "nixpkgs": "nixpkgs"
          }
        }
      },
      "root": "root",
      "version": 7
    }`;
    fs.readLocalFile.mockResolvedValueOnce(flakeLock);
    await expect(extractPackageFile('', 'flake.nix')).resolves.toEqual({
      lockFiles: ['flake.lock'],
      deps: [],
    });
    expect(logger.logger.debug).toHaveBeenCalledExactlyOnceWith(
      {
        flakeLockFile: 'flake.lock',
        flakeInput: {
          locked: {
            rev: '9f4128e00b0ae8ec65918efeba59db998750ead6',
            type: 'github',
          },
          original: {
            owner: 'NixOS',
            ref: 'nixos-unstable',
            repo: 'nixpkgs',
            type: 'path',
          },
        },
      },
      'input is of type path, skipping',
    );
  });

  it('extracts an archive tag when the lock file has no rev', async () => {
    const flakeLock = codeBlock`{
      "nodes": {
        "nixpkgs-lib": {
          "locked": {
            "lastModified": 1733096140,
            "narHash": "sha256-1qRH7uAUsyQI7R1Uwl4T+XvdNv778H0Nb5njNrqvylY=",
            "type": "tarball",
            "url": "https://codeberg.org/owner/example/archive/5487e69da40cbd611ab2cadee0b4637225f7cfae.tar.gz"
          },
          "original": {
            "type": "tarball",
            "url": "https://codeberg.org/owner/example/archive/v1.2.3.tar.gz"
          }
        },
        "root": {
          "inputs": {
            "nixpkgs-lib": "nixpkgs-lib"
          }
        }
      },
      "root": "root",
      "version": 7
    }`;
    fs.getSiblingFileName.mockReturnValueOnce('nested/flake.lock');
    fs.readLocalFile.mockResolvedValueOnce(flakeLock);

    await expect(extractPackageFile('', 'nested/flake.nix')).resolves.toEqual({
      lockFiles: ['nested/flake.lock'],
      deps: [
        {
          currentValue: 'v1.2.3',
          datasource: GitRefsDatasource.id,
          digestPinningUnsupported: true,
          depName: 'nixpkgs-lib',
          packageName: 'https://codeberg.org/owner/example',
        },
      ],
    });
    expect(fs.readLocalFile).toHaveBeenCalledExactlyOnceWith(
      'nested/flake.lock',
      'utf8',
    );
  });

  it('skips FlakeHub inputs', async () => {
    const flakeLock = codeBlock`{
      "nodes": {
        "foobar": {
          "locked": {
            "lastModified": 1733328505,
            "narHash": "sha256-NeCCThCEP3eCl2l/+27kNNK7QrwZB1IJCrXfrbv5oqU=",
            "rev": "ff81ac966bb2cae68946d5ed5fc4994f96d0ffec",
            "revCount": 69,
            "type": "tarball",
            "url": "https://api.flakehub.com/f/pinned/edolstra/flake-compat/1.1.0/01948eb7-9cba-704f-bbf3-3fa956735b52/source.tar.gz"
          },
          "original": {
            "type": "tarball",
            "url": "https://flakehub.com/f/edolstra/flake-compat/1.tar.gz"
          }
        },
        "root": {
          "inputs": {
            "flake-compat": "foobar",
            "nested-flake-compat": ["foobar", "flake-compat"]
          }
        }
      },
      "root": "root",
      "version": 7
    }`;
    fs.readLocalFile.mockResolvedValueOnce(flakeLock);
    await expect(extractPackageFile('', 'flake.nix')).resolves.toEqual({
      lockFiles: ['flake.lock'],
      deps: [],
    });
    expect(logger.logger.debug).toHaveBeenCalledExactlyOnceWith(
      {
        flakeLockFile: 'flake.lock',
        flakeInput: {
          locked: {
            rev: 'ff81ac966bb2cae68946d5ed5fc4994f96d0ffec',
            type: 'tarball',
            url: 'https://api.flakehub.com/f/pinned/edolstra/flake-compat/1.1.0/01948eb7-9cba-704f-bbf3-3fa956735b52/source.tar.gz',
          },
          original: {
            type: 'tarball',
            url: 'https://flakehub.com/f/edolstra/flake-compat/1.tar.gz',
          },
        },
      },
      'FlakeHub input is not supported, skipping',
    );
  });

  it('uses the root input name when the lock node name differs', async () => {
    const flakeLock = codeBlock`{
      "nodes": {
        "foobar": {
          "locked": {
            "owner": "edolstra",
            "repo": "flake-compat",
            "rev": "ff81ac966bb2cae68946d5ed5fc4994f96d0ffec",
            "type": "github"
          },
          "original": {
            "owner": "edolstra",
            "repo": "flake-compat",
            "type": "github"
          }
        },
        "root": {
          "inputs": {
            "flake-compat": "foobar"
          }
        }
      },
      "root": "root",
      "version": 7
    }`;
    fs.readLocalFile.mockResolvedValueOnce(flakeLock);
    await expect(extractPackageFile('', 'flake.nix')).resolves.toEqual({
      lockFiles: ['flake.lock'],
      deps: [
        {
          datasource: GitRefsDatasource.id,
          digestPinningUnsupported: true,
          depName: 'flake-compat',
          packageName: 'https://github.com/edolstra/flake-compat',
          sourceUrl: 'https://github.com/edolstra/flake-compat',
        },
      ],
    });
  });

  it('returns empty deps when inputs are indirect or follow another input', async () => {
    const flakeLock = codeBlock`{
      "nodes": {
        "nixpkgs": {
          "locked": {
            "lastModified": 1720031269,
            "narHash": "sha256-rwz8NJZV+387rnWpTYcXaRNvzUSnnF9aHONoJIYmiUQ=",
            "owner": "NixOS",
            "repo": "nixpkgs",
            "rev": "9f4128e00b0ae8ec65918efeba59db998750ead6",
            "type": "github"
          },
          "original": {
            "id": "nixpkgs",
            "type": "indirect"
          }
        },
        "root": {
          "inputs": {
            "home-manager": [
              "nixpkgs"
            ],
            "nixpkgs": "nixpkgs"
          }
        }
      },
      "root": "root",
      "version": 7
    }`;
    fs.readLocalFile.mockResolvedValueOnce(flakeLock);
    await expect(extractPackageFile('', 'flake.nix')).resolves.toEqual({
      lockFiles: ['flake.lock'],
      deps: [],
    });
  });

  describe('Git inputs', () => {
    it('skips local file inputs', async () => {
      const flakeLock = codeBlock`{
        "nodes": {
          "local": {
            "locked": {
              "rev": "be97b37989f11b724197b5f4c7ffd78f12c8c4bf",
              "type": "git",
              "url": "file:///tmp/local-flake"
            },
            "original": {
              "type": "git",
              "url": "file:///tmp/local-flake"
            }
          },
          "root": {
            "inputs": {
              "local": "local"
            }
          }
        },
        "root": "root",
        "version": 7
      }`;
      fs.readLocalFile.mockResolvedValueOnce(flakeLock);

      await expect(extractPackageFile('', 'flake.nix')).resolves.toEqual({
        lockFiles: ['flake.lock'],
        deps: [],
      });
    });

    it('supports input with ref', async () => {
      const flakeNix = codeBlock`{
        inputs = {
          cachix.url = "git+https://github.com/cachix/cachix.git?ref=refs/tags/v1.7.2";
        };
      }`;
      const flakeLock = codeBlock`{
        "nodes": {
          "cachix": {
            "locked": {
              "lastModified": 1709700175,
              "narHash": "sha256-A0/6ZjLmT9qdYzKHmevnEIC7G+GiZ4UCr8v0poRPzds=",
              "ref": "refs/tags/v1.7.2",
              "rev": "be97b37989f11b724197b5f4c7ffd78f12c8c4bf",
              "type": "git",
              "url": "https://github.com/cachix/cachix.git"
            },
            "original": {
              "ref": "refs/tags/v1.7.2",
              "type": "git",
              "url": "https://github.com/cachix/cachix.git"
            }
          },
          "root": {
            "inputs": {
              "cachix": "cachix"
            }
          }
        },
        "root": "root",
        "version": 7
      }`;
      fs.readLocalFile.mockResolvedValueOnce(flakeLock);
      await expect(extractPackageFile(flakeNix, 'flake.nix')).resolves.toEqual({
        lockFiles: ['flake.lock'],
        deps: [
          {
            currentValue: 'v1.7.2',
            datasource: GitRefsDatasource.id,
            digestPinningUnsupported: true,
            depName: 'cachix',
            packageName: 'https://github.com/cachix/cachix.git',
            sourceUrl: 'https://github.com/cachix/cachix',
          },
        ],
      });
    });

    it('uses the declared rev when it differs from the locked rev', async () => {
      const flakeNix = codeBlock`{
        inputs = {
          cachix.url = "git+https://github.com/cachix/cachix.git?rev=be97b37989f11b724197b5f4c7ffd78f12c8c4bf";
        };
      }`;
      const flakeLock = codeBlock`{
        "nodes": {
          "cachix": {
            "locked": {
              "lastModified": 1709700175,
              "narHash": "sha256-A0/6ZjLmT9qdYzKHmevnEIC7G+GiZ4UCr8v0poRPzds=",
              "ref": "refs/heads/master",
              "rev": "4524271976b625a4a605beefd893f270620fd751",
              "type": "git",
              "url": "https://github.com/cachix/cachix.git"
            },
            "original": {
              "rev": "be97b37989f11b724197b5f4c7ffd78f12c8c4bf",
              "type": "git",
              "url": "https://github.com/cachix/cachix.git"
            }
          },
          "root": {
            "inputs": {
              "cachix": "cachix"
            }
          }
        },
        "root": "root",
        "version": 7
      }`;
      fs.readLocalFile.mockResolvedValueOnce(flakeLock);
      await expect(extractPackageFile(flakeNix, 'flake.nix')).resolves.toEqual({
        lockFiles: ['flake.lock'],
        deps: [
          {
            currentDigest: 'be97b37989f11b724197b5f4c7ffd78f12c8c4bf',
            replaceString: 'be97b37989f11b724197b5f4c7ffd78f12c8c4bf',
            datasource: GitRefsDatasource.id,
            depName: 'cachix',
            packageName: 'https://github.com/cachix/cachix.git',
            sourceUrl: 'https://github.com/cachix/cachix',
          },
        ],
      });
    });

    it('supports input with ref and rev', async () => {
      const flakeNix = codeBlock`{
        inputs = {
          cachix.url = "git+ssh://github.com/cachix/cachix.git?ref=refs/tags/v1.7.2&rev=be97b37989f11b724197b5f4c7ffd78f12c8c4bf";
        };
      }`;
      const flakeLock = codeBlock`{
        "nodes": {
          "cachix": {
            "locked": {
              "lastModified": 1709700175,
              "narHash": "sha256-A0/6ZjLmT9qdYzKHmevnEIC7G+GiZ4UCr8v0poRPzds=",
              "ref": "refs/tags/v1.7.2",
              "rev": "be97b37989f11b724197b5f4c7ffd78f12c8c4bf",
              "type": "git",
              "url": "ssh://git@github.com/cachix/cachix.git"
            },
            "original": {
              "ref": "refs/tags/v1.7.2",
              "rev": "be97b37989f11b724197b5f4c7ffd78f12c8c4bf",
              "type": "git",
              "url": "ssh://git@github.com/cachix/cachix.git"
            }
          },
          "root": {
            "inputs": {
              "cachix": "cachix"
            }
          }
        },
        "root": "root",
        "version": 7
      }`;
      fs.readLocalFile.mockResolvedValueOnce(flakeLock);
      await expect(extractPackageFile(flakeNix, 'flake.nix')).resolves.toEqual({
        lockFiles: ['flake.lock'],
        deps: [
          {
            currentDigest: 'be97b37989f11b724197b5f4c7ffd78f12c8c4bf',
            replaceString: 'be97b37989f11b724197b5f4c7ffd78f12c8c4bf',
            currentValue: 'v1.7.2',
            datasource: GitRefsDatasource.id,
            depName: 'cachix',
            packageName: 'git@github.com:cachix/cachix.git',
            sourceUrl: 'https://github.com/cachix/cachix',
          },
        ],
      });
    });

    it('supports locked input', async () => {
      const flakeNix = codeBlock`{
        inputs = {
          cachix.url = "git+https://github.com/cachix/cachix.git";
        };
      }`;
      const flakeLock = codeBlock`{
        "nodes": {
          "cachix": {
            "locked": {
              "lastModified": 1709700175,
              "narHash": "sha256-A0/6ZjLmT9qdYzKHmevnEIC7G+GiZ4UCr8v0poRPzds=",
              "ref": "refs/heads/master",
              "rev": "be97b37989f11b724197b5f4c7ffd78f12c8c4bf",
              "type": "git",
              "url": "https://github.com/cachix/cachix.git"
            },
            "original": {
              "type": "git",
              "url": "https://github.com/cachix/cachix.git"
            }
          },
          "root": {
            "inputs": {
              "cachix": "cachix"
            }
          }
        },
        "root": "root",
        "version": 7
      }`;
      fs.readLocalFile.mockResolvedValueOnce(flakeLock);
      await expect(extractPackageFile(flakeNix, 'flake.nix')).resolves.toEqual({
        lockFiles: ['flake.lock'],
        deps: [
          {
            datasource: GitRefsDatasource.id,
            digestPinningUnsupported: true,
            depName: 'cachix',
            packageName: 'https://github.com/cachix/cachix.git',
            sourceUrl: 'https://github.com/cachix/cachix',
          },
        ],
      });
    });

    it('supports shallow clone', async () => {
      const flakeNix = codeBlock`{
        inputs = {
          nixpkgs-https.url = "git+https://github.com/NixOS/nixpkgs.git?rev=64334fda8d632bec7c80c9bef668ad9633a8dd64&depth=1";
          nixpkgs-ssh.url = "git+ssh://git@github.com/NixOS/nixpkgs.git?rev=64334fda8d632bec7c80c9bef668ad9633a8dd64&depth=1";
        };
      }`;
      const flakeLock = codeBlock`{
        "nodes": {
          "nixpkgs-https": {
            "locked": {
              "lastModified": 1758007619,
              "narHash": "sha256-ADv63t4pEj5zhTAggwzyCbSpQosDtxKy0qg9cB9a1Eo=",
              "ref": "refs/heads/master",
              "rev": "64334fda8d632bec7c80c9bef668ad9633a8dd64",
              "revCount": 862499,
              "type": "git",
              "url": "https://github.com/NixOS/nixpkgs.git?depth=1"
            },
            "original": {
              "rev": "64334fda8d632bec7c80c9bef668ad9633a8dd64",
              "type": "git",
              "url": "https://github.com/NixOS/nixpkgs.git?depth=1"
            }
          },
          "nixpkgs-ssh": {
            "locked": {
              "lastModified": 1758007619,
              "narHash": "sha256-ADv63t4pEj5zhTAggwzyCbSpQosDtxKy0qg9cB9a1Eo=",
              "rev": "64334fda8d632bec7c80c9bef668ad9633a8dd64",
              "revCount": 862499,
              "type": "git",
              "url": "ssh://git@github.com/NixOS/nixpkgs.git?depth=1"
            },
            "original": {
              "rev": "64334fda8d632bec7c80c9bef668ad9633a8dd64",
              "type": "git",
              "url": "ssh://git@github.com/NixOS/nixpkgs.git?depth=1"
            }
          },
          "root": {
            "inputs": {
              "nixpkgs-https": "nixpkgs-https",
              "nixpkgs-ssh": "nixpkgs-ssh"
            }
          }
        },
        "root": "root",
        "version": 7
      }`;
      fs.readLocalFile.mockResolvedValueOnce(flakeLock);
      await expect(extractPackageFile(flakeNix, 'flake.nix')).resolves.toEqual({
        lockFiles: ['flake.lock'],
        deps: [
          {
            currentDigest: '64334fda8d632bec7c80c9bef668ad9633a8dd64',
            replaceString: '64334fda8d632bec7c80c9bef668ad9633a8dd64',
            datasource: GitRefsDatasource.id,
            depName: 'nixpkgs-https',
            packageName: 'https://github.com/NixOS/nixpkgs.git',
            sourceUrl: 'https://github.com/NixOS/nixpkgs',
          },
          {
            currentDigest: '64334fda8d632bec7c80c9bef668ad9633a8dd64',
            replaceString: '64334fda8d632bec7c80c9bef668ad9633a8dd64',
            datasource: GitRefsDatasource.id,
            depName: 'nixpkgs-ssh',
            packageName: 'git@github.com:NixOS/nixpkgs.git',
            sourceUrl: 'https://github.com/NixOS/nixpkgs',
          },
        ],
      });
    });
  });

  describe('GitHub inputs', () => {
    it('supports input with rev', async () => {
      const flakeNix = codeBlock`{
        inputs = {
          flake-parts.url = "github:hercules-ci/flake-parts/4524271976b625a4a605beefd893f270620fd751";
        };
      }`;
      const flakeLock = codeBlock`{
        "nodes": {
          "flake-parts": {
            "locked": {
              "lastModified": 1756770412,
              "narHash": "sha256-+uWLQZccFHwqpGqr2Yt5VsW/PbeJVTn9Dk6SHWhNRPw=",
              "owner": "hercules-ci",
              "repo": "flake-parts",
              "rev": "4524271976b625a4a605beefd893f270620fd751",
              "type": "github"
            },
            "original": {
              "owner": "hercules-ci",
              "repo": "flake-parts",
              "rev": "4524271976b625a4a605beefd893f270620fd751",
              "type": "github"
            }
          },
          "root": {
            "inputs": {
              "flake-parts": "flake-parts"
            }
          }
        },
        "root": "root",
        "version": 7
      }`;
      fs.readLocalFile.mockResolvedValueOnce(flakeLock);
      await expect(extractPackageFile(flakeNix, 'flake.nix')).resolves.toEqual({
        lockFiles: ['flake.lock'],
        deps: [
          {
            currentDigest: '4524271976b625a4a605beefd893f270620fd751',
            replaceString: '4524271976b625a4a605beefd893f270620fd751',
            datasource: GitRefsDatasource.id,
            depName: 'flake-parts',
            packageName: 'https://github.com/hercules-ci/flake-parts',
            sourceUrl: 'https://github.com/hercules-ci/flake-parts',
          },
        ],
      });
    });

    it('supports locked input', async () => {
      const flakeNix = codeBlock`{
        inputs = {
          flake-parts.url = "github:hercules-ci/flake-parts";
        };7
      }`;
      const flakeLock = codeBlock`{
        "nodes": {
          "flake-parts": {
            "locked": {
              "lastModified": 1756770412,
              "narHash": "sha256-+uWLQZccFHwqpGqr2Yt5VsW/PbeJVTn9Dk6SHWhNRPw=",
              "owner": "hercules-ci",
              "repo": "flake-parts",
              "rev": "4524271976b625a4a605beefd893f270620fd751",
              "type": "github"
            },
            "original": {
              "owner": "hercules-ci",
              "repo": "flake-parts",
              "type": "github"
            }
          },
          "root": {
            "inputs": {
              "flake-parts": "flake-parts"
            }
          }
        },
        "root": "root",
        "version": 7
      }`;
      fs.readLocalFile.mockResolvedValueOnce(flakeLock);
      await expect(extractPackageFile(flakeNix, 'flake.nix')).resolves.toEqual({
        lockFiles: ['flake.lock'],
        deps: [
          {
            datasource: GitRefsDatasource.id,
            digestPinningUnsupported: true,
            depName: 'flake-parts',
            packageName: 'https://github.com/hercules-ci/flake-parts',
            sourceUrl: 'https://github.com/hercules-ci/flake-parts',
          },
        ],
      });
    });

    it('supports nixpkgs input with ref', async () => {
      const flakeNix = codeBlock`{
        inputs = {
          flake-utils.url = "github:NixOS/nixpkgs/nixos-unstable";
        };
      }`;
      const flakeLock = codeBlock`{
        "nodes": {
          "nixpkgs": {
            "locked": {
              "lastModified": 1720031269,
              "narHash": "sha256-rwz8NJZV+387rnWpTYcXaRNvzUSnnF9aHONoJIYmiUQ=",
              "owner": "NixOS",
              "repo": "nixpkgs",
              "rev": "9f4128e00b0ae8ec65918efeba59db998750ead6",
              "type": "github"
            },
            "original": {
              "owner": "NixOS",
              "ref": "nixos-unstable",
              "repo": "nixpkgs",
              "type": "github"
            }
          },
          "root": {
            "inputs": {
              "nixpkgs": "nixpkgs"
            }
          }
        },
        "root": "root",
        "version": 7
      }`;
      fs.readLocalFile.mockResolvedValueOnce(flakeLock);
      await expect(extractPackageFile(flakeNix, 'flake.nix')).resolves.toEqual({
        lockFiles: ['flake.lock'],
        deps: [
          {
            currentValue: 'nixos-unstable',
            datasource: GitRefsDatasource.id,
            digestPinningUnsupported: true,
            depName: 'nixpkgs',
            packageName: 'https://github.com/NixOS/nixpkgs',
            sourceUrl: 'https://github.com/NixOS/nixpkgs',
            versioning: nixpkgsVersioning,
          },
        ],
      });
    });

    it('supports locked nixpkgs input', async () => {
      const flakeNix = codeBlock`{
        inputs = {
          flake-utils.url = "github:NixOS/nixpkgs";
        };
      }`;
      const flakeLock = codeBlock`{
        "nodes": {
          "nixpkgs": {
            "locked": {
              "lastModified": 1728650607,
              "narHash": "sha256-0lOnVTzRXzpk5uxbHLm3Ti3tyPAvirAIQDfwEUd8arg=",
              "owner": "NixOS",
              "repo": "nixpkgs",
              "rev": "612ee628421ba2c1abca4c99684862f76cb3b089",
              "type": "github"
            },
            "original": {
              "owner": "NixOS",
              "repo": "nixpkgs",
              "type": "github"
            }
          },
          "root": {
            "inputs": {
              "nixpkgs": "nixpkgs"
            }
          }
        },
        "root": "root",
        "version": 7
      }`;
      fs.readLocalFile.mockResolvedValueOnce(flakeLock);
      await expect(extractPackageFile(flakeNix, 'flake.nix')).resolves.toEqual({
        lockFiles: ['flake.lock'],
        deps: [
          {
            datasource: GitRefsDatasource.id,
            digestPinningUnsupported: true,
            depName: 'nixpkgs',
            packageName: 'https://github.com/NixOS/nixpkgs',
            sourceUrl: 'https://github.com/NixOS/nixpkgs',
            versioning: 'nixpkgs',
          },
        ],
      });
    });
  });

  describe('GitHub Enterprise inputs', () => {
    it('supports ...', async () => {
      const flakeNix = codeBlock`{
        inputs = {
          nixpkgs-extra-pkgs.url = "github:my-org/nixpkgs-extra-pkgs?host=github.corp.example.com";
        };
      }`;
      const flakeLock = codeBlock`{
        "nodes": {
          "nixpkgs-extra-pkgs": {
            "locked": {
              "host": "github.corp.example.com",
              "lastModified": 1728666512,
              "narHash": "sha256-p+l16Zzyl2DXG695yks6KQP7NkjsnEksu5GBvtL1QYg=",
              "owner": "my-org",
              "repo": "nixpkgs-extra-pkgs",
              "rev": "6bf2706348447df6f8b86b1c3e54f87b0afda84f",
              "type": "github"
            },
            "original": {
              "host": "github.corp.example.com",
              "owner": "my-org",
              "repo": "nixpkgs-extra-pkgs",
              "type": "github"
            }
          },
          "root": {
            "inputs": {
              "nixpkgs-extra-pkgs": "nixpkgs-extra-pkgs"
            }
          }
        },
        "root": "root",
        "version": 7
      }`;
      fs.readLocalFile.mockResolvedValueOnce(flakeLock);
      await expect(extractPackageFile(flakeNix, 'flake.nix')).resolves.toEqual({
        lockFiles: ['flake.lock'],
        deps: [
          {
            datasource: GitRefsDatasource.id,
            digestPinningUnsupported: true,
            depName: 'nixpkgs-extra-pkgs',
            packageName:
              'https://github.corp.example.com/my-org/nixpkgs-extra-pkgs',
            sourceUrl:
              'https://github.corp.example.com/my-org/nixpkgs-extra-pkgs',
          },
        ],
      });
    });
  });

  describe('GitLab inputs', () => {
    it('supports locked input', async () => {
      const flakeNix = codeBlock`{
        inputs = {
          home-manager.url = "gitlab:rycee/home-manager";
        };
      }`;
      const flakeLock = codeBlock`{
        "nodes": {
          "home-manager": {
            "locked": {
              "lastModified": 1757385184,
              "narHash": "sha256-LCxtQn9ajvOgGRbQIRUJgfP7clMGGvV1SDW1HcSb0zk=",
              "owner": "rycee",
              "repo": "home-manager",
              "rev": "26993d87fd0d3b14f7667b74ad82235f120d986e",
              "type": "gitlab"
            },
            "original": {
              "owner": "rycee",
              "repo": "home-manager",
              "type": "gitlab"
            }
          },
          "root": {
            "inputs": {
              "home-manager": "home-manager"
            }
          }
        },
        "root": "root",
        "version": 7
      }`;
      fs.readLocalFile.mockResolvedValueOnce(flakeLock);
      await expect(extractPackageFile(flakeNix, 'flake.nix')).resolves.toEqual({
        lockFiles: ['flake.lock'],
        deps: [
          {
            datasource: GitRefsDatasource.id,
            digestPinningUnsupported: true,
            depName: 'home-manager',
            packageName: 'https://gitlab.com/rycee/home-manager',
            sourceUrl: 'https://gitlab.com/rycee/home-manager',
          },
        ],
      });
    });
  });

  describe('SourceHut inputs', () => {
    it('supports locked input', async () => {
      const flakeNix = codeBlock`{
        inputs = {
          firefox-addons.url = "sourcehut:~rycee/nur-expressions?dir=pkgs/firefox-addons";
        };
      }`;
      const flakeLock = codeBlock`{
        "nodes": {
          "firefox-addons": {
            "locked": {
              "dir": "pkgs/firefox-addons",
              "lastModified": 1755702597,
              "narHash": "sha256-Z56emoVLFBhX/WcoXWiXienLX8jHrBExyqQjNd5/r0k=",
              "owner": "~rycee",
              "repo": "nur-expressions",
              "rev": "2dcb371b407ba4009e27a8e8adf88e6f93d40bfb",
              "type": "sourcehut"
            },
            "original": {
              "dir": "pkgs/firefox-addons",
              "owner": "~rycee",
              "repo": "nur-expressions",
              "type": "sourcehut"
            }
          },
          "root": {
            "inputs": {
              "firefox-addons": "firefox-addons"
            }
          }
        },
        "root": "root",
        "version": 7
      }`;
      fs.readLocalFile.mockResolvedValueOnce(flakeLock);
      await expect(extractPackageFile(flakeNix, 'flake.nix')).resolves.toEqual({
        lockFiles: ['flake.lock'],
        deps: [
          {
            datasource: GitRefsDatasource.id,
            digestPinningUnsupported: true,
            depName: 'firefox-addons',
            packageName: 'https://git.sr.ht/~rycee/nur-expressions',
            sourceUrl: 'https://git.sr.ht/~rycee/nur-expressions',
          },
        ],
      });
    });
  });

  describe('Tarball inputs', () => {
    it.each`
      url
      ${undefined}
      ${'https://example.com/downloads/source.tar.gz'}
      ${'https://codeberg.org/owner/example/archive/5487e69da40cbd611ab2cadee0b4637225f7cfae.tar.gz'}
    `('skips tarballs without a supported ref ($url)', async ({ url }) => {
      const flakeLock = {
        nodes: {
          root: { inputs: { source: 'source' } },
          source: {
            locked: { type: 'tarball' },
            original: { type: 'tarball', url },
          },
        },
        root: 'root',
        version: 7,
      };
      fs.readLocalFile.mockResolvedValueOnce(JSON.stringify(flakeLock));

      await expect(extractPackageFile('', 'flake.nix')).resolves.toEqual({
        lockFiles: ['flake.lock'],
        deps: [],
      });
    });

    it('supports locked input', async () => {
      const flakeNix = codeBlock`{
        inputs = {
          lix = {
            url = "https://git.lix.systems/lix-project/lix/archive/main.tar.gz";
            flake = false;
          };
        };
      }`;
      const flakeLock = codeBlock`{
        "nodes": {
          "lix": {
            "flake": false,
            "locked": {
              "lastModified": 1756426754,
              "narHash": "sha256-EVJDo/KjdGtvJKelVPoL92TsPNrqnOJUnaLTIqP+F0o=",
              "rev": "f4bdddf0fdaabc68546cf561c5343b83d95d2466",
              "type": "tarball",
              "url": "https://git.lix.systems/api/v1/repos/lix-project/lix/archive/f4bdddf0fdaabc68546cf561c5343b83d95d2466.tar.gz"
            },
            "original": {
              "type": "tarball",
              "url": "https://git.lix.systems/lix-project/lix/archive/main.tar.gz"
            }
          },
          "root": {
            "inputs": {
              "lix": "lix"
            }
          }
        },
        "root": "root",
        "version": 7
      }`;
      fs.readLocalFile.mockResolvedValueOnce(flakeLock);
      await expect(extractPackageFile(flakeNix, 'flake.nix')).resolves.toEqual({
        lockFiles: ['flake.lock'],
        deps: [
          {
            currentValue: 'main',
            datasource: GitRefsDatasource.id,
            digestPinningUnsupported: true,
            depName: 'lix',
            packageName: 'https://git.lix.systems/lix-project/lix',
          },
        ],
      });
    });

    it.each`
      extension
      ${'xz'}
      ${'zst'}
    `(
      'supports locked nixpkgs input with .tar.$extension',
      async ({ extension }) => {
        const flakeNix = codeBlock`{
          inputs = {
            nixpkgs.url = "https://channels.nixos.org/nixpkgs-unstable/nixexprs.tar.${extension}";
          };
        }`;
        const flakeLock = codeBlock`{
        "nodes": {
          "nixpkgs": {
            "locked": {
              "lastModified": 1756904031,
              "narHash": "sha256-V29Bu1nR6Ayt+uUhf/6L43DSxb66BQ+8E2wH1GHa5IA=",
              "rev": "0e6684e6c5755325f801bda1751a8a4038145d7d",
              "type": "tarball",
              "url": "https://releases.nixos.org/nixos/25.05/nixos-25.05.809350.0e6684e6c575/nixexprs.tar.${extension}"
            },
            "original": {
              "type": "tarball",
              "url": "https://channels.nixos.org/nixpkgs-unstable/nixexprs.tar.${extension}"
            }
          },
          "root": {
            "inputs": {
              "nixpkgs": "nixpkgs"
            }
          }
        },
        "root": "root",
        "version": 7
      }`;
        fs.readLocalFile.mockResolvedValueOnce(flakeLock);
        await expect(
          extractPackageFile(flakeNix, 'flake.nix'),
        ).resolves.toEqual({
          lockFiles: ['flake.lock'],
          deps: [
            {
              currentValue: 'nixpkgs-unstable',
              datasource: GitRefsDatasource.id,
              digestPinningUnsupported: true,
              depName: 'nixpkgs',
              packageName: 'https://github.com/NixOS/nixpkgs',
              versioning: nixpkgsVersioning,
            },
          ],
        });
      },
    );
  });

  it('ignores unknown inputs types', async () => {
    const flakeLock = codeBlock`{
      "nodes": {
        "unknown-flake": {
          "locked": {
            "lastModified": 1727355895,
            "narHash": "sha256-grZIaLgk5GgoDuTt49RTCLBh458H4YJdIAU4B3onXRw=",
            "rev": "c7e39452affcc0f89e023091524e38b3aaf109e9",
            "type": "unknown-type"
          },
          "original": {
            "type": "unknown-type"
          }
        },
        "root": {
          "inputs": {
            "unknown-flake": "unknown-flake"
          }
        }
      },
      "root": "root",
      "version": 7
    }`;
    fs.readLocalFile.mockResolvedValueOnce(flakeLock);
    await expect(extractPackageFile('', 'flake.nix')).resolves.toBeNull();
  });

  it('ignores unsupported file type and still extracts other inputs', async () => {
    const flakeLock = codeBlock`{
      "nodes": {
        "file": {
          "flake": false,
          "locked": {
            "narHash": "sha256-55ZgnQaZD3uRr/Dom05x0K7ui4+Fnb6H30jW5Eu3ZE0=",
            "type": "file",
            "url": "https://raw.githubusercontent.com/NixOS/nixpkgs/a69c58b926f609e5b9c56b25b075d2af9a5b7dc5/README.md"
          },
          "original": {
            "type": "file",
            "url": "https://raw.githubusercontent.com/NixOS/nixpkgs/a69c58b926f609e5b9c56b25b075d2af9a5b7dc5/README.md"
          }
        },
        "nixpkgs": {
          "locked": {
            "lastModified": 1757068644,
            "narHash": "sha256-NOrUtIhTkIIumj1E/Rsv1J37Yi3xGStISEo8tZm3KW4=",
            "owner": "NixOS",
            "repo": "nixpkgs",
            "rev": "8eb28adfa3dc4de28e792e3bf49fcf9007ca8ac9",
            "type": "github"
          },
          "original": {
            "owner": "NixOS",
            "ref": "nixos-unstable",
            "repo": "nixpkgs",
            "type": "github"
          }
        },
        "root": {
          "inputs": {
            "file": "file",
            "nixpkgs": "nixpkgs"
          }
        }
      },
      "root": "root",
      "version": 7
    }`;
    fs.readLocalFile.mockResolvedValueOnce(flakeLock);
    const result = await extractPackageFile('', 'flake.nix');
    expect(result?.deps).toHaveLength(1);
    expect(result?.deps[0].depName).toBe('nixpkgs');
  });
});
