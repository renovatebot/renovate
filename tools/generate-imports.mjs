import fs from 'fs-extra';
import { glob } from 'glob';
import { minimatch } from 'minimatch';
import upath from 'upath';
import { hashFile, hashFromArray } from './utils/hash.mjs';

const newFiles = new Set();

if (!(await fs.pathExists('lib'))) {
  process.exit(0);
}

if (!(await fs.pathExists('data'))) {
  process.exit(0);
}

// imported dynamically, as `lib` is not available in the sparse checkout of the CI `setup` jobs, which is handled by the guards above
const { quickStringify } = await import('../lib/util/stringify.ts');

/**
 *
 * @param {string} file
 * @param {string} code
 */
async function updateFile(file, code) {
  let oldCode = null;
  if (await fs.pathExists(file)) {
    oldCode = await fs.readFile(file, 'utf8');
  }
  if (code !== oldCode) {
    await fs.writeFile(file, code);
  }
  newFiles.add(file);
}

const dataPaths = [
  'data',
  'node_modules/emojibase-data/en/shortcodes/github.json',
];

/**
 *
 * @param {string[]} paths
 * @returns {Promise<string[]>}
 */
async function expandPaths(paths) {
  const expanded = await Promise.all(
    paths.map(async (pathName) => {
      const stat = await fs.stat(pathName);

      if (stat.isFile()) {
        return [pathName];
      }

      if (stat.isDirectory()) {
        const dirents = await fs.readdir(pathName, { withFileTypes: true });
        const dirPaths = dirents
          .filter(
            (dirent) =>
              !(dirent.isFile() && ['.DS_Store'].includes(dirent.name)),
          )
          .map((dirent) => upath.join(pathName, dirent.name));
        return expandPaths(dirPaths);
      }

      return [];
    }),
  );
  return expanded.reduce((x, y) => x.concat(y));
}

/**
 * @param {string} filePath
 * @returns {Promise<string>}
 */
async function getFileHash(filePath) {
  try {
    const hash = await hashFile(filePath, 'sha256');
    return hash;
  } catch {
    throw new Error(`ERROR: Unable to generate hash for ${filePath}`);
  }
}

/**
 *
 * @param {string} managerName
 * @param {boolean} isCustomManager
 * @returns {Promise<string>}
 */
export async function getManagerHash(managerName, isCustomManager) {
  /** @type {string[]} */
  const hashes = [];
  let folderPattern = `lib/modules/manager/${managerName}/**`;
  if (isCustomManager) {
    folderPattern = `lib/modules/manager/custom/${managerName}/**`;
  }

  const files = (await glob(folderPattern)).filter((fileName) =>
    minimatch(fileName, '*.+(snap|spec.ts)', { matchBase: true }),
  );

  // sort files in case glob order changes
  files.sort();

  for (const fileAddr of files) {
    const hash = await getFileHash(fileAddr);
    hashes.push(hash);
  }

  if (hashes.length) {
    return hashFromArray(hashes, 'sha256');
  }

  throw new Error(`Unable to generate hash for manager/${managerName}`);
}

async function generateData() {
  const files = (await expandPaths(dataPaths)).sort();

  const importDataFileType = files.map((x) => `  | '${x}'`).join('\n');

  const contentMapDecl = 'const data = new Map<DataFile, string>();';

  /** @type {string[]} */
  const contentMapAssignments = [];
  for (const file of files) {
    const key = file.replace(/\\/g, '/');

    const rawFileContent = await fs.readFile(file, 'utf8');
    const value = quickStringify(rawFileContent);

    contentMapAssignments.push(`data.set('${key}', ${value});`);
  }

  await updateFile(
    `lib/data-files.generated.ts`,
    [
      `export type DataFile =\n${importDataFileType};`,
      contentMapDecl,
      contentMapAssignments.join('\n'),
      `export default data;\n`,
    ].join('\n\n'),
  );
}

