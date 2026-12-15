import api from './api.ts';
import {
  setPlatformCapabilities,
  supportsGit,
  supportsHtmlComments,
} from './capabilities.ts';

describe('modules/platform/capabilities', () => {
  it('falls back to the defaults when the platform declares nothing', () => {
    setPlatformCapabilities(undefined);

    expect(supportsGit()).toBeTrue();
    expect(supportsHtmlComments()).toBeFalse();
  });

  it('falls back to the defaults for flags the platform omits', () => {
    setPlatformCapabilities({ htmlComments: true });

    expect(supportsGit()).toBeTrue();
    expect(supportsHtmlComments()).toBeTrue();
  });

  it('uses the declared flags', () => {
    setPlatformCapabilities({ git: false, htmlComments: false });

    expect(supportsGit()).toBeFalse();
    expect(supportsHtmlComments()).toBeFalse();
  });

  describe('declared by the platforms', () => {
    const platforms = [
      { platform: 'azure', git: true, htmlComments: false },
      { platform: 'bitbucket', git: true, htmlComments: false },
      { platform: 'bitbucket-server', git: true, htmlComments: false },
      { platform: 'codecommit', git: true, htmlComments: false },
      { platform: 'forgejo', git: true, htmlComments: true },
      { platform: 'gerrit', git: true, htmlComments: false },
      { platform: 'gitea', git: true, htmlComments: true },
      { platform: 'github', git: true, htmlComments: true },
      { platform: 'gitlab', git: true, htmlComments: true },
      { platform: 'local', git: false, htmlComments: false },
      { platform: 'scm-manager', git: true, htmlComments: false },
    ] as const;

    it('covers every registered platform', () => {
      expect([...api.keys()].sort()).toEqual(platforms.map((p) => p.platform));
    });

    it.each(platforms)('$platform', ({ platform, git, htmlComments }) => {
      setPlatformCapabilities(api.get(platform)?.capabilities);

      expect(supportsGit()).toBe(git);
      expect(supportsHtmlComments()).toBe(htmlComments);
    });
  });
});
