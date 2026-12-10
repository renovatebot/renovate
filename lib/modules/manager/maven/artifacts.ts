import { isNonEmptyString, isPlainObject } from '@sindresorhus/is';
import { quote } from 'shlex';
import upath from 'upath';
import { GlobalConfig } from '../../../config/global.ts';
import { TEMPORARY_ERROR } from '../../../constants/error-messages.ts';
import { logger } from '../../../logger/index.ts';
import { coerceArray } from '../../../util/array.ts';
import { exec } from '../../../util/exec/index.ts';
import type { ExecOptions } from '../../../util/exec/types.ts';
import {
  privateCacheDir,
  readLocalFile,
  writeLocalFile,
} from '../../../util/fs/index.ts';
import { getFiles, getRepoStatus } from '../../../util/git/index.ts';
import { regEx } from '../../../util/regex.ts';
import { scm } from '../../platform/scm.ts';
import type {
  UpdateArtifact,
  UpdateArtifactsResult,
  Upgrade,
} from '../types.ts';
import { resolveToolConstraint } from '../util.ts';
import { extractPackage, parsePom } from './extract.ts';
import type {
  MavenInterimPackageFile,
  MavenLockfileMetadata,
  MavenProp,
} from './types.ts';

/**
 * Lock files written by https://github.com/chains-project/maven-lockfile, a
 * third-party Maven plugin: Maven itself has no lock file format.
 * The plugin writes one lock file per module, next to the module's pom.xml.
 */
export const MAVEN_LOCKFILE_PLUGIN = 'io.github.chains-project:maven-lockfile';
const LOCK_FILE_NAME = 'lockfile.json';

// The version ends up in `groupId:artifactId:version:goal`, so a `:` or any
// shell metacharacter from a hostile lock file must be rejected, not just quoted.
const safeVersionRegex = regEx(/^[0-9A-Za-z][0-9A-Za-z.+_-]*$/);

type PomReader = (file: string) => Promise<string | null>;

/**
 * Detects a maven-lockfile lock file by content: `lockfile.json` is a generic
 * name, so require `lockFileVersion` and `metaData.config`.
 */
export function parseMavenLockfile(
  content: string | null,
): MavenLockfileMetadata | null {
  if (!content) {
    return null;
  }
  let json: any;
  try {
    json = JSON.parse(content);
  } catch {
    return null;
  }
  const config = json?.metaData?.config;
  if (typeof json?.lockFileVersion !== 'number' || !isPlainObject(config)) {
    return null;
  }
  return {
    lockFileVersion: json.lockFileVersion,
    mavenLockfileVersion: isNonEmptyString(config.mavenLockfileVersion)
      ? config.mavenLockfileVersion
      : undefined,
    hermetic: config.hermetic === true,
  };
}

export function isMavenLockfileAllowed(): boolean {
  const allowlist = GlobalConfig.get('allowedUnsafeExecutions');
  if (!allowlist.includes('mavenLockfile')) {
    logger.once.warn(
      'Found lock files from the third-party maven-lockfile plugin, but `mavenLockfile` is not permitted in allowedUnsafeExecutions',
    );
    return false;
  }
  return true;
}

/**
 * The module POMs a POM lists under `<modules>`, including those in profiles,
 * since which profiles are active cannot be known here. `profile` is the id
 * of the profile listing the module, if any.
 */
function getModulePoms(
  pomFile: string,
  content: string | null,
  files: Set<string>,
): { file: string; profile?: string }[] {
  const project = content ? parsePom(content, pomFile) : null;
  if (!project) {
    return [];
  }
  const profiles = coerceArray(
    project.childNamed('profiles')?.childrenNamed('profile'),
  );
  return [project, ...profiles].flatMap((node) =>
    coerceArray(node.childNamed('modules')?.childrenNamed('module')).map(
      (module) => {
        // Like Maven, treat the path as a POM file only if that file exists;
        // otherwise it is a directory, even if its name ends in `.xml`.
        const path = upath.join(upath.dirname(pomFile), module.val.trim());
        return {
          file: files.has(path) ? path : upath.join(path, 'pom.xml'),
          profile:
            node === project ? undefined : node.valueWithPath('id')?.trim(),
        };
      },
    ),
  );
}