async function generateManagerList() {
  // get managers list
  const managers = (
    await fs.readdir('lib/modules/manager', { withFileTypes: true })
  )
    .filter((file) => file.isDirectory())
    .map((file) => file.name)
    .filter((mgr) => mgr !== 'custom')
    .sort()
    .map((fname) => `"${fname}"`);

  // get custom managers list
  const customManagers = (
    await fs.readdir('lib/modules/manager/custom', { withFileTypes: true })
  )
    .filter((file) => file.isDirectory())
    .map((file) => file.name)
    .sort()
    .map((fname) => `"${fname}"`);

  const content = `
export const AllManagersListLiteral = [${managers.join(',')}] as const;
export type ManagerName = typeof AllManagersListLiteral[number];
export const CustomManagersListLiteral = [${customManagers.join(',')}] as const;
export type CustomManagerName = typeof CustomManagersListLiteral[number];
`;

  await updateFile(`lib/manager-list.generated.ts`, content);
}

async function generateManagerDefaultConfigs() {
  const { default: managers } = await import('../lib/modules/manager/api.ts');
  const { default: customManagers } =
    await import('../lib/modules/manager/custom/api.ts');
  const { getDisplayName } = await import('./docs/utils.ts');

  const allManagers = new Map([
    ...managers.entries(),
    ...customManagers.entries(),
  ]);
  /** @type {Record<string, { displayName: string, defaultConfig: Record<string, unknown> }>} */
  const managerDefaultConfigs = {};
  for (const [name, manager] of allManagers) {
    if (manager.defaultConfig) {
      managerDefaultConfigs[name] = {
        displayName: getDisplayName(name, manager),
        defaultConfig: manager.defaultConfig,
      };
    }
  }

  const content = `
export const managerDefaultConfigs: Record<string, { displayName: string; defaultConfig: Record<string, unknown> }> = ${quickStringify(managerDefaultConfigs, null, 2)};
`;

  await updateFile('lib/manager-default-configs.generated.ts', content);
}

async function generateModulesData() {
  const { getModulesData } = await import('./utils/modules-data.ts');

  await updateFile(
    'lib/config/modules.generated.json',
    `${quickStringify(await getModulesData(), null, 2)}\n`,
  );
}

async function generateVersioningList() {
  const versionings = (
    await fs.readdir('lib/modules/versioning', { withFileTypes: true })
  )
    .filter((file) => file.isDirectory())
    .map((file) => file.name)
    .sort()
    .map((fname) => `"${fname}"`);

  const content = `
export const AllVersioningsListLiteral = [${versionings.join(',')}] as const;
export type VersioningName = typeof AllVersioningsListLiteral[number];
`;

  await updateFile(`lib/versioning-list.generated.ts`, content);
}

async function generateDatasourceList() {
  const datasources = (
    await fs.readdir('lib/modules/datasource', { withFileTypes: true })
  )
    .filter((file) => file.isDirectory() && !file.name.startsWith('__'))
    .map((file) => file.name)
    .sort()
    .map((fname) => `"${fname}"`);

  const content = `
export const AllDatasourcesListLiteral = [${datasources.join(',')}] as const;
export type DatasourceName = typeof AllDatasourcesListLiteral[number];
`;

  await updateFile(`lib/datasource-list.generated.ts`, content);
}

async function generateConfigOptionDefaults() {
  const { getOptions } = await import('../lib/config/options/index.ts');
  const options = getOptions();

  /** @type {Record<'repoConfig' | 'inheritConfig' | 'globalConfig', Record<string, unknown>>} */
  const defaults = { repoConfig: {}, inheritConfig: {}, globalConfig: {} };
  for (const option of options
    .filter((o) => 'default' in o)
    // if the default is null, it means there is no default, so don't include it
    .filter((o) => o.default !== null)
    .sort((a, b) => a.name.localeCompare(b.name))) {
    if (!option.globalOnly) {
      defaults.repoConfig[option.name] = option.default;
      continue;
    }

    defaults.globalConfig[option.name] = option.default;
    if (option.inheritConfigSupport) {
      defaults.inheritConfig[option.name] = option.default;
    }
  }

  const content = `
/**
 * The \`default\`s of the configuration options, keyed by option name, split like the JSON schemas:
 *
 * - \`repoConfig\`: options which are not \`globalOnly\`, including options which are only valid within a parent, such as \`replacementNameTemplate\` in \`packageRules\`
 * - \`inheritConfig\`: \`globalOnly\` options which inherited config can also set
 * - \`globalConfig\`: all \`globalOnly\` options
 */
export const configOptionDefaults = ${quickStringify(defaults, null, 2)} as const;
`;

  await updateFile('lib/config-option-defaults.generated.ts', content);
}

