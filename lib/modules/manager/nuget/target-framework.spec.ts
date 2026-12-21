import { codeBlock } from 'common-tags';
import upath from 'upath';
import { XmlDocument } from 'xmldoc';
import { Fixtures } from '~test/fixtures.ts';
import { scm } from '~test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import type {
  InternalGlobalConfigOptions,
  RepoGlobalConfig,
} from '../../../config/types.ts';
import * as memCache from '../../../util/cache/memory/index.ts';
import { getTargetFrameworkConstraint } from './target-framework.ts';

vi.mock('fs-extra', async () =>
  (
    await vi.importActual<typeof import('~test/fixtures.ts')>(
      '~test/fixtures.ts',
    )
  ).fsExtra(),
);

const adminConfig: RepoGlobalConfig & InternalGlobalConfigOptions = {
  localDir: upath.resolve('/tmp/repo'),
};

function project(properties: string, references = ''): string {
  return codeBlock`
    <Project Sdk="Microsoft.NET.Sdk">
      <PropertyGroup>
        ${properties}
      </PropertyGroup>
      <ItemGroup>
        ${references}
        <PackageReference Include="Microsoft.AspNetCore.OpenApi" />
      </ItemGroup>
    </Project>
  `;
}

const centralPackages = codeBlock`
  <Project>
    <ItemGroup>
      <PackageVersion Include="Microsoft.AspNetCore.OpenApi" Version="10.0.0" />
    </ItemGroup>
  </Project>
`;

function mockRepo(files: Record<string, string>): void {
  scm.getFileList.mockResolvedValue(Object.keys(files));
  Fixtures.mock(
    Object.fromEntries(
      Object.entries(files).map(([name, content]) => [
        `/tmp/repo/${name}`,
        content,
      ]),
    ),
  );
}

function getConstraint(
  packageFile: string,
  content: string,
): Promise<string | null> {
  return getTargetFrameworkConstraint(packageFile, new XmlDocument(content));
}

