import { codeBlock } from 'common-tags';
import { logger } from '~test/util.ts';
import { updateDependency } from './update.ts';

describe('modules/manager/nix/update', () => {
  describe('updateDependency', () => {
    it('returns null if no depName', () => {
      const fileContent = 'test';
      const result = updateDependency({
        fileContent,
        upgrade: {
          currentValue: '1.0.0',
          newValue: '2.0.0',
        },
      });
      expect(result).toBeNull();
      expect(logger.logger.debug).toHaveBeenCalledExactlyOnceWith(
        'No depName provided',
      );
    });

    it('returns the original content if dependency not found', () => {
      const fileContent = codeBlock`
        {
          inputs = {
            nixpkgs.url = "github:NixOS/nixpkgs";
          };
        }
      `;
      const result = updateDependency({
        fileContent,
        upgrade: {
          depName: 'nonexistent',
          currentValue: '1.0.0',
          newValue: '2.0.0',
        },
      });
      expect(result).toBe(fileContent);
      expect(logger.logger.debug).toHaveBeenCalledExactlyOnceWith(
        'Could not find URL for dependency nonexistent',
      );
    });

    it('returns the original content if dependency has invalid URL', () => {
      const fileContent = codeBlock`
        {
          inputs = {
            nixpkgs.url = "derp";
          };
        }
      `;
      const result = updateDependency({
        fileContent,
        upgrade: {
          depName: 'nixpkgs',
        },
      });
      expect(result).toBe(fileContent);
      expect(logger.logger.debug).toHaveBeenCalledExactlyOnceWith(
        'Could not parse URL for dependency nixpkgs: derp',
      );
    });

    it.each`
      currentValue | newValue     | expectedRef
      ${'v1.2.3'}  | ${'v1.3.0'}  | ${'v1.3.0'}
      ${'v1.2'}    | ${'v1.3.0'}  | ${'v1.2.3'}
      ${'v1.2.3'}  | ${undefined} | ${'v1.2.3'}
    `(
      'updates the archive ref from $currentValue to $expectedRef',
      ({ currentValue, newValue, expectedRef }) => {
        const fileContent = codeBlock`
          {
            inputs.source.url = "https://codeberg.org/owner/example/archive/v1.2.3.tar.gz?ref=v1.2.3#download";
          }
        `;

        const result = updateDependency({
          fileContent,
          upgrade: { depName: 'source', currentValue, newValue },
        });

        expect(result).toBe(codeBlock`
          {
            inputs.source.url = "https://codeberg.org/owner/example/archive/${expectedRef}.tar.gz?ref=v1.2.3#download";
          }
        `);
      },
    );

    describe('GitHub sources', () => {
      it('updates branch', () => {
        const fileContent = codeBlock`
          {
            inputs = {
              nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.05";
            };
          }
        `;
        const result = updateDependency({
          fileContent,
          upgrade: {
            depName: 'nixpkgs',
            currentValue: 'nixos-24.05',
            newValue: 'nixos-25.05',
          },
        });
        expect(result).toContain('nixos-25.05');
        expect(result).not.toContain('nixos-24.05');
      });

      it('updates commit', () => {
        const fileContent = codeBlock`
          {
            inputs = {
              nixpkgs.url = "github:NixOS/nixpkgs/af51545ec9a44eadf3fe3547610a5cdd882bc34e";
            };
          }
        `;
        const result = updateDependency({
          fileContent,
          upgrade: {
            depName: 'nixpkgs',
            currentDigest: 'af51545ec9a44eadf3fe3547610a5cdd882bc34e',
            newDigest: '11cb3517b3af6af300dd6c055aeda73c9bf52c48',
          },
        });
        expect(result).toContain('11cb3517b3af6af300dd6c055aeda73c9bf52c48');
        expect(result).not.toContain(
          'af51545ec9a44eadf3fe3547610a5cdd882bc34e',
        );
      });

      it('updates branch ref', () => {
        const fileContent = codeBlock`
          {
            inputs = {
              nixpkgs.url = "github:NixOS/nixpkgs?ref=refs/heads/nixos-24.05";
            };
          }
        `;
        const result = updateDependency({
          fileContent,
          upgrade: {
            depName: 'nixpkgs',
            currentValue: 'nixos-24.05',
            newValue: 'nixos-25.05',
          },
        });
        expect(result).toContain('ref=refs/heads/nixos-25.05');
        expect(result).not.toContain('ref=refs/heads/nixos-24.05');
      });

      it('updates tag ref', () => {
        const fileContent = codeBlock`
          {
            inputs = {
              nixpkgs.url = "github:NixOS/nixpkgs?ref=refs/tags/24.05";
            };
          }
        `;
        const result = updateDependency({
          fileContent,
          upgrade: {
            depName: 'nixpkgs',
            currentValue: '24.05',
            newValue: '25.05',
          },
        });
        expect(result).toContain('ref=refs/tags/25.05');
        expect(result).not.toContain('ref=refs/tags/24.05');
      });

      it('updates rev', () => {
        const fileContent = codeBlock`
          {
            inputs = {
              nixpkgs.url = "github:NixOS/nixpkgs?rev=af51545ec9a44eadf3fe3547610a5cdd882bc34e";
            };
          }
        `;
        const result = updateDependency({
          fileContent,
          upgrade: {
            depName: 'nixpkgs',
            currentDigest: 'af51545ec9a44eadf3fe3547610a5cdd882bc34e',
            newDigest: '11cb3517b3af6af300dd6c055aeda73c9bf52c48',
          },
        });
        expect(result).toContain(
          'rev=11cb3517b3af6af300dd6c055aeda73c9bf52c48',
        );
        expect(result).not.toContain(
          'rev=af51545ec9a44eadf3fe3547610a5cdd882bc34e',
        );
      });
    });

    it.each`
      urlPrefix
      ${'github:owner/repo/'}
      ${'github:owner/repo/refs/heads/'}
      ${'git+https://github.com/owner/repo.git?ref=refs/tags/'}
    `('updates a whole ref once for $urlPrefix', ({ urlPrefix }) => {
      const fileContent = codeBlock`
        {
          inputs.source.url = "${urlPrefix}v1.1";
        }
      `;
      const upgrade = {
        depName: 'source',
        currentValue: 'v1.1',
        newValue: 'v1.10',
      };

      const updatedContent = updateDependency({ fileContent, upgrade });

      expect(updatedContent).toBe(codeBlock`
        {
          inputs.source.url = "${urlPrefix}v1.10";
        }
      `);
      expect(updateDependency({ fileContent: updatedContent!, upgrade })).toBe(
        updatedContent,
      );
    });

    describe('GitLab sources', () => {
      it('updates a path ref', () => {
        const fileContent = codeBlock`
          {
            inputs = {
              home-manager.url = "gitlab:rycee/home-manager/release-24.05";
            };
          }
        `;
        const result = updateDependency({
          fileContent,
          upgrade: {
            depName: 'home-manager',
            currentValue: 'release-24.05',
            newValue: 'release-25.05',
          },
        });

        expect(result).toContain('gitlab:rycee/home-manager/release-25.05');
        expect(result).not.toContain('gitlab:rycee/home-manager/release-24.05');
      });
    });

    describe('SourceHut sources', () => {
      it('updates a path ref', () => {
        const fileContent = codeBlock`
          {
            inputs = {
              firefox-addons.url = "sourcehut:~rycee/nur-expressions/release-24.05";
            };
          }
        `;
        const result = updateDependency({
          fileContent,
          upgrade: {
            depName: 'firefox-addons',
            currentValue: 'release-24.05',
            newValue: 'release-25.05',
          },
        });

        expect(result).toContain(
          'sourcehut:~rycee/nur-expressions/release-25.05',
        );
        expect(result).not.toContain(
          'sourcehut:~rycee/nur-expressions/release-24.05',
        );
      });
    });

    describe('Nix channel sources', () => {
      it.each`
        oldUrl                                                         | newUrl
        ${'https://channels.nixos.org/nixpkgs-24.05/nixexprs.tar.xz'}  | ${'https://channels.nixos.org/nixpkgs-25.05/nixexprs.tar.xz'}
        ${'https://nixos.org/channels/nixpkgs-24.05/nixexprs.tar.zst'} | ${'https://nixos.org/channels/nixpkgs-25.05/nixexprs.tar.zst'}
      `('updates the channel in $oldUrl', ({ oldUrl, newUrl }) => {
        const fileContent = codeBlock`
          {
            inputs = {
              nixpkgs.url = "${oldUrl}";
            };
          }
        `;
        const result = updateDependency({
          fileContent,
          upgrade: {
            depName: 'nixpkgs',
            currentValue: 'nixpkgs-24.05',
            newValue: 'nixpkgs-25.05',
          },
        });

        expect(result).toContain(newUrl);
        expect(result).not.toContain(oldUrl);
      });
    });

    describe('Git sources', () => {
      it('updates branch ref with refs/heads/ prefix', () => {
        const fileContent = codeBlock`
          {
            inputs = {
              mypackage.url = "git+ssh://git@example.com/org/repo?ref=refs/heads/release-1.0";
            };
          }
        `;
        const result = updateDependency({
          fileContent,
          upgrade: {
            depName: 'mypackage',
            currentValue: 'release-1.0',
            newValue: 'release-2.0',
          },
        });
        expect(result).toContain('ref=refs/heads/release-2.0');
        expect(result).not.toContain('ref=refs/heads/release-1.0');
      });

      it('updates branch ref without refs/heads/ prefix', () => {
        const fileContent = codeBlock`
          {
            inputs = {
              mypackage.url = "git+ssh://git@example.com/org/repo?ref=release-1.0";
            };
          }
        `;
        const result = updateDependency({
          fileContent,
          upgrade: {
            depName: 'mypackage',
            currentValue: 'release-1.0',
            newValue: 'release-2.0',
          },
        });
        expect(result).toContain('ref=release-2.0');
        expect(result).not.toContain('ref=release-1.0');
      });

      it('updates tag ref', () => {
        const fileContent = codeBlock`
          {
            inputs = {
              mypackage.url = "git+ssh://git@example.com/org/repo?ref=refs/tags/1.0.0";
            };
          }
        `;
        const result = updateDependency({
          fileContent,
          upgrade: {
            depName: 'mypackage',
            currentValue: '1.0.0',
            newValue: '2.0.0',
          },
        });
        expect(result).toContain('ref=refs/tags/2.0.0');
        expect(result).not.toContain('ref=refs/tags/1.0.0');
      });

      it('updates rev', () => {
        const fileContent = codeBlock`
          {
            inputs = {
              mypackage.url = "git+ssh://git@example.com/org/repo?rev=0da084a03fa90c38c859208c38fae6bbfd7b9144";
            };
          }
        `;
        const result = updateDependency({
          fileContent,
          upgrade: {
            depName: 'mypackage',
            currentDigest: '0da084a03fa90c38c859208c38fae6bbfd7b9144',
            newDigest: '7b6b5d6a5ac69143671c30570f9fa5eaa6318e89',
          },
        });
        expect(result).toContain(
          'rev=7b6b5d6a5ac69143671c30570f9fa5eaa6318e89',
        );
        expect(result).not.toContain(
          'rev=0da084a03fa90c38c859208c38fae6bbfd7b9144',
        );
      });

      it('updates ref and rev', () => {
        const fileContent = codeBlock`
          {
            inputs = {
              foo-bar.url = "git+ssh://git@example.com/foo/bar?ref=refs/tags/2.8.0&rev=73d65dcf7d7af76346b084c775e4df9697372a45";
            };
          }
        `;
        const result = updateDependency({
          fileContent,
          upgrade: {
            depName: 'foo-bar',
            currentValue: '2.8.0',
            newValue: '2.23.0',
            currentDigest: '73d65dcf7d7af76346b084c775e4df9697372a45',
            newDigest: '2d503a1f6dd58a771f0ee3ded286f2f11c49a6f2',
          },
        });
        expect(result).toContain('ref=refs/tags/2.23.0');
        expect(result).toContain(
          'rev=2d503a1f6dd58a771f0ee3ded286f2f11c49a6f2',
        );
        expect(result).not.toContain('ref=refs/tags/2.8.0');
        expect(result).not.toContain(
          'rev=73d65dcf7d7af76346b084c775e4df9697372a45',
        );
      });

      it('leaves rev unchanged when only ref is updated', () => {
        const fileContent = codeBlock`
          {
            inputs = {
              foo-bar.url = "git+ssh://git@example.com/foo/bar?ref=refs/tags/2.8.0&rev=73d65dcf7d7af76346b084c775e4df9697372a45";
            };
          }
        `;
        const result = updateDependency({
          fileContent,
          upgrade: {
            depName: 'foo-bar',
            currentValue: '2.8.0',
            newValue: '2.23.0',
          },
        });

        expect(result).toContain('ref=refs/tags/2.23.0');
        expect(result).toContain(
          'rev=73d65dcf7d7af76346b084c775e4df9697372a45',
        );
      });

      it('preserves the position of a fragment after the query', () => {
        const fileContent = codeBlock`
          {
            inputs = {
              mypackage.url = "git+https://example.com/org/repo?ref=release-1.0#subdir";
            };
          }
        `;
        const result = updateDependency({
          fileContent,
          upgrade: {
            depName: 'mypackage',
            currentValue: 'release-1.0',
            newValue: 'release-2.0',
          },
        });

        expect(result).toContain(
          'git+https://example.com/org/repo?ref=release-2.0#subdir',
        );
        expect(result).not.toContain('#subdir?');
      });
    });

    it('returns the original content when no changes are needed', () => {
      const fileContent = codeBlock`
        {
          inputs = {
            mypackage.url = "git+ssh://git@example.com/org/repo?ref=refs/tags/1.0.0";
          };
        }
      `;
      const result = updateDependency({
        fileContent,
        upgrade: {
          depName: 'mypackage',
          currentValue: '1.0.0',
          newValue: '1.0.0',
        },
      });
      expect(result).toBe(fileContent);
      expect(logger.logger.trace).toHaveBeenNthCalledWith(
        2,
        {
          depName: 'mypackage',
          url: 'git+ssh://git@example.com/org/repo?ref=refs/tags/1.0.0',
        },
        'No changes made to URL',
      );
    });

    it('updates dependencies with attribute set syntax', () => {
      const fileContent = codeBlock`
        {
          inputs = {
            cachix-github-ref-tag = { url = "github:cachix/cachix?ref=refs/tags/v1.7.2"; };
            cachix-githttps-ref-tag = {
              url = "git+https://github.com/cachix/cachix.git?ref=refs/tags/v1.7.2";
            };
          };
        }
      `;
      const result1 = updateDependency({
        fileContent,
        upgrade: {
          depName: 'cachix-github-ref-tag',
          currentValue: 'v1.7.2',
          newValue: 'v1.8.0',
        },
      });
      expect(result1).toContain(
        'cachix-github-ref-tag = { url = "github:cachix/cachix?ref=refs/tags/v1.8.0"',
      );

      const result2 = updateDependency({
        fileContent,
        upgrade: {
          depName: 'cachix-githttps-ref-tag',
          currentValue: 'v1.7.2',
          newValue: 'v1.8.0',
        },
      });
      expect(result2).toContain(
        'url = "git+https://github.com/cachix/cachix.git?ref=refs/tags/v1.8.0"',
      );
    });

    it('updates top-level input declarations', () => {
      const fileContent = codeBlock`
        {
          inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.05";
          inputs.cachix = {
            url = "github:cachix/cachix?ref=refs/tags/v1.7.2";
          };
        }
      `;

      const updatedNixpkgs = updateDependency({
        fileContent,
        upgrade: {
          depName: 'nixpkgs',
          currentValue: 'nixos-24.05',
          newValue: 'nixos-25.05',
        },
      });
      expect(updatedNixpkgs).toContain(
        'inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-25.05"',
      );

      const updatedCachix = updateDependency({
        fileContent,
        upgrade: {
          depName: 'cachix',
          currentValue: 'v1.7.2',
          newValue: 'v1.8.0',
        },
      });
      expect(updatedCachix).toContain(
        'url = "github:cachix/cachix?ref=refs/tags/v1.8.0"',
      );
    });

    it('only replaces a version within the GitHub ref path', () => {
      const fileContent = codeBlock`
        {
          inputs = {
            mypackage.url = "github:release-1.0/repo/release-1.0";
          };
        }
      `;
      const result = updateDependency({
        fileContent,
        upgrade: {
          depName: 'mypackage',
          currentValue: 'release-1.0',
          newValue: 'release-2.0',
        },
      });

      expect(result).toContain('github:release-1.0/repo/release-2.0');
      expect(result).not.toContain('github:release-2.0/repo');
    });

    it('only replaces a version within the ref query parameter', () => {
      const fileContent = codeBlock`
        {
          inputs = {
            mypackage.url = "git+https://example.com/release-1.0/repo?ref=release-1.0";
          };
        }
      `;
      const result = updateDependency({
        fileContent,
        upgrade: {
          depName: 'mypackage',
          currentValue: 'release-1.0',
          newValue: 'release-2.0',
        },
      });

      expect(result).toContain('example.com/release-1.0/repo?ref=release-2.0');
      expect(result).not.toContain('example.com/release-2.0/repo');
    });

    it('updates only the specific matched occurrence when multiple exist', () => {
      const fileContent = codeBlock`
        {
          inputs = {
            nixpkgs-branch.url = "github:NixOS/nixpkgs/nixos-24.05";
            nixpkgs-ref.url = "github:NixOS/nixpkgs?ref=nixos-24.05";
          };
        }
      `;

      const result1 = updateDependency({
        fileContent,
        upgrade: {
          depName: 'nixpkgs-branch',
          currentValue: 'nixos-24.05',
          newValue: 'nixos-24.11',
        },
      });
      expect(result1).toContain(
        'nixpkgs-branch.url = "github:NixOS/nixpkgs/nixos-24.11"',
      );
      expect(result1).toContain(
        'nixpkgs-ref.url = "github:NixOS/nixpkgs?ref=nixos-24.05"',
      );

      const result2 = updateDependency({
        fileContent,
        upgrade: {
          depName: 'nixpkgs-ref',
          currentValue: 'nixos-24.05',
          newValue: 'nixos-24.11',
        },
      });
      expect(result2).toContain(
        'nixpkgs-branch.url = "github:NixOS/nixpkgs/nixos-24.05"',
      );
      expect(result2).toContain(
        'nixpkgs-ref.url = "github:NixOS/nixpkgs?ref=nixos-24.11"',
      );
    });

    it('updates the root input instead of a nested override', () => {
      const fileContent = codeBlock`
        {
          inputs = {
            foo = {
              url = "github:owner/foo";
              inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.05";
            };
            nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.05";
          };
        }
      `;
      const result = updateDependency({
        fileContent,
        upgrade: {
          depName: 'nixpkgs',
          currentValue: 'nixos-24.05',
          newValue: 'nixos-25.05',
        },
      });

      expect(result).toContain(
        'inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.05"',
      );
      expect(result).toContain(
        'nixpkgs.url = "github:NixOS/nixpkgs/nixos-25.05"',
      );
    });

    it('updates a root inputs declaration instead of a depth-2 override', () => {
      const fileContent = codeBlock`
        {
          inputs.foo = {
            url = "github:owner/foo";
            inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.05";
          };
          inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.05";
        }
      `;

      const result = updateDependency({
        fileContent,
        upgrade: {
          depName: 'nixpkgs',
          currentValue: 'nixos-24.05',
          newValue: 'nixos-25.05',
        },
      });

      expect(result).toBe(codeBlock`
        {
          inputs.foo = {
            url = "github:owner/foo";
            inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.05";
          };
          inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-25.05";
        }
      `);
    });

    it('does not update a depth-2 override when the root input is complex', () => {
      const fileContent = codeBlock`
        {
          inputs.foo = {
            url = "github:owner/foo";
            inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.05";
          };
          inputs.nixpkgs = {
            flake = true;
            url = "github:NixOS/nixpkgs/nixos-24.05";
          };
        }
      `;

      const result = updateDependency({
        fileContent,
        upgrade: {
          depName: 'nixpkgs',
          currentValue: 'nixos-24.05',
          newValue: 'nixos-25.05',
        },
      });

      expect(result).toBe(fileContent);
    });

    it('does not update a nested override when the root input is complex', () => {
      const fileContent = codeBlock`
        {
          inputs = {
            foo = {
              url = "github:owner/foo";
              inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.05";
            };
            nixpkgs = {
              flake = true;
              url = "github:NixOS/nixpkgs/nixos-24.05";
            };
          };
        }
      `;
      const result = updateDependency({
        fileContent,
        upgrade: {
          depName: 'nixpkgs',
          currentValue: 'nixos-24.05',
          newValue: 'nixos-25.05',
        },
      });

      expect(result).toBe(fileContent);
    });

    it('does not match complex attribute sets', () => {
      const fileContent = codeBlock`
        {
          inputs = {
            mypackage = {
              inputs.nixpkgs.follows = "nixpkgs";
              url = "github:owner/repo/release-1.0";
            };
          };
        }
      `;
      const result = updateDependency({
        fileContent,
        upgrade: {
          depName: 'mypackage',
          currentValue: 'release-1.0',
          newValue: 'release-2.0',
        },
      });

      expect(result).toBe(fileContent);
    });

    it('returns the original content for unchanged digest-only updates', () => {
      const fileContent = codeBlock`
        {
          inputs = {
            nixpkgs-tar.url = "https://nixos.org/channels/nixpkgs-unstable/nixexprs.tar.xz";
          };
        }
      `;
      const result = updateDependency({
        fileContent,
        upgrade: {
          depName: 'nixpkgs-tar',
          currentValue: 'nixpkgs-unstable',
          newValue: 'nixpkgs-unstable',
          currentDigest: '58dcbf1ec551914c3756c267b8b9c8c86baa1b2f',
          newDigest: '58dcbf1ec551914c3756c267b8b9c8c86baa1b2f',
        },
      });
      expect(result).toBe(fileContent);
      expect(logger.logger.trace).toHaveBeenNthCalledWith(
        2,
        {
          depName: 'nixpkgs-tar',
          url: 'https://nixos.org/channels/nixpkgs-unstable/nixexprs.tar.xz',
        },
        'No changes made to URL',
      );
    });
  });
});