/**
 * The field names a repository can influence and reference from a template,
 * collected from the lists Renovate already maintains:
 *
 * - `validMatchFields` -- what a custom manager extracts straight out of a file in
 *   the repository, so entirely attacker-chosen.
 * - `exposedConfigOptions` -- config options a repository can set in its own
 *   `renovate.json` and reference from a template.
 * - `allowedFields` -- the runtime values exposed to templates, which is where
 *   most dependency metadata (`depName`, `newVersion`, ...) comes from.
 *
 * Written out because the `renovate/no-unquoted-exec-interpolation` lint rule
 * needs them, and runs inside oxlint where importing `lib/` isn't an option.
 * `test/other/validate-templatable-fields.spec.ts` fails if this drifts.
 */
async function generateTemplatableFields() {
  const { validMatchFields } =
    await import('../lib/modules/manager/custom/utils.ts');
  const { allowedFields, exposedConfigOptions } =
    await import('../lib/util/template/index.ts');

  const fields = [
    ...new Set([
      ...validMatchFields,
      ...exposedConfigOptions,
      ...Object.keys(allowedFields),
    ]),
  ].sort();

  const content = [
    '/** Field names a repository can influence and reference from a template. */',
    'export const templatableFields = [',
    ...fields.map((field) => `  '${field}',`),
    '];',
    '',
  ].join('\n');

  await updateFile('tools/lint/rules/templatable-fields.generated.ts', content);
}

async function generateHash() {
  try {
    const hashMap = `export const hashMap = new Map<string, string>();`;
    /** @type {Record<string, string>[]} */
    const hashes = [];
    // get managers list
    const managers = (
      await fs.readdir('lib/modules/manager', { withFileTypes: true })
    )
      .filter((file) => file.isDirectory())
      .map((file) => file.name)
      .filter((mgr) => mgr !== 'custom');

    const customManagers = (
      await fs.readdir('lib/modules/manager/custom', { withFileTypes: true })
    )
      .filter((file) => file.isDirectory())
      .map((file) => file.name);

    for (const manager of managers) {
      const hash = await getManagerHash(manager, false);
      hashes.push({ manager, hash });
    }

    for (const manager of customManagers) {
      const hash = await getManagerHash(manager, true);
      hashes.push({ manager, hash });
    }

    //add manager hashes to hashMap {key->manager, value->hash}
    const hashStrings = hashes.map(
      ({ manager, hash }) => `hashMap.set('${manager}','${hash}');`,
    );

    //write hashMap to fingerprint.generated.ts
    await updateFile(
      'lib/modules/manager/fingerprint.generated.ts',
      [hashMap, hashStrings.join('\n')].join('\n\n'),
    );
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
}

await (async () => {
  try {
    // prevent import cycles when trying to generate config options
    const stubFile = 'lib/config-option-defaults.generated.ts';
    if (!(await fs.pathExists(stubFile))) {
      await fs.writeFile(
        stubFile,
        '\nexport const configOptionDefaults = { repoConfig: {}, inheritConfig: {}, globalConfig: {} };\n',
      );
    }

    // data-files
    await generateData();
    await generateManagerList();
    await generateManagerDefaultConfigs();
    await generateVersioningList();
    await generateDatasourceList();
    await generateModulesData();
    await generateConfigOptionDefaults();
    await generateTemplatableFields();
    await generateHash();
    await Promise.all(
      (await glob('lib/**/*.generated.{ts,json}'))
        .map((f) => upath.join(f))
        .filter((f) => !newFiles.has(f))
        .map(async (file) => {
          await fs.remove(file);
        }),
    );
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();