describe('modules/manager/nuget/target-framework', () => {
  beforeEach(() => {
    GlobalConfig.set(adminConfig);
    Fixtures.reset();
  });

  afterEach(() => {
    GlobalConfig.reset();
    Fixtures.reset();
    memCache.reset();
  });

  describe('getTargetFrameworkConstraint()', () => {
    it('uses the target framework of the package file itself', async () => {
      const content = project('<TargetFramework>net10.0</TargetFramework>');

      await expect(getConstraint('app.csproj', content)).resolves.toBe('10.0');
      expect(scm.getFileList).not.toHaveBeenCalled();
    });

    it('falls back to the nearest Directory.Build.props of a project', async () => {
      const content = project('<OutputType>Exe</OutputType>');
      mockRepo({
        'Directory.Build.props': project(
          '<TargetFramework>net8.0</TargetFramework>',
        ),
        'src/Directory.Build.props': project(
          '<TargetFramework>net10.0</TargetFramework>',
        ),
        'src/app/app.csproj': content,
      });

      await expect(getConstraint('src/app/app.csproj', content)).resolves.toBe(
        '10.0',
      );
    });

    it('falls back to the Directory.Build.props at the root', async () => {
      const content = project('<OutputType>Exe</OutputType>');
      mockRepo({
        'Directory.Build.props': project(
          '<TargetFramework>net9.0</TargetFramework>',
        ),
        'src/app/app.csproj': content,
      });

      await expect(getConstraint('src/app/app.csproj', content)).resolves.toBe(
        '9.0',
      );
    });

    it('returns null for a project without any target framework', async () => {
      const content = project('<OutputType>Exe</OutputType>');
      mockRepo({ 'app.csproj': content });

      await expect(getConstraint('app.csproj', content)).resolves.toBeNull();
    });

    it('returns null if Directory.Build.props cannot be parsed', async () => {
      const content = project('<OutputType>Exe</OutputType>');
      mockRepo({
        'Directory.Build.props': '',
        'app.csproj': content,
      });

      await expect(getConstraint('app.csproj', content)).resolves.toBeNull();
    });

    it('uses the lowest target framework of the projects using Directory.Packages.props', async () => {
      mockRepo({
        'Directory.Packages.props': centralPackages,
        'src/api/api.csproj': project(
          '<TargetFramework>net10.0</TargetFramework>',
        ),
        'src/lib/lib.csproj': project(
          '<TargetFrameworks>net9.0;net10.0</TargetFrameworks>',
        ),
      });

      await expect(
        getConstraint('Directory.Packages.props', centralPackages),
      ).resolves.toBe('9.0');
    });

    it('uses Directory.Build.props for projects using Directory.Packages.props', async () => {
      mockRepo({
        'Directory.Build.props': project(
          '<TargetFramework>net10.0</TargetFramework>',
        ),
        'Directory.Packages.props': centralPackages,
        'src/api/api.csproj': project('<OutputType>Exe</OutputType>'),
        'src/lib/lib.csproj': project(
          '<TargetFramework>net10.0</TargetFramework>',
        ),
      });

      await expect(
        getConstraint('Directory.Packages.props', centralPackages),
      ).resolves.toBe('10.0');
    });

    it('uses Directory.Build.props for projects using Directory.Packages.props that cannot be parsed', async () => {
      mockRepo({
        'Directory.Build.props': project(
          '<TargetFramework>net10.0</TargetFramework>',
        ),
        'Directory.Packages.props': centralPackages,
        'src/api/api.csproj': '',
      });

      await expect(
        getConstraint('Directory.Packages.props', centralPackages),
      ).resolves.toBe('10.0');
    });

    it('only uses the projects below a nested Packages.props', async () => {
      mockRepo({
        'legacy/legacy.csproj': project(
          '<TargetFramework>net48</TargetFramework>',
        ),
        'src2/other.csproj': project(
          '<TargetFramework>net48</TargetFramework>',
        ),
        'src/Packages.props': centralPackages,
        'src/api/api.csproj': project(
          '<TargetFramework>net10.0</TargetFramework>',
        ),
      });

      await expect(
        getConstraint('src/Packages.props', centralPackages),
      ).resolves.toBe('10.0');
    });

    it('uses the projects using a Directory.Build.props with package references', async () => {
      const content = project(
        '<LangVersion>latest</LangVersion>',
        '<PackageReference Include="Microsoft.Extensions.Logging" Version="10.0.0" />',
      );
      mockRepo({
        'Directory.Build.props': content,
        'src/api/api.csproj': project(
          '<TargetFramework>net10.0</TargetFramework>',
        ),
      });

      await expect(
        getConstraint('Directory.Build.props', content),
      ).resolves.toBe('10.0');
    });

    it('returns null if any project using Directory.Packages.props has no target framework', async () => {
      mockRepo({
        'Directory.Packages.props': centralPackages,
        'src/api/api.csproj': project(
          '<TargetFramework>net10.0</TargetFramework>',
        ),
        'src/lib/lib.csproj': project('<OutputType>Library</OutputType>'),
      });

      await expect(
        getConstraint('Directory.Packages.props', centralPackages),
      ).resolves.toBeNull();
    });

    it('returns null if any project using Directory.Packages.props targets .NET Framework', async () => {
      mockRepo({
        'Directory.Packages.props': centralPackages,
        'src/api/api.csproj': project(
          '<TargetFramework>net10.0</TargetFramework>',
        ),
        'src/legacy/legacy.csproj': project(
          '<TargetFramework>net48</TargetFramework>',
        ),
      });

      await expect(
        getConstraint('Directory.Packages.props', centralPackages),
      ).resolves.toBeNull();
    });

    it('returns null if no project uses Directory.Packages.props', async () => {
      mockRepo({ 'Directory.Packages.props': centralPackages });

      await expect(
        getConstraint('Directory.Packages.props', centralPackages),
      ).resolves.toBeNull();
    });

    it('uses the projects instead of the target framework of a shared props file', async () => {
      const content = project(
        '<TargetFramework>net10.0</TargetFramework>',
        '<PackageReference Include="Microsoft.Extensions.Logging" Version="10.0.0" />',
      );
      mockRepo({
        'Directory.Build.props': content,
        'src/api/api.csproj': project('<OutputType>Exe</OutputType>'),
        'src/lib/lib.csproj': project(
          '<TargetFramework>net8.0</TargetFramework>',
        ),
      });

      await expect(
        getConstraint('Directory.Build.props', content),
      ).resolves.toBe('8.0');
    });

    it('parses each project only once per repository', async () => {
      memCache.init();
      mockRepo({
        'Directory.Packages.props': centralPackages,
        'src/Directory.Packages.props': centralPackages,
        'src/api/api.csproj': project(
          '<TargetFramework>net10.0</TargetFramework>',
        ),
      });
      await expect(
        getConstraint('Directory.Packages.props', centralPackages),
      ).resolves.toBe('10.0');

      Fixtures.mock({
        '/tmp/repo/src/api/api.csproj': project(
          '<TargetFramework>net9.0</TargetFramework>',
        ),
      });

      await expect(
        getConstraint('src/Directory.Packages.props', centralPackages),
      ).resolves.toBe('10.0');
    });

    it('returns null for other .props and .targets files without a target framework', async () => {
      await expect(
        getConstraint('build/common.props', centralPackages),
      ).resolves.toBeNull();
      expect(scm.getFileList).not.toHaveBeenCalled();
    });
  });
});
