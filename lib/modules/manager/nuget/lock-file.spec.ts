import { codeBlock } from 'common-tags';
import upath from 'upath';
import { fs } from '~test/util.ts';
import { getLockFileName } from './lock-file.ts';

vi.mock('../../../util/fs/index.ts');

function propsFile(inner: string, extra = ''): string {
  return `<Project>${extra}<PropertyGroup>${inner}</PropertyGroup></Project>`;
}

const centralProps = propsFile(
  '<NuGetLockFilePath>$(MSBuildThisFileDirectory)/_packageslockfiles/$(MSBuildProjectName).packages.lock.json</NuGetLockFilePath>',
);

const importParentProps = propsFile(
  '',
  `<Import Project="$([MSBuild]::GetPathOfFileAbove('Directory.Build.props', '$(MSBuildThisFileDirectory)../'))" />`,
);

describe('modules/manager/nuget/lock-file', () => {
  describe('getLockFileName', () => {
    let files: Record<string, string>;

    beforeEach(async () => {
      files = {};
      const realFs = await vi.importActual<
        typeof import('../../../util/fs/index.ts')
      >('../../../util/fs/index.ts');
      fs.getParentDir.mockImplementation(realFs.getParentDir);
      fs.getSiblingFileName.mockImplementation(realFs.getSiblingFileName);
      fs.readLocalFile.mockImplementation((name: string) =>
        Promise.resolve(files[name] ?? null),
      );
      fs.findLocalSiblingOrParent.mockImplementation((existing, name) => {
        let dir = existing;
        while (dir !== '') {
          dir = realFs.getParentDir(dir);
          const candidate = upath.join(dir, name);
          if (candidate in files) {
            return Promise.resolve(candidate);
          }
        }
        return Promise.resolve(null);
      });
    });

    it('uses the default location next to the project', async () => {
      files['src/A/A.csproj'] = '<Project />';
      await expect(getLockFileName('src/A/A.csproj')).resolves.toBe(
        'src/A/packages.lock.json',
      );
    });

    it('uses the default location without Directory.Build.props', async () => {
      await expect(getLockFileName('A.csproj')).resolves.toBe(
        'packages.lock.json',
      );
    });

    it('uses the default location when Directory.Build.props has no NuGetLockFilePath', async () => {
      files['Directory.Build.props'] = propsFile(
        '<LangVersion>12</LangVersion>',
      );
      await expect(getLockFileName('src/A/A.csproj')).resolves.toBe(
        'src/A/packages.lock.json',
      );
    });

    it('uses the default location when Directory.Build.props is not parseable', async () => {
      files['Directory.Build.props'] = 'not xml';
      await expect(getLockFileName('A.csproj')).resolves.toBe(
        'packages.lock.json',
      );
    });

    it('resolves MSBuildThisFileDirectory and MSBuildProjectName from a root props file', async () => {
      files['Directory.Build.props'] = centralProps;
      await expect(
        getLockFileName('src/ProjectA/ProjectA.csproj'),
      ).resolves.toBe('_packageslockfiles/ProjectA.packages.lock.json');
    });

    it('gives each project sharing the central directory its own lock file', async () => {
      files['Directory.Build.props'] = centralProps;
      await expect(
        getLockFileName('src/ProjectB/ProjectB.csproj'),
      ).resolves.toBe('_packageslockfiles/ProjectB.packages.lock.json');
      await expect(getLockFileName('ProjectC.fsproj')).resolves.toBe(
        '_packageslockfiles/ProjectC.packages.lock.json',
      );
    });

    it('resolves MSBuildThisFileDirectory relative to a props file in a subdirectory', async () => {
      files['backend/Directory.Build.props'] = centralProps;
      await expect(
        getLockFileName('backend/src/deep/nested/X/X.csproj'),
      ).resolves.toBe('backend/_packageslockfiles/X.packages.lock.json');
      await expect(getLockFileName('other/Y/Y.csproj')).resolves.toBe(
        'other/Y/packages.lock.json',
      );
    });

    it('resolves relative paths and backslashes against the project directory', async () => {
      files['Directory.Build.props'] = propsFile(
        '<NuGetLockFilePath>..\\locks\\$(MSBuildProjectFile).json</NuGetLockFilePath>',
      );
      await expect(getLockFileName('src/A/A.csproj')).resolves.toBe(
        'src/locks/A.csproj.json',
      );
    });

    it('resolves MSBuildProjectDirectory', async () => {
      files['Directory.Build.props'] = propsFile(
        '<NuGetLockFilePath>$(MSBuildProjectDirectory)/lock.json</NuGetLockFilePath>',
      );
      await expect(getLockFileName('src/A/A.csproj')).resolves.toBe(
        'src/A/lock.json',
      );
    });

    it('falls back to the default when the path is the repository root', async () => {
      files['Directory.Build.props'] = propsFile(
        '<NuGetLockFilePath>$(MSBuildProjectDirectory)</NuGetLockFilePath>',
      );
      await expect(getLockFileName('A.csproj')).resolves.toBe(
        'packages.lock.json',
      );
    });

    it('prefers the property of the project file over Directory.Build.props', async () => {
      files['Directory.Build.props'] = centralProps;
      files['A.csproj'] = propsFile(
        '<NuGetLockFilePath>own.lock.json</NuGetLockFilePath>',
      );
      await expect(getLockFileName('A.csproj')).resolves.toBe('own.lock.json');
    });

    it('uses the closest Directory.Build.props only', async () => {
      files['Directory.Build.props'] = centralProps;
      files['src/Directory.Build.props'] = propsFile(
        '<LangVersion>12</LangVersion>',
      );
      await expect(getLockFileName('src/A/A.csproj')).resolves.toBe(
        'src/A/packages.lock.json',
      );
    });

    it('follows an import of the parent Directory.Build.props', async () => {
      files['Directory.Build.props'] = centralProps;
      files['src/Directory.Build.props'] = importParentProps;
      await expect(getLockFileName('src/A/A.csproj')).resolves.toBe(
        '_packageslockfiles/A.packages.lock.json',
      );
    });

    it('stops at the root when the parent import has no parent file', async () => {
      files['Directory.Build.props'] = importParentProps;
      await expect(getLockFileName('A.csproj')).resolves.toBe(
        'packages.lock.json',
      );
    });

    it('stops when the parent import finds no further file', async () => {
      files['src/Directory.Build.props'] = importParentProps;
      await expect(getLockFileName('src/A/A.csproj')).resolves.toBe(
        'src/A/packages.lock.json',
      );
    });

    it('ignores conditional definitions and uses the last unconditional one', async () => {
      files['Directory.Build.props'] = codeBlock`
        <Project>
          <PropertyGroup Condition="'$(CI)' == 'true'"><NuGetLockFilePath>ci.json</NuGetLockFilePath></PropertyGroup>
          <PropertyGroup>
            <NuGetLockFilePath Condition="'$(X)' == 'y'">x.json</NuGetLockFilePath>
            <NuGetLockFilePath>first.json</NuGetLockFilePath>
            <NuGetLockFilePath>last.json</NuGetLockFilePath>
          </PropertyGroup>
        </Project>
      `;
      await expect(getLockFileName('A.csproj')).resolves.toBe('last.json');
    });

    it('compares the property name case-insensitively', async () => {
      files['Directory.Build.props'] = propsFile(
        '<NugetLockFilePath>x.json</NugetLockFilePath>',
      );
      await expect(getLockFileName('A.csproj')).resolves.toBe('x.json');
    });

    it('uses the default when the project file resets the property', async () => {
      files['Directory.Build.props'] = centralProps;
      files['src/A/A.csproj'] = propsFile('<NuGetLockFilePath />');
      await expect(getLockFileName('src/A/A.csproj')).resolves.toBe(
        'src/A/packages.lock.json',
      );
    });

    it('uses the default when a nested Directory.Build.props resets the property', async () => {
      files['Directory.Build.props'] = centralProps;
      files['src/Directory.Build.props'] = codeBlock`
        <Project>
          <Import Project="$([MSBuild]::GetPathOfFileAbove('Directory.Build.props', '$(MSBuildThisFileDirectory)../'))" />
          <PropertyGroup><NuGetLockFilePath></NuGetLockFilePath></PropertyGroup>
        </Project>
      `;
      await expect(getLockFileName('src/A/A.csproj')).resolves.toBe(
        'src/A/packages.lock.json',
      );
    });

    it('prefers the parent value when the parent is imported after the definition', async () => {
      files['Directory.Build.props'] = centralProps;
      files['src/Directory.Build.props'] = codeBlock`
        <Project>
          <PropertyGroup><NuGetLockFilePath>own.json</NuGetLockFilePath></PropertyGroup>
          <Import Project="$([MSBuild]::GetPathOfFileAbove('Directory.Build.props', '$(MSBuildThisFileDirectory)../'))" />
        </Project>
      `;
      await expect(getLockFileName('src/A/A.csproj')).resolves.toBe(
        '_packageslockfiles/A.packages.lock.json',
      );
    });

    it('prefers the own value when the parent is imported before the definition', async () => {
      files['Directory.Build.props'] = centralProps;
      files['src/Directory.Build.props'] = codeBlock`
        <Project>
          <Import Project="$([MSBuild]::GetPathOfFileAbove('Directory.Build.props', '$(MSBuildThisFileDirectory)../'))" />
          <PropertyGroup><NuGetLockFilePath>own.json</NuGetLockFilePath></PropertyGroup>
        </Project>
      `;
      await expect(getLockFileName('src/A/A.csproj')).resolves.toBe(
        'src/A/own.json',
      );
    });

    it('uses the own value when the imported parent does not define the property', async () => {
      files['Directory.Build.props'] = propsFile(
        '<LangVersion>12</LangVersion>',
      );
      files['src/Directory.Build.props'] = codeBlock`
        <Project>
          <PropertyGroup><NuGetLockFilePath>own.json</NuGetLockFilePath></PropertyGroup>
          <Import Project="$([MSBuild]::GetPathOfFileAbove('Directory.Build.props', '$(MSBuildThisFileDirectory)../'))" />
        </Project>
      `;
      await expect(getLockFileName('src/A/A.csproj')).resolves.toBe(
        'src/A/own.json',
      );
    });

    it.each([
      [
        'MSBuildThisFile',
        `<Import Project="$([MSBuild]::GetPathOfFileAbove('$(MSBuildThisFile)', '$(MSBuildThisFileDirectory)../'))" />`,
      ],
      [
        'an ImportGroup',
        `<ImportGroup><Import Project="$([MSBuild]::GetPathOfFileAbove('Directory.Build.props', '$(MSBuildThisFileDirectory)../'))" /></ImportGroup>`,
      ],
      [
        'an Exists condition',
        `<Import Project="$([MSBuild]::GetPathOfFileAbove('Directory.Build.props', '$(MSBuildThisFileDirectory)../'))" Condition="Exists('$([MSBuild]::GetPathOfFileAbove(&apos;Directory.Build.props&apos;, &apos;$(MSBuildThisFileDirectory)../&apos;))')" />`,
      ],
      [
        'a not-empty condition',
        `<Import Project="$([MSBuild]::GetPathOfFileAbove('Directory.Build.props', '$(MSBuildThisFileDirectory)../'))" Condition="'' != $([MSBuild]::GetPathOfFileAbove('Directory.Build.props', '$(MSBuildThisFileDirectory)../'))" />`,
      ],
      [
        'an ImportGroup with an Exists condition',
        `<ImportGroup Condition="Exists('../Directory.Build.props')"><Import Project="$([MSBuild]::GetPathOfFileAbove('Directory.Build.props', '$(MSBuildThisFileDirectory)../'))" /></ImportGroup>`,
      ],
    ])('follows a parent import using %s', async (_, importXml) => {
      files['Directory.Build.props'] = centralProps;
      files['src/Directory.Build.props'] = `<Project>${importXml}</Project>`;
      await expect(getLockFileName('src/A/A.csproj')).resolves.toBe(
        '_packageslockfiles/A.packages.lock.json',
      );
    });

    it.each([
      [
        'a conditional import',
        `<Import Project="$([MSBuild]::GetPathOfFileAbove('Directory.Build.props', '$(MSBuildThisFileDirectory)../'))" Condition="'$(UseRootProps)' == 'true'" />`,
      ],
      [
        'an import with a combined condition',
        `<Import Project="$([MSBuild]::GetPathOfFileAbove('Directory.Build.props', '$(MSBuildThisFileDirectory)../'))" Condition="Exists('../Directory.Build.props') and '$(UseRootProps)' == 'true'" />`,
      ],
      [
        'a conditional ImportGroup',
        `<ImportGroup Condition="'$(UseRootProps)' == 'true'"><Import Project="$([MSBuild]::GetPathOfFileAbove('Directory.Build.props', '$(MSBuildThisFileDirectory)../'))" /></ImportGroup>`,
      ],
      ['an unrelated import', '<Import Project="Other.props" />'],
    ])('does not follow %s', async (_, importXml) => {
      files['Directory.Build.props'] = centralProps;
      files['src/Directory.Build.props'] = `<Project>${importXml}</Project>`;
      await expect(getLockFileName('src/A/A.csproj')).resolves.toBe(
        'src/A/packages.lock.json',
      );
    });

    it.each([
      ['unknown property', '$(Unknown)/x.json'],
      ['outside of the repository', '$(MSBuildThisFileDirectory)/../../x.json'],
      ['root directory', '$(MSBuildThisFileDirectory)'],
      ['drive letter path', 'C:\\locks\\x.json'],
      ['relative path outside of the repository', '..\\..\\..\\x.json'],
      ['parent of the repository', '..\\..\\..'],
      ['absolute path', '/var/locks/x.json'],
      ['UNC path', '\\\\server\\share\\x.json'],
    ])('falls back to the default for %s', async (_, value) => {
      files['Directory.Build.props'] = propsFile(
        `<NuGetLockFilePath>${value}</NuGetLockFilePath>`,
      );
      await expect(getLockFileName('src/A/A.csproj')).resolves.toBe(
        'src/A/packages.lock.json',
      );
    });
  });
});
