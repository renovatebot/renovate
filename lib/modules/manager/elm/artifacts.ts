import { logger } from '../../../logger/index.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import { withCache } from '../../../util/cache/package/with-cache.ts';
import { Http } from '../../../util/http/index.ts';
import * as p from '../../../util/promises.ts';
import { joinUrlParts } from '../../../util/url.ts';
import { ElmPackageDatasource } from '../../datasource/elm-package/index.ts';
import { api as elmVersioning } from '../../versioning/elm/index.ts';
import type { UpdateArtifact, UpdateArtifactsResult } from '../types.ts';
import { type ElmApplicationJson, ElmJson, ElmPackageJson } from './schema.ts';

const http = new Http(ElmPackageDatasource.id);

/**
 * Fetches the `elm.json` which was published with a package version.
 */
function getPublishedElmJson(
  name: string,
  version: string,
): Promise<ElmPackageJson> {
  return withCache(
    {
      namespace: `datasource-${ElmPackageDatasource.id}`,
      key: buildCacheKey('elm.json', name, version),
      // published package versions are immutable
      ttlMinutes: 7 * 24 * 60,
      public: true,
    },
    async () => {
      const url = joinUrlParts(
        ElmPackageDatasource.defaultRegistryUrl,
        'packages',
        ...name.split('/').map(encodeURIComponent),
        encodeURIComponent(version),
        'elm.json',
      );
      const { body } = await http.getJson(url, ElmPackageJson);
      return body;
    },
  );
}

/**
 * Merges all dependency sections of an application `elm.json` into one map,
 * like the Elm compiler does before it verifies them.
 */
function collectStatedDependencies(
  elmJson: ElmApplicationJson,
  problems: string[],
): Map<string, string> {
  const sections = [
    elmJson.dependencies.direct,
    elmJson.dependencies.indirect,
    elmJson['test-dependencies'].direct,
    elmJson['test-dependencies'].indirect,
  ];

  const stated = new Map<string, string>();
  for (const section of sections) {
    for (const [name, version] of Object.entries(section)) {
      const existing = stated.get(name);
      if (existing && existing !== version) {
        problems.push(
          `${name} is listed with different versions (${existing} and ${version})`,
        );
      }
      stated.set(name, existing ?? version);
    }
  }
  return stated;
}

/**
 * Checks the constraints of one published package against the stated
 * dependencies of the application.
 */
function checkPackage(
  name: string,
  version: string,
  packageJson: ElmPackageJson,
  elmVersion: string,
  stated: Map<string, string>,
): string[] {
  const problems: string[] = [];

  if (!elmVersioning.matches(elmVersion, packageJson['elm-version'])) {
    problems.push(
      `${name} ${version} requires elm ${packageJson['elm-version']}, but elm ${elmVersion} is used`,
    );
  }

  for (const [depName, constraint] of Object.entries(
    packageJson.dependencies,
  )) {
    const statedVersion = stated.get(depName);
    if (!statedVersion) {
      problems.push(
        `${name} ${version} requires ${depName} ${constraint}, but it is not listed`,
      );
    } else if (!elmVersioning.matches(statedVersion, constraint)) {
      problems.push(
        `${name} ${version} requires ${depName} ${constraint}, but ${statedVersion} is listed`,
      );
    }
  }

  return problems;
}

/**
 * Verifies that the updated application `elm.json` is still consistent with
 * the published `elm.json` of every listed package. Renovate cannot resolve
 * the dependency graph, so an update which needs other dependencies to be
 * added or changed results in an artifact error.
 */
async function verifyApplication(
  elmJson: ElmApplicationJson,
): Promise<string[]> {
  const problems: string[] = [];
  const stated = collectStatedDependencies(elmJson, problems);

  const packageProblems = await p.map(stated, async ([name, version]) => {
    try {
      const packageJson = await getPublishedElmJson(name, version);
      return checkPackage(
        name,
        version,
        packageJson,
        elmJson['elm-version'],
        stated,
      );
    } catch (err) {
      logger.debug(
        { err },
        `Failed to fetch published elm.json of ${name} ${version}`,
      );
      return [`could not fetch the published elm.json of ${name} ${version}`];
    }
  });

  problems.push(...packageProblems.flat());
  return problems;
}

export async function updateArtifacts({
  packageFileName,
  newPackageFileContent,
}: UpdateArtifact): Promise<UpdateArtifactsResult[] | null> {
  const parsed = ElmJson.safeParse(newPackageFileContent);
  if (!parsed.success) {
    logger.debug(
      { packageFileName, err: parsed.error },
      'Failed to parse updated elm.json',
    );
    return [
      {
        artifactError: {
          fileName: packageFileName,
          stderr: 'Failed to parse the updated elm.json',
        },
      },
    ];
  }

  // Packages declare version ranges, which the Elm compiler resolves itself
  if (parsed.data.type === 'package') {
    return null;
  }

  const problems = await verifyApplication(parsed.data);
  if (!problems.length) {
    return null;
  }

  logger.debug(
    `Updated ${packageFileName} has inconsistent dependencies: ${problems.join(', ')}`,
  );
  return [
    {
      artifactError: {
        fileName: packageFileName,
        stderr: [
          'The update requires changes to other dependencies, which Renovate cannot resolve for Elm applications.',
          'Update the dependencies manually, for example with `elm-json install`.',
          '',
          ...problems.map((problem) => `- ${problem}`),
        ].join('\n'),
      },
    },
  ];
}