/**
 * Returns the profiles to pass with `-P` when running `generate` in `rootDir`.
 *
 * A normal Maven run skips modules that are only listed inside an inactive
 * profile, so their lock files would not be regenerated. This collects the
 * profiles that lead to a module with a lock file.
 *
 * Returns an empty list when a normal run already reaches every lock file.
 */
export async function getLockFileProfiles(
  rootDir: string,
  fileList: string[],
  readPom: PomReader,
): Promise<string[]> {
  const files = new Set(fileList);
  const needed = new Set<string>();
  const defaults = new Set<string>();
  const queue = [
    { file: upath.join(rootDir, 'pom.xml'), profiles: [] as string[] },
  ];
  const seen = new Set<string>();
  for (const { file, profiles } of queue) {
    if (seen.has(file)) {
      continue;
    }
    seen.add(file);
    if (files.has(upath.join(upath.dirname(file), LOCK_FILE_NAME))) {
      for (const id of profiles) {
        needed.add(id);
      }
    }
    const content = await readPom(file);
    const project = content ? parsePom(content, file) : null;
    for (const profile of coerceArray(
      project?.childNamed('profiles')?.childrenNamed('profile'),
    )) {
      const id = profile.valueWithPath('id')?.trim();
      if (
        id &&
        // The profile is active by default, so a normal Maven run would reach it.
        // But we record it as using -P would deactivate it, skipping its lock files.
        profile.valueWithPath('activation.activeByDefault')?.trim() === 'true'
      ) {
        defaults.add(id);
      }
    }
    for (const module of getModulePoms(file, content, files)) {
      if (files.has(module.file)) {
        queue.push({
          file: module.file,
          profiles: module.profile ? [...profiles, module.profile] : profiles,
        });
      }
    }
  }
  const optIn = [...needed].filter((id) => !defaults.has(id));
  return optIn.length ? [...optIn, ...defaults] : [];
}

/**
 * Whether `mvn` run in `rootDir` builds the module in `moduleDir`, following
 * `<modules>` through every POM in between.
 */
async function aggregates(
  rootDir: string,
  moduleDir: string,
  files: Set<string>,
  readPom: PomReader,
): Promise<boolean> {
  const queue = [upath.join(rootDir, 'pom.xml')];
  const seen = new Set<string>();
  for (const pomFile of queue) {
    if (seen.has(pomFile)) {
      continue;
    }
    seen.add(pomFile);
    const content = await readPom(pomFile);
    for (const { file: modulePom } of getModulePoms(pomFile, content, files)) {
      if (upath.dirname(modulePom) === moduleDir) {
        return true;
      }
      if (files.has(modulePom)) {
        queue.push(modulePom);
      }
    }
  }
  return false;
}

/**
 * The directory to run `generate` in: the topmost ancestor holding a pom.xml
 * and a lock file whose reactor builds the package file's nearest such
 * directory. Running there regenerates every module's lock file, which a
 * parent POM change needs. A project no ancestor aggregates is its own root,
 * since `mvn` in an unrelated ancestor would not touch its lock file.
 */
export async function findReactorRoot(
  packageFileName: string,
  fileList: string[],
  readPom: PomReader,
): Promise<string | null> {
  const files = new Set(fileList);
  const candidates: string[] = [];
  let dir = upath.dirname(packageFileName);
  for (;;) {
    if (
      files.has(upath.join(dir, 'pom.xml')) &&
      files.has(upath.join(dir, LOCK_FILE_NAME))
    ) {
      candidates.push(dir);
    }
    if (dir === '.') {
      break;
    }
    dir = upath.dirname(dir);
  }
  const [nearest, ...ancestors] = candidates;
  if (!nearest) {
    return null;
  }
  for (const ancestor of ancestors.reverse()) {
    if (await aggregates(ancestor, nearest, files, readPom)) {
      return ancestor;
    }
  }
  return nearest;
}

