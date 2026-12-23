import { codeBlock } from 'common-tags';
import { logger, partial } from '~test/util.ts';
import { defaultConfig, extractPackageFile } from './index.ts';
import type { JsonataExtractConfig } from './types.ts';

describe('modules/manager/custom/jsonata/index', () => {
  it('has default config', () => {
    expect(defaultConfig).toEqual({
      pinDigests: false,
    });
  });

  it('returns null when content does not match specified file format', async () => {
    const res = await extractPackageFile(
      'not-json',
      'foo-file',
      partial<JsonataExtractConfig>({
        fileFormat: 'json',
      }),
    );
    expect(res).toBeNull();

    expect(logger.logger.debug).toHaveBeenCalledWith(
      expect.anything(),
      'Error while parsing file',
    );
  });

  it('returns null when no content', async () => {
    const res = await extractPackageFile('', 'foo-file', {
      fileFormat: 'json',
      matchStrings: [
        'packages.{ "depName": package, "currentValue": version, "versioning ": versioning }',
      ],
    });
    expect(res).toBeNull();
  });

  it('extracts data when no templates are used', async () => {
    const json = codeBlock`
    {
    "packages": [
      {
        "dep_name": "foo",
        "package_name": "fii",
        "current_value": "1.2.3",
        "current_digest": "1234",
        "data_source": "nuget",
        "versioning": "maven",
        "extract_version": "custom-extract-version",
        "registry_url": "https://registry.npmjs.org",
        "dep_type": "dev"
      }
      ]
    }`;
    const config = {
      fileFormat: 'json',
      matchStrings: [
        codeBlock`
          packages.{
                      "depName": dep_name,
                      "packageName": package_name,
                      "currentValue": current_value,
                      "currentDigest": current_digest,
                      "datasource": data_source,
                      "versioning": versioning,
                      "extractVersion": extract_version,
                      "registryUrl": registry_url,
                      "depType": dep_type
                  }
        `,
      ],
    };
    const res = await extractPackageFile(json, 'unused', config);

    expect(res).toMatchObject({
      ...config,
      deps: [
        {
          depName: 'foo',
          packageName: 'fii',
          currentValue: '1.2.3',
          currentDigest: '1234',
          datasource: 'nuget',
          versioning: 'maven',
          extractVersion: 'custom-extract-version',
          registryUrls: ['https://registry.npmjs.org/'],
          depType: 'dev',
        },
      ],
    });
  });

  it('extracts yaml', async () => {
    const json = codeBlock`
    ---
    packages:
      -
        "dep_name": "foo"
        "package_name": "fii"
        "current_value": "1.2.3"
        "current_digest": "1234"
        "data_source": "nuget"
        "versioning": "maven"
        "extract_version": "custom-extract-version"
        "registry_url": "https://registry.npmjs.org"
        "dep_type": "dev"
    ---
    some: true
    `;
    const config = {
      fileFormat: 'yaml',
      matchStrings: [
        codeBlock`
          packages.{
                      "depName": dep_name,
                      "packageName": package_name,
                      "currentValue": current_value,
                      "currentDigest": current_digest,
                      "datasource": data_source,
                      "versioning": versioning,
                      "extractVersion": extract_version,
                      "registryUrl": registry_url,
                      "depType": dep_type
                  }
        `,
      ],
    };
    const res = await extractPackageFile(json, 'unused', config);

    expect(res).toMatchObject({
      ...config,
      deps: [
        {
          depName: 'foo',
          packageName: 'fii',
          currentValue: '1.2.3',
          currentDigest: '1234',
          datasource: 'nuget',
          versioning: 'maven',
          extractVersion: 'custom-extract-version',
          registryUrls: ['https://registry.npmjs.org/'],
          depType: 'dev',
        },
      ],
    });
  });

  it('applies templates', async () => {
    const json = codeBlock`
    {
    "packages": [
      {
        "dep_name": "foo",
        "package_name": "fii",
        "current_value": "1.2.3",
        "current_digest": "1234",
        "data_source": "nuget",
        "versioning": "maven",
        "extract_version": "custom-extract-version",
        "registry_url": "https://registry.npmjs.org",
        "dep_type": "dev"
      },
      {
      }]
    }`;
    const config = {
      fileFormat: 'json',
      matchStrings: [
        codeBlock`
          packages.{
                      "depName": dep_name,
                      "packageName": package_name,
                      "currentValue": current_value,
                      "currentDigest": current_digest,
                      "datasource": data_source,
                      "versioning": versioning,
                      "extractVersion": extract_version,
                      "registryUrl": registry_url,
                      "depType": dep_type
                  }
        `,
      ],
      depNameTemplate:
        '{{#if depName}}{{depName}}{{else}}default-dep-name{{/if}}',
      packageNameTemplate:
        '{{#if packageName}}{{packageName}}{{else}}default-package-name{{/if}}',
      currentValueTemplate:
        '{{#if currentValue}}{{currentValue}}{{else}}default-current-value{{/if}}',
      currentDigestTemplate:
        '{{#if currentDigest}}{{currentDigest}}{{else}}default-current-digest{{/if}}',
      datasourceTemplate:
        '{{#if datasource}}{{datasource}}{{else}}default-datasource{{/if}}',
      versioningTemplate:
        '{{#if versioning}}{{versioning}}{{else}}default-versioning{{/if}}',
      extractVersionTemplate:
        '{{#if extractVersion}}{{extractVersion}}{{else}}default-extract-version{{/if}}',
      registryUrlTemplate:
        '{{#if registryUrl}}{{registryUrl}}{{else}}https://default.registry.url{{/if}}',
      depTypeTemplate:
        '{{#if depType}}{{depType}}{{else}}default-dep-type{{/if}}',
    };
    const res = await extractPackageFile(json, 'unused', config);

    expect(res).toMatchObject({
      ...config,
      deps: [
        {
          depName: 'foo',
          packageName: 'fii',
          currentValue: '1.2.3',
          currentDigest: '1234',
          datasource: 'nuget',
          versioning: 'maven',
          extractVersion: 'custom-extract-version',
          registryUrls: ['https://registry.npmjs.org/'],
          depType: 'dev',
        },
        {
          depName: 'default-dep-name',
          packageName: 'default-package-name',
          currentValue: 'default-current-value',
          currentDigest: 'default-current-digest',
          datasource: 'default-datasource',
          versioning: 'default-versioning',
          extractVersion: 'default-extract-version',
          registryUrls: ['https://default.registry.url/'],
          depType: 'default-dep-type',
        },
      ],
    });
  });

  it('logs warning if query result does not match schema', async () => {
    const json = codeBlock`
    {
    "packages": [
      {
        "dep_name": "foo",
        "package_name": "fii",
        "current_value": 1,
        "current_digest": "1234",
        "data_source": "nuget",
        "versioning": "maven",
        "extract_version": "custom-extract-version",
        "registry_url": "https://registry.npmjs.org",
        "dep_type": "dev"
      }
     ]
    }`;
    const config = {
      fileFormat: 'json',
      matchStrings: [
        codeBlock`
          packages.{
                      "depName": dep_name,
                      "currentValue": current_value,
                      "datasource": data_source
                  }
        `,
      ],
    };
    const res = await extractPackageFile(json, 'unused', config);

    expect(res).toBeNull();

    expect(logger.logger.warn).toHaveBeenCalledWith(
      expect.anything(),
      'Query results failed schema validation',
    );
  });

  it('returns null if no dependencies found', async () => {
    const config = {
      fileFormat: 'json',
      matchStrings: [
        'packages.{ "depName": package, "currentValue": version, "versioning ": versioning }',
      ],
    };
    const res = await extractPackageFile('{}', 'unused', config);

    expect(logger.logger.debug).toHaveBeenCalledWith(
      {
        packageFile: 'unused',
        jsonataQuery:
          'packages.{ "depName": package, "currentValue": version, "versioning ": versioning }',
      },
      'The jsonata query returned no matches. Possible error, please check your query. Skipping',
    );
    expect(res).toBeNull();
  });

  it('returns null if invalid template', async () => {
    const config = {
      fileFormat: 'json',
      matchStrings: [
        `{"depName": "foo", "currentValue": "1.0.0", "datasource": "npm"}`,
      ],
      versioningTemplate: '{{#if versioning}}{{versioning}}{{else}}semver', // invalid template
    };
    const res = await extractPackageFile('{}', 'unused', config);
    expect(res).toBeNull();

    expect(logger.logger.debug).toHaveBeenCalledWith(
      expect.anything(),
      'Error compiling template for JSONata manager',
    );
  });

  it('extracts and does not apply a registryUrlTemplate if the result is an invalid url', async () => {
    const config = {
      fileFormat: 'json',
      matchStrings: [
        `{"depName": "foo", "currentValue": "1.0.0", "datasource": "npm"}`,
      ],
      registryUrlTemplate: 'this-is-not-a-valid-url-{{depName}}',
    };
    const res = await extractPackageFile('{}', 'unused', config);
    expect(res).not.toBeNull();

    expect(logger.logger.debug).toHaveBeenCalledWith(
      { url: 'this-is-not-a-valid-url-foo' },
      'Invalid JSONata manager registryUrl',
    );
  });

  it('extracts multiple dependencies with multiple matchStrings', async () => {
    const config = {
      fileFormat: 'json',
      matchStrings: [`{"depName": "foo"}`, `{"depName": "bar"}`],
      currentValueTemplate: '1.0.0',
      datasourceTemplate: 'npm',
    };
    const res = await extractPackageFile('{}', 'unused', config);
    expect(res).toMatchObject({
      ...config,
      deps: [
        {
          depName: 'foo',
          currentValue: '1.0.0',
          datasource: 'npm',
        },
        {
          depName: 'bar',
          currentValue: '1.0.0',
          datasource: 'npm',
        },
      ],
    });
  });

  it('marks dependencies without a digest as not pinnable', async () => {
    const json = codeBlock`
      {
        "images": [
          { "name": "amazon/aws-cli", "tag": "latest" },
          { "name": "node", "tag": "22.11.0", "digest": "sha256:abcdef" }
        ]
      }
    `;
    const config = {
      fileFormat: 'json',
      matchStrings: [
        'images.{ "depName": name, "currentValue": tag, "currentDigest": digest }',
      ],
      datasourceTemplate: 'docker',
    };
    const res = await extractPackageFile(json, 'images.json', config);

    expect(res?.deps).toEqual([
      {
        depName: 'amazon/aws-cli',
        currentValue: 'latest',
        datasource: 'docker',
        digestPinningUnsupported: true,
      },
      {
        depName: 'node',
        currentValue: '22.11.0',
        currentDigest: 'sha256:abcdef',
        datasource: 'docker',
      },
    ]);
  });

  it('marks dependencies as not pinnable even when the template writes the digest', async () => {
    const json = codeBlock`
      { "images": [{ "name": "node", "tag": "22.11.0" }] }
    `;
    const config = {
      fileFormat: 'json',
      matchStrings: [
        'images.{ "depName": name, "currentValue": $split(tag, "@")[0], "currentDigest": $split(tag, "@")[1] }',
      ],
      datasourceTemplate: 'docker',
      autoReplaceStringTemplate:
        '{{{newValue}}}{{#if newDigest}}@{{{newDigest}}}{{/if}}',
    };
    const res = await extractPackageFile(json, 'images.json', config);

    expect(res?.deps).toEqual([
      {
        depName: 'node',
        currentValue: '22.11.0',
        datasource: 'docker',
        digestPinningUnsupported: true,
      },
    ]);
  });

  it('replace depName with registryAliases', async () => {
    const config = {
      fileFormat: 'json',
      matchStrings: [`{"depName": "old/bar"}`],
      currentValueTemplate: '1.0.0',
      datasourceTemplate: 'npm',
      registryAliases: {
        old: 'new',
      },
    };
    const res = await extractPackageFile('{}', 'unused', config);
    expect(res?.deps).toEqual([
      {
        depName: 'old/bar',
        packageName: 'new/bar',
        currentValue: '1.0.0',
        datasource: 'npm',
        digestPinningUnsupported: true,
      },
    ]);
  });

  it('replace registryUrl with registryAliases', async () => {
    const config = {
      fileFormat: 'json',
      matchStrings: [`{"depName": "foo"}`],
      currentValueTemplate: '1.0.0',
      datasourceTemplate: 'npm',
      registryUrlTemplate: 'https://old.registry',
      registryAliases: {
        'https://old.registry': 'https://new.registry',
      },
    };
    const res = await extractPackageFile('{}', 'unused', config);
    expect(res?.deps).toEqual([
      {
        depName: 'foo',
        registryUrls: ['https://new.registry/'],
        currentValue: '1.0.0',
        datasource: 'npm',
        digestPinningUnsupported: true,
      },
    ]);
  });

  it('extracts other matchStrings if one finds no match', async () => {
    const config = {
      fileFormat: 'json',
      matchStrings: [`packages.{ "depName": package }`, `{"depName": "bar"}`],
      currentValueTemplate: '1.0.0',
      datasourceTemplate: 'npm',
    };
    const res = await extractPackageFile('{}', 'unused', config);

    expect(logger.logger.debug).toHaveBeenCalledWith(
      {
        packageFile: 'unused',
        jsonataQuery: 'packages.{ "depName": package }',
      },
      'The jsonata query returned no matches. Possible error, please check your query. Skipping',
    );
    expect(res).toMatchObject({
      ...config,
      deps: [
        {
          depName: 'bar',
          currentValue: '1.0.0',
          datasource: 'npm',
        },
      ],
    });
  });

  it('populates manager config and jsonata manager template fields in extract result', async () => {
    const config = {
      fileFormat: 'json',
      matchStrings: [`{"depName": "foo"}`, `{"depName": "bar"}`],
      currentValueTemplate: '1.0.0',
      datasourceTemplate: 'npm',
      autoReplaceStringTemplate: `{{{depName}}}:{{{newValue}}}`,
    };
    const res = await extractPackageFile('{}', 'unused', config);
    expect(res).toMatchObject({
      deps: [
        {
          depName: 'foo',
          currentValue: '1.0.0',
          datasource: 'npm',
        },
        {
          depName: 'bar',
          currentValue: '1.0.0',
          datasource: 'npm',
        },
      ],
      fileFormat: 'json',
      matchStrings: [`{"depName": "foo"}`, `{"depName": "bar"}`],
      currentValueTemplate: '1.0.0',
      datasourceTemplate: 'npm',
      autoReplaceStringTemplate: `{{{depName}}}:{{{newValue}}}`,
    });
  });

  it('extracts toml', async () => {
    const json = codeBlock`
        [[packages]]
        dep_name = "foo"
        package_name = "fii"
        current_value = "1.2.3"
        current_digest = "1234"
        data_source = "nuget"
        versioning = "maven"
        extract_version = "custom-extract-version"
        registry_url = "https://registry.npmjs.org"
        dep_type = "dev"

        some = true
    `;
    const config = {
      fileFormat: 'toml',
      matchStrings: [
        codeBlock`
          packages.{
                      "depName": dep_name,
                      "packageName": package_name,
                      "currentValue": current_value,
                      "currentDigest": current_digest,
                      "datasource": data_source,
                      "versioning": versioning,
                      "extractVersion": extract_version,
                      "registryUrl": registry_url,
                      "depType": dep_type
                  }
        `,
      ],
    };
    const res = await extractPackageFile(json, 'unused', config);

    expect(res).toMatchObject({
      ...config,
      deps: [
        {
          depName: 'foo',
          packageName: 'fii',
          currentValue: '1.2.3',
          currentDigest: '1234',
          datasource: 'nuget',
          versioning: 'maven',
          extractVersion: 'custom-extract-version',
          registryUrls: ['https://registry.npmjs.org/'],
          depType: 'dev',
        },
      ],
    });
  });

  it('extracts other matchStrings if $each finds no match', async () => {
    const yaml = codeBlock`
      public.ecr.aws:
        images-by-semver:
          bitnamicharts/cert-manager: '>=1.5.14'
      `;
    const config = {
      fileFormat: 'yaml',
      matchStrings: [
        '$each(`docker.io`.`images-by-semver`, function($v, $n) { { "depName": $n, "currentValue": $replace($v, ">=", "") } })',
        '$reduce($each(*, function($images, $host){ $each($images.`images-by-semver`, function($v, $n){ { "packageName": $host & "/" & $n, "depName": $n, "currentValue": $replace($v, ">=", "") } })}), $append)',
      ],
      datasourceTemplate: 'docker',
    };
    const res = await extractPackageFile(yaml, 'some.yaml', config);

    expect(res).toEqual({
      datasourceTemplate: 'docker',
      deps: [
        {
          currentValue: '1.5.14',
          datasource: 'docker',
          depName: 'bitnamicharts/cert-manager',
          digestPinningUnsupported: true,
          packageName: 'public.ecr.aws/bitnamicharts/cert-manager',
        },
      ],
      fileFormat: 'yaml',
      matchStrings: [
        '$each(`docker.io`.`images-by-semver`, function($v, $n) { { "depName": $n, "currentValue": $replace($v, ">=", "") } })',
        '$reduce($each(*, function($images, $host){ $each($images.`images-by-semver`, function($v, $n){ { "packageName": $host & "/" & $n, "depName": $n, "currentValue": $replace($v, ">=", "") } })}), $append)',
      ],
    });

    expect(logger.logger.warn).not.toHaveBeenCalled();
  });

  it('continues extraction if a query fails on a non-string version', async () => {
    const yaml = codeBlock`
      broken:
        package: example/broken
        version: 42
      valid:
        package: example/valid
        version: 1.2.3
    `;
    const config = {
      fileFormat: 'yaml',
      matchStrings: [
        'broken.{ "depName": package, "currentValue": $replace(version, ">=", "") }',
        'valid.{ "depName": package, "currentValue": version }',
      ],
      datasourceTemplate: 'docker',
    };

    const res = await extractPackageFile(yaml, 'some.yaml', config);

    expect(res).toEqual({
      ...config,
      deps: [
        {
          depName: 'example/valid',
          currentValue: '1.2.3',
          datasource: 'docker',
        },
      ],
    });
    expect(logger.logger.warn).toHaveBeenCalledWith(
      {
        err: expect.objectContaining({ code: 'T0410' }),
        packageFile: 'some.yaml',
        jsonataQuery: config.matchStrings[0],
      },
      'Error executing jsonata query. Please check your query.',
    );
  });
});