function isLockFileUnder(root: string, fileName: string): boolean {
  if (upath.basename(fileName) !== LOCK_FILE_NAME) {
    return false;
  }
  return root === '.' || fileName.startsWith(`${root}/`);
}

function resolvePlaceholders(
  value: string,
  props: Record<string, MavenProp>,
): string {
  let result = value;
  // Bounded, so a property that refers to itself cannot loop forever.
  for (let i = 0; i < 10 && result.includes('${'); i++) {
    result = result.replace(
      regEx(/\${(?<key>[^}]*)}/g),
      (match, key: string) => props[key.trim()]?.val ?? match,
    );
  }
  return result;
}

/**
 * The maven-lockfile version the root POM declares, under `build/plugins` or
 * `build/pluginManagement`. Declarations are looked up through the parents in
 * the repository, nearest first, the way Maven inherits them. `${...}`
 * placeholders are resolved against properties from the same parents.
 */
export async function getPomPluginVersion(
  rootPom: string,
  fileList: string[],
  readPom: PomReader,
): Promise<string | undefined> {
  const files = new Set(fileList);
  const chain: MavenInterimPackageFile[] = [];
  let file: string | undefined = rootPom;
  while (file && !chain.some((pkg) => pkg.packageFile === file)) {
    const content = await readPom(file);
    const pkg: MavenInterimPackageFile | null = content
      ? extractPackage(content, file, {})
      : null;
    if (!pkg) {
      break;
    }
    chain.push(pkg);
    file = pkg.parent && files.has(pkg.parent) ? pkg.parent : undefined;
  }

  // Nearer POMs override their parents' properties.
  const props: Record<string, MavenProp> = Object.assign(
    {},
    ...chain.map((pkg) => pkg.mavenProps).reverse(),
  );
  for (const pkg of chain) {
    const declared = pkg.deps.find(
      (dep) => dep.depName === MAVEN_LOCKFILE_PLUGIN && dep.depType === 'build',
    );
    if (declared?.currentValue) {
      const version = resolvePlaceholders(declared.currentValue, props);
      if (version.includes('${')) {
        logger.debug(
          { packageFile: pkg.packageFile, version },
          'Cannot resolve the maven-lockfile version declared in the POM',
        );
        return undefined;
      }
      return version;
    }
  }
  return undefined;
}

/**
 * Picks the plugin version that regenerates the lock files, in this order:
 * the version this update bumps maven-lockfile to, the version the POM
 * declares, then the version recorded in the lock file.
 */
export function getPluginVersion(
  updatedDeps: Upgrade[],
  pomVersion: string | undefined,
  recordedVersion: string | undefined,
): string | undefined {
  const bump = updatedDeps.find(
    (dep) => (dep.packageName ?? dep.depName) === MAVEN_LOCKFILE_PLUGIN,
  );
  return bump?.newVersion ?? bump?.newValue ?? pomVersion ?? recordedVersion;
}

export async function updateArtifacts({
  packageFileName,
  updatedDeps,
  newPackageFileContent,
  config,
}: UpdateArtifact): Promise<UpdateArtifactsResult[] | null> {
  logger.debug(`maven.updateArtifacts(${packageFileName})`);

  const fileList = await scm.getFileList();
  // The updated POM is only written to disk right before `mvn` runs.
  function readPom(file: string): Promise<string | null> {
    return file === packageFileName
      ? Promise.resolve(newPackageFileContent)
      : readLocalFile(file, 'utf8');
  }
  const root = await findReactorRoot(packageFileName, fileList, readPom);
  if (!root) {
    logger.debug('No maven-lockfile lock file found - skipping update');
    return null;
  }
  const rootPom = upath.join(root, 'pom.xml');
  const rootLockFile = upath.join(root, LOCK_FILE_NAME);

  if (config.isLockFileMaintenance && packageFileName !== rootPom) {
    logger.trace('Not the root pom.xml - skipping lock file maintenance');
    return null;
  }

  const lockFile = parseMavenLockfile(
    await readLocalFile(rootLockFile, 'utf8'),
  );
  if (!lockFile) {
    logger.debug(
      `${rootLockFile} is not a maven-lockfile lock file - skipping update`,
    );
    return null;
  }

  if (lockFile.hermetic) {
    // Hermetic lock files record artifacts resolved during a real build, which
    // `generate` alone cannot reproduce. Fail loudly instead of dropping them.
    return [
      {
        artifactError: {
          fileName: rootLockFile,
          stderr:
            'Lock files from the third-party maven-lockfile plugin cannot be regenerated in hermetic mode without a full build; update this lock file manually',
        },
      },
    ];
  }

  const pomVersion = await getPomPluginVersion(rootPom, fileList, readPom);
  const version = getPluginVersion(
    updatedDeps,
    pomVersion,
    lockFile.mavenLockfileVersion,
  );
  if (!version) {
    // We do not guess the version to run since that version is not chosen by the user.
    // We simply skip the update and log a warning to the user.
    // The CI will fail eventually since the lockfile is not updated.
    logger.warn(
      { pomFile: rootPom, lockFile: rootLockFile },
      'Cannot tell which maven-lockfile version to run - skipping update',
    );
    return null;
  }
  if (!safeVersionRegex.test(version)) {
    logger.warn(
      { lockFile: rootLockFile, version },
      'Invalid maven-lockfile version - skipping update',
    );
    return null;
  }

  if (!isMavenLockfileAllowed()) {
    return null;
  }

  logger.debug(`Regenerating maven-lockfile lock files with ${version}`);

  try {
    const lockFiles = fileList.filter((file) => isLockFileUnder(root, file));
    const oldLockFileContentMap = await getFiles(lockFiles);

    await writeLocalFile(packageFileName, newPackageFileContent);

    // Private cache: it is wiped between repositories, so artifacts fetched
    // with one repository's credentials never leak into another's build.
    const localRepo = upath.join(privateCacheDir(), 'maven-repository');
    const profiles = await getLockFileProfiles(root, fileList, readPom);
    const cmd = [
      'mvn',
      '--batch-mode',
      '--no-transfer-progress',
      `-Dmaven.repo.local=${localRepo}`,
      ...(profiles.length ? [`-P${profiles.join(',')}`] : []),
      `${MAVEN_LOCKFILE_PLUGIN}:${version}:generate`,
    ]
      .map(quote)
      .join(' ');

    const execOptions: ExecOptions = {
      cwdFile: rootPom,
      docker: {},
      // No defaults from the lock file's `environment`: it records the machine
      // that last ran `generate` (often a CI runner), not what the project
      // needs. Users pin versions via the `constraints` config option.
      toolConstraints: [
        {
          toolName: 'java',
          constraint: await resolveToolConstraint(config, 'java'),
        },
        {
          toolName: 'maven',
          constraint: await resolveToolConstraint(config, 'maven'),
        },
      ],
    };
    await exec(cmd, { ...execOptions, ignoreStdout: true });

    const res: UpdateArtifactsResult[] = [];
    const status = await getRepoStatus();
    for (const modifiedFile of status.modified) {
      if (!isLockFileUnder(root, modifiedFile)) {
        continue;
      }
      const newContent = await readLocalFile(modifiedFile, 'utf8');
      if (oldLockFileContentMap[modifiedFile] !== newContent) {
        res.push({
          file: { type: 'addition', path: modifiedFile, contents: newContent },
        });
      }
    }
    return res.length ? res : null;
  } catch (err) {
    if (err.message === TEMPORARY_ERROR) {
      throw err;
    }
    logger.debug({ err }, 'Error while updating maven-lockfile lock files');
    return [
      {
        artifactError: {
          fileName: packageFileName,
          stderr: err.message,
        },
      },
    ];
  }
}
