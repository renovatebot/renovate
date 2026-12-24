import { codeBlock } from 'common-tags';
import { Fixtures } from '~test/fixtures.ts';
import { fs } from '~test/util.ts';
import { getConfig } from '../../../../config/defaults.ts';
import { GlobalConfig } from '../../../../config/global.ts';
import { WORKER_FILE_UPDATE_FAILED } from '../../../../constants/error-messages.ts';
import { extractPackageFile as extractGemspec } from '../../../../modules/manager/gemspec/index.ts';
import { extractPackageFile as extractGithubActionsPackageFile } from '../../../../modules/manager/github-actions/index.ts';
import { extractPackageFile } from '../../../../modules/manager/html/index.ts';
import { extractPackageFile as extractManagerPackageFile } from '../../../../modules/manager/index.ts';
import { extractPackageFile as extractMisePackageFile } from '../../../../modules/manager/mise/index.ts';
import { extractPackageFile as extractPep621PackageFile } from '../../../../modules/manager/pep621/index.ts';
import { extractPackageFile as extractRenovateConfigPackageFile } from '../../../../modules/manager/renovate-config/index.ts';
import { api as rubyVersioning } from '../../../../modules/versioning/ruby/index.ts';
import type { BranchUpgradeConfig } from '../../../types.ts';
import { normalizeDepNames } from '../../extract/manager-files.ts';
import { hasVulnerabilityAlertsRules } from '../../extract/vulnerability-alerts.ts';
import { flattenUpdates } from '../../updates/flatten.ts';
import {
  checkBranchDepsMatchBaseDeps,
  confirmIfDepUpdated,
  doAutoReplace,
} from './auto-replace.ts';

const sampleHtml = Fixtures.get(
  'sample.html',
  `../../../../modules/manager/html`,
);

vi.mock('../../../../util/fs/index.ts');
vi.mock('../../../../util/git/semantic.ts');

describe('workers/repository/update/branch/auto-replace', () => {
  describe('doAutoReplace', () => {
    let reuseExistingBranch: boolean;
    let upgrade: BranchUpgradeConfig;

    beforeAll(() => {
      GlobalConfig.set({
        localDir: '/temp',
      });
    });

    beforeEach(() => {
      // TODO: fix types (#22198)
      upgrade = getConfig() as BranchUpgradeConfig;
      upgrade.packageFile = 'test';
      upgrade.manager = 'html';
      reuseExistingBranch = false;
    });

    describe('overrideDepName', () => {
      beforeEach(() => {
        upgrade.manager = 'docker-compose';
        upgrade.packageFile = 'compose.yaml';
        upgrade.registryAliases = {
          '${HARBOR_URL}/dockerhub': 'docker.io',
        };
        upgrade.depIndex = 0;
        upgrade.newValue = '24';
      });

      async function applyOverride(content: string): Promise<void> {
        const config = getConfig();
        config.semanticCommits = 'disabled';
        config.registryAliases = upgrade.registryAliases;
        config.packageRules = [
          {
            matchDatasources: ['docker'],
            overrideDepName: 'node',
            replacementName: upgrade.newName,
          },
        ];
        const extracted = (await extractManagerPackageFile(
          upgrade.manager,
          content,
          upgrade.packageFile!,
          config,
        ))!;
        for (const dep of extracted.deps) {
          normalizeDepNames(dep);
          dep.updates = [];
        }
        extracted.deps[upgrade.depIndex!].updates = [
          {
            newValue: upgrade.newValue,
            newName: upgrade.newName,
            updateType: upgrade.newName ? 'replacement' : 'major',
          },
        ];
        [upgrade] = await flattenUpdates(config, {
          [upgrade.manager]: [
            { ...extracted, packageFile: upgrade.packageFile! },
          ],
        });
      }

      it.each([
        {
          description: 'Docker Compose',
          manager: 'docker-compose',
          packageFile: 'compose.yaml',
          content: codeBlock`
            services:
              node:
                image: \${HARBOR_URL}/dockerhub/library/node:22
          `,
        },
        {
          description: 'GitLab CI',
          manager: 'gitlabci',
          packageFile: '.gitlab-ci.yml',
          content: 'image: ${HARBOR_URL}/dockerhub/library/node:22',
        },
        {
          description: 'structured Helm values',
          manager: 'helm-values',
          packageFile: 'values.yaml',
          content: codeBlock`
            image:
              registry: \${HARBOR_URL}/dockerhub
              repository: library/node
              tag: "22"
          `,
        },
        {
          description: 'Helm values with a combined repository',
          manager: 'helm-values',
          packageFile: 'values.yaml',
          content: codeBlock`
            image:
              repository: \${HARBOR_URL}/dockerhub/library/node
              tag: "22"
          `,
        },
        {
          description: 'Dockerfile',
          manager: 'dockerfile',
          packageFile: 'Dockerfile',
          content: 'FROM ${HARBOR_URL}/dockerhub/library/node:22',
        },
        {
          description: 'Dockerfile ARG',
          manager: 'dockerfile',
          packageFile: 'Dockerfile',
          content: codeBlock`
            ARG NODE_VERSION=22
            FROM \${HARBOR_URL}/dockerhub/library/node:\${NODE_VERSION}
          `,
        },
      ])(
        'updates $description without changing an aliased mirror reference',
        async ({ manager, packageFile, content }) => {
          upgrade.manager = manager;
          upgrade.packageFile = packageFile;
          await applyOverride(content);

          const result = await doAutoReplace(upgrade, content, false);

          expect(upgrade.depName).toBe('node');
          expect(upgrade.packageName).toBe('docker.io/library/node');
          expect(upgrade.depNameSanitized).toBe('node');
          expect(upgrade.packageRules).toBeUndefined();
          expect(result).toBe(content.replace('22', '24'));
        },
      );

      it('preserves the source name in a Dockerfile replacement template', async () => {
        const content = 'FROM registry.example.com/library/node:22';
        upgrade.manager = 'dockerfile';
        upgrade.packageFile = 'Dockerfile';
        await applyOverride(content);

        const result = await doAutoReplace(upgrade, content, false);

        expect(upgrade.depName).toBe('node');
        expect(upgrade.packageName).toBe('registry.example.com/library/node');
        expect(result).toBe('FROM registry.example.com/library/node:24');
      });

      it('reuses an existing branch with the overridden display name', async () => {
        const content = codeBlock`
          services:
            node:
              image: \${HARBOR_URL}/dockerhub/library/node:22
        `;
        await applyOverride(content);
        const updatedContent = content.replace(':22', ':24');

        const result = await doAutoReplace(upgrade, updatedContent, true);

        expect(result).toBe(updatedContent);
      });

      it('updates the dependency at depIndex when display names collide', async () => {
        const content = codeBlock`
          services:
            first:
              image: node:22
            node:
              image: \${HARBOR_URL}/dockerhub/library/node:22
        `;
        upgrade.depIndex = 1;
        await applyOverride(content);

        const result = await doAutoReplace(upgrade, content, false);

        expect(upgrade.depIndex).toBe(1);
        expect(upgrade.baseDeps![0].depName).toBe(upgrade.depName);
        expect(result).toBe(
          content.replace('library/node:22', 'library/node:24'),
        );
      });

      it.each`
        replacementName
        ${'ghcr.io/nodejs/node'}
        ${'node'}
      `(
        'honors replacementName=$replacementName',
        async ({ replacementName }) => {
          const content = codeBlock`
            services:
              node:
                image: \${HARBOR_URL}/dockerhub/library/node:22
          `;
          upgrade.newName = replacementName;
          await applyOverride(content);

          const result = await doAutoReplace(upgrade, content, false);

          expect(result).toBe(
            content.replace(
              '${HARBOR_URL}/dockerhub/library/node:22',
              `${replacementName}:24`,
            ),
          );
        },
      );

      it('rejects a tag update that did not write the replacement name', async () => {
        const content = codeBlock`
          services:
            node:
              image: \${HARBOR_URL}/dockerhub/library/node:22
        `;
        upgrade.newName = 'ghcr.io/nodejs/node';
        await applyOverride(content);

        const result = await confirmIfDepUpdated(
          upgrade,
          content.replace(':22', ':24'),
        );

        expect(result).toBeFalse();
      });

      it('rejects another source image with the overridden display name', async () => {
        const content = codeBlock`
          services:
            node:
              image: \${HARBOR_URL}/dockerhub/library/node:22
        `;
        await applyOverride(content);

        const result = await confirmIfDepUpdated(
          upgrade,
          content.replace('${HARBOR_URL}/dockerhub/library/node:22', 'node:24'),
        );

        expect(result).toBeFalse();
      });
    });

    it('rebases if the deps list has changed', async () => {
      upgrade.baseDeps = extractPackageFile(sampleHtml)?.deps;
      reuseExistingBranch = true;
      const res = await doAutoReplace(
        upgrade,
        'existing content',
        reuseExistingBranch,
      );
      expect(res).toBeNull();
    });

    it('rebases if the deps to update has changed', async () => {
      upgrade.baseDeps = extractPackageFile(sampleHtml)?.deps;
      upgrade.baseDeps![0].currentValue = '1.0.0';
      reuseExistingBranch = true;
      const res = await doAutoReplace(upgrade, sampleHtml, reuseExistingBranch);
      expect(res).toBeNull();
    });

    // for coverage
    it('uses depName or packageName', async () => {
      upgrade.baseDeps = [
        {
          datasource: 'cdnjs',
          packageName: 'react-router/react-router-test.min.js',
          currentValue: '4.2.1',
          replaceString:
            '<script src=" https://cdnjs.cloudflare.com/ajax/libs/react-router/4.3.1/react-router.min.js">',
        },
        {
          datasource: 'cdnjs',
          depName: 'react-router-test',
          currentValue: '4.1.1',
          replaceString:
            '<script src=" https://cdnjs.cloudflare.com/ajax/libs/react-router/4.3.1/react-router.min.js">',
        },
      ];
      reuseExistingBranch = true;
      const res = await doAutoReplace(upgrade, sampleHtml, reuseExistingBranch);
      expect(res).toBeNull();
    });

    it('updates version only', async () => {
      const script =
        '<script src="https://cdnjs.cloudflare.com/ajax/libs/reactstrap/7.1.0/reactstrap.min.js">';
      const src = `     ${script}   `;
      upgrade.baseDeps = extractPackageFile(src)?.deps;
      upgrade.depName = 'reactstrap';
      upgrade.packageName = 'reactstrap/7.1.0/reactstrap.min.js';
      upgrade.currentValue = '7.1.0';
      upgrade.newValue = '7.1.1';
      upgrade.newDigest = 'some-digest';
      upgrade.depIndex = 0;
      const res = await doAutoReplace(upgrade, src, reuseExistingBranch);
      expect(res).toEqual(src.replace('7.1.0', '7.1.1'));
    });

    it('handles a double attempt', async () => {
      const script =
        '<script src="https://cdnjs.cloudflare.com/ajax/libs/reactstrap/7.1.0/reactstrap.min.js">';
      const src = `     ${script}  ${script} `;
      upgrade.baseDeps = extractPackageFile(src)?.deps;
      upgrade.depName = 'reactstrap';
      upgrade.packageName = 'reactstrap/7.1.0/reactstrap.min.js';
      upgrade.currentValue = '7.1.0';
      upgrade.newValue = '7.1.1';
      upgrade.depIndex = 1;
      const res = await doAutoReplace(upgrade, src, reuseExistingBranch);
      expect(res).toBe(`     ${script}  ${script.replace('7.1.0', '7.1.1')} `);
    });

    it('handles already updated', async () => {
      const script =
        '<script src="https://cdnjs.cloudflare.com/ajax/libs/reactstrap/7.1.0/reactstrap.min.js">';
      const src = `     ${script}   `;
      upgrade.baseDeps = extractPackageFile(src)?.deps;
      upgrade.depName = 'reactstrap';
      upgrade.packageName = 'reactstrap/7.1.0/reactstrap.min.js';
      upgrade.currentValue = '7.1.0';
      upgrade.newValue = '7.1.1';
      upgrade.depIndex = 0;
      upgrade.replaceString = script;
      reuseExistingBranch = true;
      const srcAlreadyUpdated = src.replace('7.1.0', '7.1.1');
      const res = await doAutoReplace(
        upgrade,
        srcAlreadyUpdated,
        reuseExistingBranch,
      );
      expect(res).toEqual(srcAlreadyUpdated);
    });

    it('handles no work', async () => {
      const script =
        '<script src="https://cdnjs.cloudflare.com/ajax/libs/reactstrap/7.1.0/reactstrap.min.js">';
      const src = `     ${script}   `;
      upgrade.baseDeps = extractPackageFile(src)?.deps;
      upgrade.depName = 'reactstrap';
      upgrade.packageName = 'reactstrap/7.1.0/reactstrap.min.js';
      upgrade.currentValue = '7.0.9';
      upgrade.newValue = '7.1.0';
      upgrade.depIndex = 0;
      upgrade.replaceString = script;
      reuseExistingBranch = false;
      const res = await doAutoReplace(upgrade, src, reuseExistingBranch, false);
      expect(res).toEqual(src);
    });

    it('updates when not first update and dep is not yet updated', async () => {
      const script =
        '<script src="https://cdnjs.cloudflare.com/ajax/libs/reactstrap/7.1.0/reactstrap.min.js">';
      const src = `     ${script}   `;
      upgrade.baseDeps = extractPackageFile(src)?.deps;
      upgrade.depName = 'reactstrap';
      upgrade.packageName = 'reactstrap/7.1.0/reactstrap.min.js';
      upgrade.currentValue = '7.1.0';
      upgrade.newValue = '7.1.1';
      upgrade.depIndex = 0;
      upgrade.replaceString = script;
      reuseExistingBranch = false;
      const res = await doAutoReplace(upgrade, src, reuseExistingBranch, false);
      expect(res).toBe(`     ${script.replace('7.1.0', '7.1.1')}   `);
    });

    it('returns existing content if replaceString mismatch', async () => {
      const script =
        '<script src="https://cdnjs.cloudflare.com/ajax/libs/reactstrap/7.1.0/reactstrap.min.js">';
      const src = `     ${script}   `;
      upgrade.baseDeps = extractPackageFile(src)?.deps;
      upgrade.depName = 'reactstrap';
      upgrade.packageName = 'reactstrap/7.1.0/reactstrap.min.js';
      upgrade.currentValue = '7.1.0';
      upgrade.newValue = '7.1.1';
      upgrade.depIndex = 0;
      upgrade.replaceString = script;
      const res = await doAutoReplace(
        upgrade,
        'wrong source',
        reuseExistingBranch,
      );
      expect(res).toBe('wrong source');
    });

    it('updates version and integrity', async () => {
      const script =
        '<script src="https://cdnjs.cloudflare.com/ajax/libs/KaTeX/0.10.0/katex.min.js" integrity="sha384-K3vbOmF2BtaVai+Qk37uypf7VrgBubhQreNQe9aGsz9lB63dIFiQVlJbr92dw2Lx" crossorigin="anonymous">';
      upgrade.baseDeps = extractPackageFile(script)?.deps;
      upgrade.depName = 'KaTeX';
      upgrade.packageName = 'KaTeX/0.10.0/katex.min.js';
      upgrade.currentValue = '0.10.0';
      upgrade.currentDigest =
        'sha384-K3vbOmF2BtaVai+Qk37uypf7VrgBubhQreNQe9aGsz9lB63dIFiQVlJbr92dw2Lx';
      upgrade.newValue = '0.11.1';
      upgrade.newDigest = 'sha256-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      upgrade.depIndex = 0;
      upgrade.replaceString = script;
      const res = await doAutoReplace(upgrade, script, reuseExistingBranch);
      expect(res).toBe(
        `<script src="https://cdnjs.cloudflare.com/ajax/libs/KaTeX/0.11.1/katex.min.js" integrity="sha256-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" crossorigin="anonymous">`,
      );
    });

    it('updates with autoReplaceNewString', async () => {
      const dockerfile =
        'FROM node:8.11.3-alpine@sha256:d743b4141b02fcfb8beb68f92b4cd164f60ee457bf2d053f36785bf86de16b0d AS node';
      upgrade.manager = 'dockerfile';
      upgrade.depName = 'node';
      upgrade.packageName = 'node';
      upgrade.currentValue = '8.11.3-alpine';
      upgrade.newValue = '8.11.4-alpine';
      upgrade.currentDigest =
        'sha256:d743b4141b02fcfb8beb68f92b4cd164f60ee457bf2d053f36785bf86de16b0d';
      upgrade.newDigest = 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      upgrade.depIndex = 0;
      upgrade.replaceString =
        'node:8.11.3-alpine@sha256:d743b4141b02fcfb8beb68f92b4cd164f60ee457bf2d053f36785bf86de16b0d';
      upgrade.autoReplaceStringTemplate =
        '{{depName}}{{#if newValue}}:{{newValue}}{{/if}}{{#if newDigest}}@{{newDigest}}{{/if}}';
      const res = await doAutoReplace(upgrade, dockerfile, reuseExistingBranch);
      expect(res).toBe(
        `FROM node:8.11.4-alpine@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa AS node`,
      );
    });

    it('succeeds when using autoReplaceStringTemplate to update depName when using regex', async () => {
      const yml =
        "- project: 'pipeline-fragments/docker-test'\n" +
        'ref: 3-0-0\n' +
        "file: 'ci-include-docker-test-base.yml'\n" +
        "- project: 'pipeline-fragments/docker-lint'\n" +
        'ref: 2-4-0\n' +
        "file: 'ci-include-docker-lint-base.yml'";
      upgrade.manager = 'regex';
      upgrade.depName = 'pipeline-solutions/gitlab/fragments/docker-lint';
      upgrade.currentValue = '2-4-0';
      upgrade.newValue = '2-4-1';
      upgrade.depIndex = 0;
      upgrade.replaceString = "'pipeline-fragments/docker-lint'\nref: 2-4-0";
      upgrade.packageFile = '.gitlab-ci.yml';
      upgrade.autoReplaceStringTemplate =
        "'{{{depName}}}'\nref: {{{newValue}}}";
      upgrade.datasourceTemplate = 'docker';
      upgrade.matchStringsStrategy = 'combination';

      // If the new "name" is not added to the matchStrings, the regex matcher fails to extract from `newContent` as
      // there's nothing defined in there anymore that it can match
      upgrade.matchStrings = [
        '[\'"]?(?<depName>pipeline-fragments\\/docker-lint)[\'"]?\\s*ref:\\s[\'"]?(?<currentValue>[\\d-]*)[\'"]?',
        '[\'"]?(?<depName>pipeline-solutions\\/gitlab\\/fragments\\/docker-lint)[\'"]?\\s*ref:\\s[\'"]?(?<currentValue>[\\d-]*)[\'"]?',
      ];
      const res = await doAutoReplace(upgrade, yml, reuseExistingBranch);
      expect(res).toBe(
        "- project: 'pipeline-fragments/docker-test'\n" +
          'ref: 3-0-0\n' +
          "file: 'ci-include-docker-test-base.yml'\n" +
          "- project: 'pipeline-solutions/gitlab/fragments/docker-lint'\n" +
          'ref: 2-4-1\n' +
          "file: 'ci-include-docker-lint-base.yml'",
      );
    });

    it('fails with oldversion in depName', async () => {
      const yml =
        'image: "1111111111.dkr.ecr.us-east-1.amazonaws.com/my-repository:1"\n\n';
      upgrade.manager = 'regex';
      upgrade.depName =
        '1111111111.dkr.ecr.us-east-1.amazonaws.com/my-repository';
      upgrade.currentValue = '1';
      upgrade.newValue = '42';
      upgrade.depIndex = 0;
      upgrade.replaceString =
        'image: "1111111111.dkr.ecr.us-east-1.amazonaws.com/my-repository:1"\n\n';
      upgrade.packageFile = 'k8s/base/defaults.yaml';
      upgrade.matchStrings = [
        'image:\\s*\\\'?\\"?(?<depName>[^:]+):(?<currentValue>[^\\s\\\'\\"]+)\\\'?\\"?\\s*',
      ];
      upgrade.datasourceTemplate = 'docker';
      const res = doAutoReplace(upgrade, yml, reuseExistingBranch);
      await expect(res).rejects.toThrow(WORKER_FILE_UPDATE_FAILED);
    });

    it('updates digest when only digest changes and no replaceString is set', async () => {
      const dockerfile = codeBlock`
        FROM java:11@sha256-1234 as build
      `;
      upgrade.manager = 'dockerfile';
      upgrade.pinDigests = true;
      upgrade.depName = 'java';
      upgrade.currentValue = '11';
      upgrade.currentDigest = 'sha256-1234';
      upgrade.depIndex = 0;
      upgrade.newName = 'java';
      upgrade.newValue = '11';
      upgrade.newDigest = 'sha256-5678';
      upgrade.packageFile = 'Dockerfile';
      const res = await doAutoReplace(upgrade, dockerfile, reuseExistingBranch);
      expect(res).toBe('FROM java:11@sha256-5678 as build');
    });

    it('updates with docker replacement', async () => {
      const dockerfile = 'FROM bitnami/redis:6.0.8';
      upgrade.manager = 'dockerfile';
      upgrade.updateType = 'replacement';
      upgrade.depName = 'bitnami/redis';
      upgrade.newName = 'mcr.microsoft.com/oss/bitnami/redis';
      upgrade.replaceString = 'bitnami/redis:6.0.8';
      upgrade.packageFile = 'Dockerfile';
      upgrade.depIndex = 0;
      upgrade.currentValue = '6.0.8';
      const res = await doAutoReplace(upgrade, dockerfile, reuseExistingBranch);
      expect(res).toBe(dockerfile.replace(upgrade.depName, upgrade.newName));
    });

    it('handles already replaced', async () => {
      const dockerfile = 'FROM library/ubuntu:20.04';
      upgrade.manager = 'dockerfile';
      upgrade.updateType = 'replacement';
      upgrade.depName = 'library/alpine';
      upgrade.newName = 'library/ubuntu';
      upgrade.packageFile = 'Dockerfile';
      const res = await doAutoReplace(upgrade, dockerfile, reuseExistingBranch);
      expect(res).toBe(dockerfile);
    });

    it('handles replacement with depName===newName when replaceString exists', async () => {
      const yml =
        'image: "1111111111.dkr.ecr.us-east-1.amazonaws.com/my-repository:1"\n\n';
      upgrade.manager = 'regex';
      upgrade.updateType = 'replacement';
      upgrade.depName =
        '1111111111.dkr.ecr.us-east-1.amazonaws.com/my-repository';
      upgrade.currentValue = '1';
      upgrade.newName =
        '1111111111.dkr.ecr.us-east-1.amazonaws.com/my-repository';
      upgrade.depIndex = 0;
      upgrade.replaceString =
        'image: "1111111111.dkr.ecr.us-east-1.amazonaws.com/my-repository:1"\n\n';
      upgrade.packageFile = 'k8s/base/defaults.yaml';
      upgrade.matchStrings = [
        'image:\\s*\\\'?\\"?(?<depName>[^:]+):(?<currentValue>[^\\s\\\'\\"]+)\\\'?\\"?\\s*',
      ];
      upgrade.datasourceTemplate = 'docker';
      const res = await doAutoReplace(upgrade, yml, reuseExistingBranch);
      expect(res).toBe(yml);
    });

    it('updates with terraform replacement', async () => {
      const hcl = codeBlock`
        module "foo" {
          source = "github.com/hashicorp/example?ref=v1.0.0"
        }
      `;
      upgrade.manager = 'terraform';
      upgrade.updateType = 'replacement';
      upgrade.depName = 'github.com/hashicorp/example';
      upgrade.newName = 'github.com/hashicorp/new-example';
      upgrade.currentValue = 'v1.0.0';
      upgrade.depIndex = 0;
      upgrade.packageFile = 'modules.tf';
      const res = await doAutoReplace(upgrade, hcl, reuseExistingBranch);
      expect(res).toBe(hcl.replace(upgrade.depName, upgrade.newName));
    });

    it('updates with ansible replacement', async () => {
      const yml = codeBlock`
        - name: Container present
          docker_container:
            name: mycontainer
            state: present
            image: ubuntu:14.04
            command: sleep infinity
      `;
      upgrade.manager = 'ansible';
      upgrade.depName = 'ubuntu';
      upgrade.currentValue = '14.04';
      upgrade.replaceString = 'ubuntu:14.04';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'alpine';
      upgrade.newValue = '3.16';
      upgrade.packageFile = 'tasks/main.yaml';
      const res = await doAutoReplace(upgrade, yml, reuseExistingBranch);
      expect(res).toBe(
        yml
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with ansible-galaxy roles replacement', async () => {
      const yml = codeBlock`
        roles
          - name: geerlingguy.java
            version: 1.9.6
      `;
      upgrade.manager = 'ansible-galaxy';
      upgrade.depName = 'geerlingguy.java';
      upgrade.currentValue = '1.9.6';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'cloudalchemy.node_exporter';
      upgrade.newValue = '1.0.0';
      upgrade.packageFile = 'requirements.yaml';
      const res = await doAutoReplace(upgrade, yml, reuseExistingBranch);
      expect(res).toBe(
        yml
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with azure-pipeline image replacement', async () => {
      const yml = codeBlock`
        resources:
          containers:
            - container: linux
              image: ubuntu:16.04
      `;
      upgrade.manager = 'azure-pipelines';
      upgrade.depName = 'ubuntu';
      upgrade.currentValue = '16.04';
      upgrade.replaceString = 'ubuntu:16.04';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'alpine';
      upgrade.newValue = '3.16';
      upgrade.packageFile = 'azure-pipeline.yml';
      const res = await doAutoReplace(upgrade, yml, reuseExistingBranch);
      expect(res).toBe(
        yml
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with batect image replacement', async () => {
      const yml = codeBlock`
        containers:
          my-container:
            image: ubuntu:16.04
      `;
      upgrade.manager = 'batect';
      upgrade.depName = 'ubuntu';
      upgrade.currentValue = '16.04';
      upgrade.replaceString = 'ubuntu:16.04';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'alpine';
      upgrade.newValue = '3.16';
      upgrade.packageFile = 'batect.yml';
      const res = await doAutoReplace(upgrade, yml, reuseExistingBranch);
      expect(res).toBe(
        yml
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with bitbucket-pipelines image replacement', async () => {
      const yml = 'image: ubuntu:16.04\n';
      upgrade.manager = 'bitbucket-pipelines';
      upgrade.depName = 'ubuntu';
      upgrade.currentValue = '16.04';
      upgrade.replaceString = 'ubuntu:16.04';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'alpine';
      upgrade.newValue = '3.16';
      upgrade.packageFile = 'bitbucket-pipelines.yml';
      const res = await doAutoReplace(upgrade, yml, reuseExistingBranch);
      expect(res).toBe(
        yml
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with buildkite plugin replacement', async () => {
      const yml = codeBlock`
        steps:
          - command: test.sh
            plugins:
              - docker-compose#v3.10.0:
      `;
      upgrade.manager = 'buildkite';
      upgrade.depName = 'docker-compose';
      upgrade.currentValue = 'v3.10.0';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'buildpipe';
      upgrade.newValue = 'v0.10.1';
      upgrade.packageFile = 'buildkite.yml';
      const res = await doAutoReplace(upgrade, yml, reuseExistingBranch);
      expect(res).toBe(
        yml
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with bundler gem replacement', async () => {
      const gemfile = codeBlock`
        source 'https://rubygems.org'

        gem 'rails', '~>7.0'
      `;
      upgrade.manager = 'bundler';
      upgrade.depName = 'rails';
      upgrade.currentValue = "'~>7.0'";
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'rack';
      upgrade.newValue = "'~>2.2'";
      upgrade.packageFile = 'Gemfile';
      const res = await doAutoReplace(upgrade, gemfile, reuseExistingBranch);
      expect(res).toBe(
        gemfile
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with bundler gem replacement for compound constraints', async () => {
      const gemfile = codeBlock`
        source 'https://rubygems.org'

        gem 'activesupport', '~> 4.2', '!= 4.2.5'
      `;
      upgrade.manager = 'bundler';
      upgrade.depName = 'activesupport';
      upgrade.currentValue = "'~> 4.2', '!= 4.2.5'";
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'activemodel';
      upgrade.newValue = "'~> 5.0', '!= 4.2.5'";
      upgrade.packageFile = 'Gemfile';

      const res = await doAutoReplace(upgrade, gemfile, reuseExistingBranch);

      expect(res).toBe(
        gemfile
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('bumps a simple gemspec constraint', async () => {
      const gemspec = codeBlock`
        Gem::Specification.new do |spec|
          spec.add_dependency "rails", "~> 6.0"
        end
      `;
      const deps = (await extractGemspec(gemspec))!.deps;
      upgrade.manager = 'gemspec';
      upgrade.baseDeps = deps;
      upgrade.depName = deps[0].depName;
      upgrade.currentValue = deps[0].currentValue!;
      upgrade.newValue = rubyVersioning.getNewValue({
        currentValue: deps[0].currentValue!,
        rangeStrategy: 'replace',
        currentVersion: '6.0.0',
        newVersion: '7.1.0',
      })!;
      upgrade.depIndex = 0;
      upgrade.packageFile = 'foo.gemspec';

      const res = await doAutoReplace(upgrade, gemspec, reuseExistingBranch);

      expect(upgrade.newValue).toBe('"~> 7.0"');
      expect(res).toBe(gemspec.replace(upgrade.currentValue, upgrade.newValue));
    });

    it('bumps multiple parts of a compound gemspec constraint that no longer apply', async () => {
      const gemspec = codeBlock`
        Gem::Specification.new do |spec|
          spec.add_runtime_dependency "activesupport", "~> 4.2", "< 5.5", ">= 4.2.1"
        end
      `;
      const deps = (await extractGemspec(gemspec))!.deps;
      upgrade.manager = 'gemspec';
      upgrade.baseDeps = deps;
      upgrade.depName = deps[0].depName;
      upgrade.currentValue = deps[0].currentValue!;
      upgrade.newValue = rubyVersioning.getNewValue({
        currentValue: deps[0].currentValue!,
        rangeStrategy: 'replace',
        currentVersion: '4.2.1',
        newVersion: '6.0.0',
      })!;
      upgrade.depIndex = 0;
      upgrade.packageFile = 'foo.gemspec';

      const res = await doAutoReplace(upgrade, gemspec, reuseExistingBranch);

      // ~> and < both fall out of range for 6.0.0; >= 4.2.1 still holds
      expect(upgrade.newValue).toBe('"~> 6.0", "< 6.0.1", ">= 4.2.1"');
      expect(res).toBe(gemspec.replace(upgrade.currentValue, upgrade.newValue));
    });

    it('bumps a gemspec constraint given as an array', async () => {
      const gemspec = codeBlock`
        Gem::Specification.new do |spec|
          spec.add_dependency "rails", [">= 7.0", "< 8.0"]
        end
      `;
      const deps = (await extractGemspec(gemspec))!.deps;
      upgrade.manager = 'gemspec';
      upgrade.baseDeps = deps;
      upgrade.depName = deps[0].depName;
      upgrade.currentValue = deps[0].currentValue!;
      upgrade.newValue = rubyVersioning.getNewValue({
        currentValue: deps[0].currentValue!,
        rangeStrategy: 'replace',
        currentVersion: '7.2.0',
        newVersion: '8.0.1',
      })!;
      upgrade.depIndex = 0;
      upgrade.packageFile = 'foo.gemspec';

      const res = await doAutoReplace(upgrade, gemspec, reuseExistingBranch);

      expect(upgrade.newValue).toBe('">= 7.0", "< 8.1"');
      expect(res).toBe(
        gemspec.replace('[">= 7.0", "< 8.0"]', '[">= 7.0", "< 8.1"]'),
      );
    });

    it('bumps a gemspec constraint that wraps over several lines', async () => {
      const gemspec = codeBlock`
        Gem::Specification.new do |spec|
          spec.add_dependency "rails", ">= 7.0",
                              "< 8.0"
        end
      `;
      const deps = (await extractGemspec(gemspec))!.deps;
      upgrade.manager = 'gemspec';
      upgrade.baseDeps = deps;
      upgrade.depName = deps[0].depName;
      upgrade.currentValue = deps[0].currentValue!;
      upgrade.newValue = rubyVersioning.getNewValue({
        currentValue: deps[0].currentValue!,
        rangeStrategy: 'replace',
        currentVersion: '7.2.0',
        newVersion: '8.0.1',
      })!;
      upgrade.depIndex = 0;
      upgrade.packageFile = 'foo.gemspec';

      const res = await doAutoReplace(upgrade, gemspec, reuseExistingBranch);

      // ruby versioning rewrites the parts onto one line
      expect(res).toBe(codeBlock`
        Gem::Specification.new do |spec|
          spec.add_dependency "rails", ">= 7.0", "< 8.1"
        end
      `);
    });

    it('updates with cake #addin replacement', async () => {
      const build =
        '#addin nuget:?package=Microsoft.Extensions.Logging&version=7.0.0-preview.7.22375.6&prerelease\n';
      upgrade.manager = 'cake';
      upgrade.depName = 'Microsoft.Extensions.Logging';
      upgrade.currentValue = '7.0.0-preview.7.22375.6';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'Newtonsoft.Json';
      upgrade.newValue = '13.0.2-beta1';
      upgrade.packageFile = 'build.cake';
      const res = await doAutoReplace(upgrade, build, reuseExistingBranch);
      expect(res).toBe(
        build
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with cargo dependency replacement', async () => {
      const cargo = codeBlock`
        [dependencies]
        rand = "0.8.4"
      `;
      upgrade.manager = 'cargo';
      upgrade.depName = 'rand';
      upgrade.currentValue = '0.8.4';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'syn';
      upgrade.newValue = '1.0.99';
      upgrade.packageFile = 'Cargo.toml';
      const res = await doAutoReplace(upgrade, cargo, reuseExistingBranch);
      expect(res).toBe(
        cargo
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with cloudbuild replacement', async () => {
      const yml = codeBlock`
        steps:
        - name: gcr.io/cloud-builders/docker
        - name: ubuntu:16.04
      `;
      upgrade.manager = 'cloudbuild';
      upgrade.depName = 'ubuntu';
      upgrade.replaceString = 'ubuntu:16.04';
      upgrade.currentValue = '16.04';
      upgrade.depIndex = 1;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'alpine';
      upgrade.newValue = '3.16';
      upgrade.packageFile = 'cloudbuild.yml';
      const res = await doAutoReplace(upgrade, yml, reuseExistingBranch);
      expect(res).toBe(
        yml
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with podfile pod replacement', async () => {
      const podfile = "pod 'GoogleAnalytics', '3.20.0'";
      upgrade.manager = 'cocoapods';
      upgrade.depName = 'GoogleAnalytics';
      upgrade.currentValue = '3.20.0';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'Docker';
      upgrade.newValue = '1.3.11';
      upgrade.packageFile = 'Podfile';
      const res = await doAutoReplace(upgrade, podfile, reuseExistingBranch);
      expect(res).toBe(
        podfile
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with composer require replacement', async () => {
      const json = codeBlock`
      {
          "require": {
                  "psr/log": "3.0.0"
          }
      }
      `;
      upgrade.manager = 'composer';
      upgrade.depName = 'psr/log';
      upgrade.currentValue = '3.0.0';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'symfony/console';
      upgrade.newValue = 'v6.1.3';
      upgrade.packageFile = 'composer.json';
      const res = await doAutoReplace(upgrade, json, reuseExistingBranch);
      expect(res).toBe(
        json
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with edn deps replacement', async () => {
      const edn = codeBlock`
      {:deps
        {com.taoensso/timbre {:mvn/version "5.2.1"}}
      }
      `;
      upgrade.manager = 'deps-edn';
      upgrade.depName = 'com.taoensso/timbre';
      upgrade.currentValue = '5.2.1';
      upgrade.depIndex = 0;
      upgrade.replaceString = '{:mvn/version \\"5.2.1\\"}';
      upgrade.updateType = 'replacement';
      upgrade.newName = 'org.clojure-android/tools.nrepl';
      upgrade.newValue = '0.2.6-lollipop';
      upgrade.packageFile = 'deps.edn';
      const res = await doAutoReplace(upgrade, edn, reuseExistingBranch);
      expect(res).toBe(
        edn
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with docker-compose image replacement', async () => {
      const yml = codeBlock`
        services:
          test:
            image: "ubuntu:16.04"
      `;
      upgrade.manager = 'docker-compose';
      upgrade.depName = 'ubuntu';
      upgrade.replaceString = 'ubuntu:16.04';
      upgrade.currentValue = '16.04';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'alpine';
      upgrade.newValue = '3.16';
      upgrade.packageFile = 'docker-compose.yml';
      const res = await doAutoReplace(upgrade, yml, reuseExistingBranch);
      expect(res).toBe(
        yml
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with Dockerfile image replacement', async () => {
      const dockerfile = 'FROM ubuntu:16.04\n';
      upgrade.manager = 'dockerfile';
      upgrade.depName = 'ubuntu';
      upgrade.replaceString = 'ubuntu:16.04';
      upgrade.currentValue = '16.04';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'alpine';
      upgrade.newValue = '3.16';
      upgrade.packageFile = 'Dockerfile';
      const res = await doAutoReplace(upgrade, dockerfile, reuseExistingBranch);
      expect(res).toBe(
        dockerfile
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with Dockerfile image replacement with digest', async () => {
      const dockerfile = 'FROM ubuntu:16.04@q1w2e3r4t5z6u7i8o9p0\n';
      upgrade.manager = 'dockerfile';
      upgrade.depName = 'ubuntu';
      upgrade.replaceString = 'ubuntu:16.04@q1w2e3r4t5z6u7i8o9p0';
      upgrade.currentValue = '16.04';
      upgrade.currentDigest = 'q1w2e3r4t5z6u7i8o9p0';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'alpine';
      upgrade.newValue = '3.16';
      upgrade.newDigest = 'p0o9i8u7z6t5r4e3w2q1';
      upgrade.packageFile = 'Dockerfile';
      const res = await doAutoReplace(upgrade, dockerfile, reuseExistingBranch);
      expect(res).toBe(
        dockerfile
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue)
          .replace(upgrade.currentDigest, upgrade.newDigest),
      );
    });

    it('updates with droneci image replacement', async () => {
      const yml = codeBlock`
        steps:
        - name: test
          image: ubuntu:16.04
      `;
      upgrade.manager = 'droneci';
      upgrade.depName = 'ubuntu';
      upgrade.replaceString = 'ubuntu:16.04';
      upgrade.currentValue = '16.04';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'alpine';
      upgrade.newValue = '3.16';
      upgrade.packageFile = '.drone.yml';
      const res = await doAutoReplace(upgrade, yml, reuseExistingBranch);
      expect(res).toBe(
        yml
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with gitlabci image replacement', async () => {
      const yml = 'image: "ubuntu:16.04"\n';
      upgrade.manager = 'gitlabci';
      upgrade.depName = 'ubuntu';
      upgrade.replaceString = 'ubuntu:16.04';
      upgrade.currentValue = '16.04';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'alpine';
      upgrade.newValue = '3.16';
      upgrade.packageFile = '.gitlab-ci.yml';
      const res = await doAutoReplace(upgrade, yml, reuseExistingBranch);
      expect(res).toBe(
        yml
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with helm value image/repository replacement', async () => {
      const yml = codeBlock`
        parser:
          image:
              repository: docker.io/securecodebox/parser-nmap
              tag: 3.14.3
      `;
      upgrade.manager = 'helm-values';
      upgrade.depName = 'docker.io/securecodebox/parser-nmap';
      upgrade.replaceString = '3.14.3';
      upgrade.currentValue = '3.14.3';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'iteratec/juice-balancer';
      upgrade.newValue = 'v5.1.0';
      upgrade.packageFile = 'values.yml';
      const res = await doAutoReplace(upgrade, yml, reuseExistingBranch);
      expect(res).toBe(
        yml
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with helm value image/repository replacement with digest', async () => {
      const yml = codeBlock`
        parser:
          image:
              repository: docker.io/securecodebox/parser-nmap
              tag: 3.14.3@q1w2e3r4t5z6u7i8o9p0
      `;
      upgrade.manager = 'helm-values';
      upgrade.depName = 'docker.io/securecodebox/parser-nmap';
      upgrade.replaceString = '3.14.3';
      upgrade.currentValue = '3.14.3';
      upgrade.currentDigest = 'q1w2e3r4t5z6u7i8o9p0';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'iteratec/juice-balancer';
      upgrade.newValue = 'v5.1.0';
      upgrade.newDigest = 'p0o9i8u7z6t5r4e3w2q1';
      upgrade.packageFile = 'values.yml';
      const res = await doAutoReplace(upgrade, yml, reuseExistingBranch);
      expect(res).toBe(
        yml
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue)
          .replace(upgrade.currentDigest, upgrade.newDigest),
      );
    });

    it('updates with helm value image/repository wrong version', async () => {
      const yml = codeBlock`
        parser:
          test: 3.14.3
          image:
              repository: docker.io/securecodebox/parser-nmap
              tag: 2.14.3
      `;
      upgrade.manager = 'helm-values';
      upgrade.depName = 'docker.io/securecodebox/parser-nmap';
      upgrade.replaceString = '3.14.3';
      upgrade.currentValue = '3.14.3';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'iteratec/juice-balancer';
      upgrade.newValue = 'v5.1.0';
      upgrade.packageFile = 'values.yml';
      await expect(
        doAutoReplace(upgrade, yml, reuseExistingBranch),
      ).rejects.toThrowError(WORKER_FILE_UPDATE_FAILED);
    });

    it('updates with helm value image/repository prefix replacement', async () => {
      const yml = codeBlock`
        parser:
          image:
            repository: example.org/securecodebox/parser-nmap
            tag: 3.14.3
      `;
      upgrade.manager = 'helm-values';
      upgrade.depName = 'example.org/securecodebox/parser-nmap';
      upgrade.replaceString = '3.14.3';
      upgrade.currentValue = '3.14.3';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'docker.example.org/securecodebox/parser-nmap';
      upgrade.newValue = 'v5.1.0';
      upgrade.packageFile = 'values.yml';
      const res = await doAutoReplace(upgrade, yml, reuseExistingBranch);
      expect(res).toBe(
        yml
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with helm value image/repository version prefix replacement', async () => {
      const yml = codeBlock`
        parser:
          image:
            tag: 3.14.3
            repository: docker.io/securecodebox/parser-nmap
      `;
      upgrade.manager = 'helm-values';
      upgrade.depName = 'docker.io/securecodebox/parser-nmap';
      upgrade.replaceString = '3.14.3';
      upgrade.currentValue = '3.14.3';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'iteratec/juice-balancer';
      upgrade.newValue = 'v3.14.3';
      upgrade.packageFile = 'values.yml';
      const res = await doAutoReplace(upgrade, yml, reuseExistingBranch);
      expect(res).toBe(
        yml
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with jenkins plugin replacement', async () => {
      const txt = 'script-security:1175\n';
      upgrade.manager = 'jenkins';
      upgrade.depName = 'script-security';
      upgrade.currentValue = '1175';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'Mailer';
      upgrade.newValue = '438.v02c7f0a_12fa_4';
      upgrade.packageFile = 'plugins.txt';
      const res = await doAutoReplace(upgrade, txt, reuseExistingBranch);
      expect(res).toBe(
        txt
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with meteor npm.depends replacement', async () => {
      const js = codeBlock`
        Package.describe({
          'name': 'test',
        });

        Npm.depends({
          'xml2js': '0.2.0'
        });'
      `;
      upgrade.manager = 'meteor';
      upgrade.depName = 'xml2js';
      upgrade.currentValue = '0.2.0';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'connect';
      upgrade.newValue = '2.7.10';
      upgrade.packageFile = 'package.js';
      const res = await doAutoReplace(upgrade, js, reuseExistingBranch);
      expect(res).toBe(
        js
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('checks for replaceWithoutReplaceString double update', async () => {
      const js = codeBlock`
        Package.describe({
          'name': 'test',
        });

        Npm.depends({
          'xml2js': '0.2.0',
          'xml2js': '0.2.0'
        });
      `;
      upgrade.manager = 'meteor';
      upgrade.depName = 'xml2js';
      upgrade.currentValue = '0.2.0';
      upgrade.depIndex = 1;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'connect';
      upgrade.newValue = '2.7.10';
      upgrade.packageFile = 'package.js';
      const res = await doAutoReplace(upgrade, js, reuseExistingBranch);
      expect(res).toBe(
        codeBlock`
        Package.describe({
          'name': 'test',
        });

        Npm.depends({
          'xml2js': '0.2.0',
          'connect': '2.7.10'
        });
      `,
      );
    });

    it('updates with mix deps replacement', async () => {
      const exs = codeBlock`
        defmodule MyProject.MixProject do
          use Mix.Project

          def project() do
            [
              app: :my_project,
              version: "0.0.1",
              elixir: "~> 1.0",
              deps: deps(),
            ]
          end

          def application() do
            []
          end

          defp deps() do
            [
              {:postgrex, "~> 0.8.1"}
            ]
          end
        end
      `;
      upgrade.manager = 'mix';
      upgrade.depName = 'postgrex';
      upgrade.currentValue = '~> 0.8.1';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'jason';
      upgrade.newValue = '~> 1.3.0';
      upgrade.packageFile = 'mix.exs';
      const res = await doAutoReplace(upgrade, exs, reuseExistingBranch);
      expect(res).toBe(
        exs
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with nuget tools replacement', async () => {
      const json = codeBlock`
        {
          "version": 1,
          "isRoot": true,
          "tools": {
            "Microsoft.Extensions.Logging": {
              "version": "7.0.0-preview.7.22375.6"
            }
          }
        }
      `;
      upgrade.manager = 'nuget';
      upgrade.depName = 'Microsoft.Extensions.Logging';
      upgrade.currentValue = '7.0.0-preview.7.22375.6';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'Newtonsoft.Json';
      upgrade.newValue = '13.0.2-beta1';
      upgrade.packageFile = 'dotnet-tools.json';
      const res = await doAutoReplace(upgrade, json, reuseExistingBranch);
      expect(res).toBe(
        json
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with pre-commit repo replacement', async () => {
      const yml = codeBlock`
        repos:
        -   repo: https://github.com/pre-commit/pre-commit-hooks
            rev: v4.3.0
      `;
      upgrade.manager = 'pre-commit';
      upgrade.depName = 'pre-commit/pre-commit-hooks';
      upgrade.currentValue = 'v4.3.0';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'pre-commit/pygrep-hooks';
      upgrade.newValue = 'v1.9.0';
      upgrade.packageFile = '.pre-commit-config.yaml';
      const res = await doAutoReplace(upgrade, yml, reuseExistingBranch);
      expect(res).toBe(
        yml
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with terraform image replacement', async () => {
      const tf = codeBlock`
        resource "docker_image" "image" {
          name = "ubuntu:16.04"
        }
      `;
      upgrade.manager = 'terraform';
      upgrade.depName = 'ubuntu';
      upgrade.replaceString = 'ubuntu:16.04';
      upgrade.currentValue = '16.04';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'alpine';
      upgrade.newValue = '3.16';
      upgrade.packageFile = 'test.tf';
      const res = await doAutoReplace(upgrade, tf, reuseExistingBranch);
      expect(res).toBe(
        tf
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with terraform module replacement', async () => {
      const tf = codeBlock`
        module "vpc" {
          source  = "terraform-aws-modules/vpc/aws"
          version = "3.14.2"
        }
      `;
      upgrade.manager = 'terraform';
      upgrade.depName = 'terraform-aws-modules/vpc/aws';
      upgrade.currentValue = '3.14.2';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'cloudposse/label/null';
      upgrade.newValue = '0.25.0';
      upgrade.packageFile = 'module-test.tf';
      const res = await doAutoReplace(upgrade, tf, reuseExistingBranch);
      expect(res).toBe(
        tf
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with setup-cfg replacement', async () => {
      const tf = codeBlock`
        [options]
        install_requires = sphinx ~=5.1.0
      `;
      upgrade.manager = 'setup-cfg';
      upgrade.depName = 'sphinx';
      upgrade.currentValue = '~=5.1.0';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'postgres';
      upgrade.newValue = '~=4.0.0';
      upgrade.packageFile = 'setup.cfg';
      const res = await doAutoReplace(upgrade, tf, reuseExistingBranch);
      expect(res).toBe(
        tf
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with nvm version replacement', async () => {
      const tf = '12.3.4';
      upgrade.manager = 'nvm';
      upgrade.depName = 'node';
      upgrade.currentValue = '12.3.4';
      upgrade.depIndex = 0;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'node';
      upgrade.newValue = '16.5.4';
      upgrade.packageFile = '.nvmrc';
      const res = await doAutoReplace(upgrade, tf, reuseExistingBranch);
      expect(res).toBe(
        tf
          .replace(upgrade.depName, upgrade.newName)
          .replace(upgrade.currentValue, upgrade.newValue),
      );
    });

    it('updates with multiple same name replacement without replaceString', async () => {
      const dockerfile = codeBlock`
        FROM ubuntu:16.04
        FROM ubuntu:20.04
        FROM ubuntu:18.04
      `;
      upgrade.manager = 'dockerfile';
      upgrade.depName = 'ubuntu';
      upgrade.currentValue = '18.04';
      upgrade.depIndex = 2;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'alpine';
      upgrade.newValue = '3.16';
      upgrade.packageFile = 'Dockerfile';
      const res = await doAutoReplace(upgrade, dockerfile, reuseExistingBranch);
      expect(res).toBe(
        codeBlock`
          FROM ubuntu:16.04
          FROM ubuntu:20.04
          FROM alpine:3.16
        `,
      );
    });

    it('updates with multiple same name replacement without replaceString 2', async () => {
      const dockerfile = codeBlock`
        FROM ubuntu:16.04
        FROM ubuntu:20.04
        FROM ubuntu:18.04
      `;
      upgrade.manager = 'dockerfile';
      upgrade.depName = 'ubuntu';
      upgrade.currentValue = '20.04';
      upgrade.depIndex = 1;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'alpine';
      upgrade.newValue = '3.16';
      upgrade.packageFile = 'Dockerfile';
      const res = await doAutoReplace(upgrade, dockerfile, reuseExistingBranch);
      expect(res).toBe(
        codeBlock`
          FROM ubuntu:16.04
          FROM alpine:3.16
          FROM ubuntu:18.04
        `,
      );
    });

    it('updates with multiple same version replacement without replaceString', async () => {
      const dockerfile = codeBlock`
        FROM notUbuntu:18.04
        FROM alsoNotUbuntu:18.04
        FROM ubuntu:18.04
      `;
      upgrade.manager = 'dockerfile';
      upgrade.depName = 'ubuntu';
      upgrade.currentValue = '18.04';
      upgrade.depIndex = 2;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'alpine';
      upgrade.newValue = '3.16';
      upgrade.packageFile = 'Dockerfile';
      const res = await doAutoReplace(upgrade, dockerfile, reuseExistingBranch);
      expect(res).toBe(
        codeBlock`
          FROM notUbuntu:18.04
          FROM alsoNotUbuntu:18.04
          FROM alpine:3.16
        `,
      );
    });

    it('updates with multiple same digest replacement without replaceString', async () => {
      const dockerfile = codeBlock`
        FROM notUbuntu:18.04@q1w2e3r4t5z6u7i8o9p0
        FROM alsoNotUbuntu:18.05@q1w2e3r4t5z6u7i8o9p0
        FROM ubuntu:18.04@q1w2e3r4t5z6u7i8o9p0
      `;
      upgrade.manager = 'dockerfile';
      upgrade.depName = 'ubuntu';
      upgrade.currentValue = '18.04';
      upgrade.currentDigest = 'q1w2e3r4t5z6u7i8o9p0';
      upgrade.depIndex = 2;
      upgrade.updateType = 'replacement';
      upgrade.newName = 'alpine';
      upgrade.newValue = '3.16';
      upgrade.newDigest = 'p0o9i8u7z6t5r4e3w2q1';
      upgrade.packageFile = 'Dockerfile';
      const res = await doAutoReplace(upgrade, dockerfile, reuseExistingBranch);
      expect(res).toBe(
        codeBlock`
          FROM notUbuntu:18.04@q1w2e3r4t5z6u7i8o9p0
          FROM alsoNotUbuntu:18.05@q1w2e3r4t5z6u7i8o9p0
          FROM alpine:3.16@p0o9i8u7z6t5r4e3w2q1
        `,
      );
    });

    it('docker: updates with pinDigest enabled but no currentDigest value', async () => {
      const dockerfile = codeBlock`
        FROM ubuntu:18.04
      `;
      upgrade.manager = 'dockerfile';
      upgrade.updateType = 'replacement';
      upgrade.pinDigests = true;
      upgrade.depName = 'ubuntu';
      upgrade.currentValue = '18.04';
      upgrade.currentDigest = undefined;
      upgrade.depIndex = 0;
      upgrade.replaceString = 'ubuntu:18.04';
      upgrade.newName = 'alpine';
      upgrade.newValue = '3.16';
      upgrade.newDigest = 'sha256:p0o9i8u7z6t5r4e3w2q1';
      upgrade.packageFile = 'Dockerfile';
      const res = await doAutoReplace(upgrade, dockerfile, reuseExistingBranch);
      expect(res).toBe(
        codeBlock`
          FROM alpine:3.16
        `,
      );
    });

    it('docker: updates with pinDigest enabled and a currentDigest value', async () => {
      const dockerfile = codeBlock`
        FROM ubuntu:18.04@sha256:q1w2e3r4t5z6u7i8o9p0
      `;
      upgrade.manager = 'dockerfile';
      upgrade.updateType = 'replacement';
      upgrade.pinDigests = true;
      upgrade.depName = 'ubuntu';
      upgrade.currentValue = '18.04';
      upgrade.currentDigest = 'sha256:q1w2e3r4t5z6u7i8o9p0';
      upgrade.depIndex = 0;
      upgrade.replaceString = 'ubuntu:18.04@sha256:q1w2e3r4t5z6u7i8o9p0';
      upgrade.newName = 'alpine';
      upgrade.newValue = '3.16';
      upgrade.newDigest = 'sha256:p0o9i8u7z6t5r4e3w2q1';
      upgrade.packageFile = 'Dockerfile';
      const res = await doAutoReplace(upgrade, dockerfile, reuseExistingBranch);
      expect(res).toBe(
        codeBlock`
          FROM alpine:3.16@sha256:p0o9i8u7z6t5r4e3w2q1
        `,
      );
    });

    it('autoReplaceGlobalMatch: throws error when globally replacing recurring values across version and digests', async () => {
      const dockerfile = codeBlock`
        FROM java:6@sha256:q1w2e3r4t5z6u7i8o9p0
      `;
      upgrade.manager = 'dockerfile';
      upgrade.depName = 'java';
      upgrade.currentValue = '6';
      upgrade.currentDigest = 'sha256:q1w2e3r4t5z6u7i8o9p0';
      upgrade.depIndex = 0;
      upgrade.pinDigests = true;
      upgrade.updateType = 'replacement';
      upgrade.replaceString = 'java:6@sha256:q1w2e3r4t5z6u7i8o9p0';
      upgrade.newName = 'eclipse-temurin';
      upgrade.newValue = '11';
      upgrade.newDigest = 'sha256:p0o9i8u7z6t5r4e3w2q1';
      upgrade.packageFile = 'Dockerfile';
      const res = doAutoReplace(upgrade, dockerfile, reuseExistingBranch);
      await expect(res).rejects.toThrow(WORKER_FILE_UPDATE_FAILED);
    });

    it('autoReplaceGlobalMatch: updates when replacing first match only of recurring values across version and digests', async () => {
      const dockerfile = codeBlock`
        FROM java:6@sha256:q1w2e3r4t5z6u7i8o9p0
      `;
      upgrade.autoReplaceGlobalMatch = false;
      upgrade.manager = 'dockerfile';
      upgrade.depName = 'java';
      upgrade.currentValue = '6';
      upgrade.currentDigest = 'sha256:q1w2e3r4t5z6u7i8o9p0';
      upgrade.depIndex = 0;
      upgrade.pinDigests = true;
      upgrade.updateType = 'replacement';
      upgrade.replaceString = 'java:6@sha256:q1w2e3r4t5z6u7i8o9p0';
      upgrade.newName = 'eclipse-temurin';
      upgrade.newValue = '11';
      upgrade.newDigest = 'sha256:p0o9i8u7z6t5r4e3w2q1';
      upgrade.packageFile = 'Dockerfile';
      const res = await doAutoReplace(upgrade, dockerfile, reuseExistingBranch);
      expect(res).toBe(
        codeBlock`
          FROM eclipse-temurin:11@sha256:p0o9i8u7z6t5r4e3w2q1
        `,
      );
    });

    it('regex: updates with pinDigest enabled but no currentDigest value', async () => {
      const yml = 'image: "some.url.com/my-repository:1.0"';
      upgrade.manager = 'regex';
      upgrade.updateType = 'replacement';
      upgrade.pinDigests = true;
      upgrade.depName = 'some.url.com/my-repository';
      upgrade.currentValue = '1.0';
      upgrade.currentDigest = undefined;
      upgrade.depIndex = 0;
      upgrade.replaceString = 'image: "some.url.com/my-repository:1.0"';
      upgrade.packageFile = 'k8s/base/defaults.yaml';
      upgrade.newName = 'some.other.url.com/some-new-repo';
      upgrade.newValue = '3.16';
      upgrade.newDigest = 'sha256:p0o9i8u7z6t5r4e3w2q1';
      upgrade.matchStrings = [
        'image:\\s*?\\\'?\\"?(?<depName>[^:\\\'\\"]+):(?<currentValue>[^@\\\'\\"]+)@?(?<currentDigest>[^\\s\\\'\\"]+)?\\"?\\\'?\\s*',
      ];
      upgrade.datasourceTemplate = 'docker';
      const res = await doAutoReplace(upgrade, yml, reuseExistingBranch);
      expect(res).toBe('image: "some.other.url.com/some-new-repo:3.16"');
    });

    it('regex: updates with pinDigest enabled and a currentDigest value', async () => {
      const yml =
        'image: "some.url.com/my-repository:1.0@sha256:q1w2e3r4t5z6u7i8o9p0"';
      upgrade.manager = 'regex';
      upgrade.updateType = 'replacement';
      upgrade.pinDigests = true;
      upgrade.depName = 'some.url.com/my-repository';
      upgrade.currentValue = '1.0';
      upgrade.currentDigest = 'sha256:q1w2e3r4t5z6u7i8o9p0';
      upgrade.depIndex = 0;
      upgrade.replaceString =
        'image: "some.url.com/my-repository:1.0@sha256:q1w2e3r4t5z6u7i8o9p0"';
      upgrade.packageFile = 'k8s/base/defaults.yaml';
      upgrade.newName = 'some.other.url.com/some-new-repo';
      upgrade.newValue = '3.16';
      upgrade.newDigest = 'sha256:p0o9i8u7z6t5r4e3w2q1';
      upgrade.matchStrings = [
        'image:\\s*[\\\'\\"]?(?<depName>[^:]+):(?<currentValue>[^@]+)?@?(?<currentDigest>[^\\s\\\'\\"]+)?[\\\'\\"]?\\s*',
      ];
      upgrade.datasourceTemplate = 'docker';
      const res = await doAutoReplace(upgrade, yml, reuseExistingBranch);
      expect(res).toBe(
        'image: "some.other.url.com/some-new-repo:3.16@sha256:p0o9i8u7z6t5r4e3w2q1"',
      );
    });

    it('jsonata: update currentValue', async () => {
      const source =
        '[ { "version": "1.2.3", "digest": "abcdef", "package": "foo" } ]';
      upgrade.manager = 'jsonata';
      upgrade.depName = 'foo';
      upgrade.currentValue = '1.2.3';
      upgrade.newValue = '1.2.4';
      upgrade.depIndex = 0;
      upgrade.packageFile = 'deps.json';
      upgrade.fileFormat = 'json';
      upgrade.datasourceTemplate = 'github-releases';
      upgrade.matchStrings = [
        '*.{"depName": package, "currentDigest": digest, "currentValue": version }',
      ];

      const res = await doAutoReplace(upgrade, source, reuseExistingBranch);
      expect(res).toBe(
        '[ { "version": "1.2.4", "digest": "abcdef", "package": "foo" } ]',
      );
    });

    it('jsonata: update currentDigest', async () => {
      const source =
        '[ { "version": "1.2.3", "digest": "abcdef", "package": "foo" } ]';
      upgrade.manager = 'jsonata';
      upgrade.depName = 'foo';
      upgrade.currentDigest = 'abcdef';
      upgrade.newDigest = 'badbeef';
      upgrade.depIndex = 0;
      upgrade.packageFile = 'deps.json';
      upgrade.fileFormat = 'json';
      upgrade.datasourceTemplate = 'github-releases';
      upgrade.matchStrings = [
        '*.{"depName": package, "currentDigest": digest, "currentValue": version }',
      ];
      const res = await doAutoReplace(upgrade, source, reuseExistingBranch);
      expect(res).toBe(
        '[ { "version": "1.2.3", "digest": "badbeef", "package": "foo" } ]',
      );
    });

    it('jsonata: update currentValue and currentDigest', async () => {
      const source =
        '[ { "version": "1.2.3", "digest": "abcdef", "package": "foo" } ]';
      upgrade.manager = 'jsonata';
      upgrade.depName = 'foo';
      upgrade.currentValue = '1.2.3';
      upgrade.newValue = '1.2.4';
      upgrade.currentDigest = 'abcdef';
      upgrade.newDigest = 'badbeef';
      upgrade.depIndex = 0;
      upgrade.packageFile = 'deps.json';
      upgrade.fileFormat = 'json';
      upgrade.datasourceTemplate = 'github-releases';
      upgrade.matchStrings = [
        '*.{"depName": package, "currentDigest": digest, "currentValue": version }',
      ];
      const res = await doAutoReplace(upgrade, source, reuseExistingBranch);
      expect(res).toBe(
        '[ { "version": "1.2.4", "digest": "badbeef", "package": "foo" } ]',
      );
    });

    it('jsonata: update currentDigest with currentValue captured', async () => {
      const source =
        '[ { "version": "1.2.3", "digest": "abcdef", "package": "foo" } ]';
      upgrade.manager = 'jsonata';
      upgrade.depName = 'foo';
      upgrade.currentValue = '1.2.3';
      upgrade.currentDigest = 'abcdef';
      upgrade.newDigest = 'badbeef';
      upgrade.depIndex = 0;
      upgrade.packageFile = 'deps.json';
      upgrade.fileFormat = 'json';
      upgrade.datasourceTemplate = 'github-releases';
      upgrade.matchStrings = [
        '*.{"depName": package, "currentDigest": digest, "currentValue": version }',
      ];
      const res = await doAutoReplace(upgrade, source, reuseExistingBranch);
      expect(res).toBe(
        '[ { "version": "1.2.3", "digest": "badbeef", "package": "foo" } ]',
      );
    });

    it('regex: pins a digest via autoReplaceStringTemplate', async () => {
      const yml = 'image: node:22.11.0\n';
      upgrade.manager = 'regex';
      upgrade.depName = 'node';
      upgrade.currentValue = '22.11.0';
      upgrade.newValue = '22.11.0';
      upgrade.newDigest = 'sha256:abcdef';
      upgrade.isPinDigest = true;
      upgrade.depIndex = 0;
      upgrade.replaceString = 'image: node:22.11.0';
      upgrade.packageFile = 'pipeline.yml';
      upgrade.datasourceTemplate = 'docker';
      upgrade.matchStrings = [
        'image: (?<depName>[^:\\s]+):(?<currentValue>[^@\\s]+)(?:@(?<currentDigest>[^\\s]+))?',
      ];
      upgrade.autoReplaceStringTemplate =
        'image: {{{depName}}}:{{{newValue}}}{{#if newDigest}}@{{{newDigest}}}{{/if}}';

      const res = await doAutoReplace(upgrade, yml, reuseExistingBranch);
      expect(res).toBe('image: node:22.11.0@sha256:abcdef\n');
    });

    it('regex: updates a pinned digest via autoReplaceStringTemplate', async () => {
      const yml = 'image: node:22.11.0@sha256:abcdef\n';
      upgrade.manager = 'regex';
      upgrade.depName = 'node';
      upgrade.currentValue = '22.11.0';
      upgrade.newValue = '22.11.0';
      upgrade.currentDigest = 'sha256:abcdef';
      upgrade.newDigest = 'sha256:123456';
      upgrade.depIndex = 0;
      upgrade.replaceString = 'image: node:22.11.0@sha256:abcdef';
      upgrade.packageFile = 'pipeline.yml';
      upgrade.datasourceTemplate = 'docker';
      upgrade.matchStrings = [
        'image: (?<depName>[^:\\s]+):(?<currentValue>[^@\\s]+)(?:@(?<currentDigest>[^\\s]+))?',
      ];
      upgrade.autoReplaceStringTemplate =
        'image: {{{depName}}}:{{{newValue}}}{{#if newDigest}}@{{{newDigest}}}{{/if}}';

      const res = await doAutoReplace(upgrade, yml, reuseExistingBranch);
      expect(res).toBe('image: node:22.11.0@sha256:123456\n');
    });

    it('jsonata: cannot update a digest with a value and digest template', async () => {
      // the template only replaces the extracted digest, so the value is written twice
      const source =
        '{ "images": [{ "name": "node", "tag": "22.11.0@sha256:abcdef" }] }';
      upgrade.manager = 'jsonata';
      upgrade.depName = 'node';
      upgrade.currentValue = '22.11.0';
      upgrade.newValue = '22.11.0';
      upgrade.currentDigest = 'sha256:abcdef';
      upgrade.newDigest = 'sha256:123456';
      upgrade.depIndex = 0;
      upgrade.packageFile = 'images.json';
      upgrade.fileFormat = 'json';
      upgrade.datasourceTemplate = 'docker';
      upgrade.matchStrings = [
        'images.{ "depName": name, "currentValue": $split(tag, "@")[0], "currentDigest": $split(tag, "@")[1] }',
      ];
      upgrade.autoReplaceStringTemplate =
        '{{{newValue}}}{{#if newDigest}}@{{{newDigest}}}{{/if}}';

      await expect(
        doAutoReplace(upgrade, source, reuseExistingBranch),
      ).rejects.toThrow(WORKER_FILE_UPDATE_FAILED);
    });

    it('jsonata: reformats newValue via autoReplaceStringTemplate', async () => {
      const source = '[ { "version": "26.0.0.1", "package": "foo" } ]';
      upgrade.manager = 'jsonata';
      upgrade.depName = 'foo';
      upgrade.currentValue = '26.0.0.1';
      upgrade.newValue = '27.0.0';
      upgrade.depIndex = 0;
      upgrade.packageFile = 'deps.json';
      upgrade.fileFormat = 'json';
      upgrade.datasourceTemplate = 'nuget';
      upgrade.matchStrings = [
        '*.{"depName": package, "currentValue": version }',
      ];
      upgrade.autoReplaceStringTemplate =
        '{{replace "^(\\d+\\.\\d+\\.\\d+)$" "$1.0" newValue}}';

      const res = await doAutoReplace(upgrade, source, reuseExistingBranch);
      expect(res).toBe('[ { "version": "27.0.0.0", "package": "foo" } ]');
    });

    it.each([
      {
        description: 'git tag',
        include:
          'git::https://github.com/org/cfg.git//base/mise.toml?ref=v1.2.0',
        newValue: 'v1.3.0',
        newDigest: undefined,
        expected:
          'git::https://github.com/org/cfg.git//base/mise.toml?ref=v1.3.0',
      },
      {
        description: 'oci tag',
        include: 'oci::ghcr.io/org/base:1.0',
        newValue: '1.1',
        newDigest: undefined,
        expected: 'oci::ghcr.io/org/base:1.1',
      },
      {
        description: 'oci tag and digest',
        include: `oci::ghcr.io/org/base:1.0@sha256:${'a'.repeat(64)}`,
        newValue: '1.1',
        newDigest: `sha256:${'b'.repeat(64)}`,
        expected: `oci::ghcr.io/org/base:1.1@sha256:${'b'.repeat(64)}`,
      },
    ])(
      'mise include: updates $description',
      async ({ include, newValue, newDigest, expected }) => {
        const content = `include = ["${include}"]\n\n[tools]\nnode = "1.0"\n`;
        upgrade.manager = 'mise';
        upgrade.packageFile = 'mise.toml';
        const extracted = await extractMisePackageFile(content, 'mise.toml');
        const dep = extracted!.deps.find((d) => d.depType === 'include')!;
        Object.assign(upgrade, dep, {
          newValue,
          newDigest,
          depIndex: extracted!.deps.indexOf(dep),
        });
        const res = await doAutoReplace(upgrade, content, reuseExistingBranch);
        expect(res).toBe(content.replace(include, expected));
      },
    );

    it.each([
      {
        description: 'tag bump with a sha and version comment',
        comment: ' # v0.5.0',
        newValue: 'v0.6.0',
        expectedComment: ' # v0.6.0',
      },
      {
        description: 'branch digest bump keeping the comment',
        comment: ' # main',
        newValue: 'main',
        expectedComment: ' # main',
      },
    ])(
      'mise include: updates $description',
      async ({ comment, newValue, expectedComment }) => {
        const oldSha = 'a'.repeat(40);
        const newDigest = 'b'.repeat(40);
        const entry = `git::https://gitlab.com/org/cfg.git//mise.toml?ref=`;
        const prefix = `include = [\n  "${entry}`;
        const suffix = `",${comment}\n  "oci::ghcr.io/org/base:1.0",\n]\n`;
        const content = `${prefix}${oldSha}${suffix}`;
        upgrade.manager = 'mise';
        upgrade.packageFile = 'mise.toml';
        const extracted = await extractMisePackageFile(content, 'mise.toml');
        const dep = extracted!.deps[0];
        Object.assign(upgrade, dep, { newValue, newDigest, depIndex: 0 });
        const res = await doAutoReplace(upgrade, content, reuseExistingBranch);
        expect(res).toBe(
          `${prefix}${newDigest}",${expectedComment}\n  "oci::ghcr.io/org/base:1.0",\n]\n`,
        );
      },
    );

    it.each([
      {
        description: 'a tag',
        suffix: '',
        ref: 'v1.0.0',
        newValue: 'v1.1.0',
        newDigest: undefined,
        expectedRef: 'v1.1.0',
        expectedSuffix: '',
      },
      {
        description: 'a sha with a version comment',
        suffix: ' # v1.0.0',
        ref: 'a'.repeat(40),
        newValue: 'v1.1.0',
        newDigest: 'b'.repeat(40),
        expectedRef: 'b'.repeat(40),
        expectedSuffix: ' # v1.1.0',
      },
    ])(
      'mise task file: updates $description',
      async ({
        suffix,
        ref,
        newValue,
        newDigest,
        expectedRef,
        expectedSuffix,
      }) => {
        const entry =
          'git::https://github.com/org/tasks.git//scripts/build.sh?ref=';
        function build(r: string, s: string): string {
          return `[tasks.build]\nfile = "${entry}${r}"${s}\n\n[tools]\nnode = "1.0"\n`;
        }
        const content = build(ref, suffix);
        upgrade.manager = 'mise';
        upgrade.packageFile = 'mise.toml';
        const extracted = await extractMisePackageFile(content, 'mise.toml');
        const dep = extracted!.deps.find(
          (d) => d.depType === 'task-build-file',
        )!;
        Object.assign(upgrade, dep, {
          newValue,
          newDigest,
          depIndex: extracted!.deps.indexOf(dep),
        });
        const res = await doAutoReplace(upgrade, content, reuseExistingBranch);
        expect(res).toBe(build(expectedRef, expectedSuffix));
      },
    );

    it('jsonata: rebases when autoReplaceStringTemplate fails to compile', async () => {
      const source = '[ { "version": "26.0.0.1", "package": "foo" } ]';
      upgrade.manager = 'jsonata';
      upgrade.baseDeps = [{ depName: 'foo', packageName: 'foo' }];
      upgrade.depName = 'foo';
      upgrade.currentValue = '26.0.0.1';
      upgrade.newValue = '27.0.0';
      upgrade.depIndex = 0;
      upgrade.packageFile = 'deps.json';
      upgrade.fileFormat = 'json';
      upgrade.datasourceTemplate = 'nuget';
      upgrade.matchStrings = [
        '*.{"depName": package, "currentValue": version }',
      ];
      // invalid handlebars template throws during confirmIfDepUpdated
      upgrade.autoReplaceStringTemplate = '{{#if}}';
      reuseExistingBranch = true;

      const res = await doAutoReplace(upgrade, source, reuseExistingBranch);
      expect(res).toBeNull();
    });

    it('github-actions: updates with newValue only', async () => {
      const githubAction = codeBlock`
        jobs:
          build:
            runs-on: ubuntu-latest
            steps:
              - uses: actions/checkout@v1.0.0
      `;
      upgrade.manager = 'github-actions';
      upgrade.updateType = 'replacement';
      upgrade.autoReplaceStringTemplate =
        '{{depName}}@{{#if newDigest}}{{newDigest}}{{#if newValue}} # {{newValue}}{{/if}}{{/if}}{{#unless newDigest}}{{newValue}}{{/unless}}';
      upgrade.depName = 'actions/checkout';
      upgrade.currentValue = 'v1.0.0';
      upgrade.currentDigest = undefined;
      upgrade.currentDigestShort = undefined;
      upgrade.depIndex = 0;
      upgrade.replaceString = 'actions/checkout@v1.0.0';
      upgrade.newValue = 'v2.0.0';
      upgrade.newDigest = undefined;
      upgrade.packageFile = 'workflows/build.yml';
      const res = await doAutoReplace(
        upgrade,
        githubAction,
        reuseExistingBranch,
      );
      expect(res).toBe(
        codeBlock`
          jobs:
            build:
              runs-on: ubuntu-latest
              steps:
                - uses: actions/checkout@v2.0.0
        `,
      );
    });

    it('github-actions: updates with newValue and newDigest', async () => {
      const githubAction = codeBlock`
        jobs:
          build:
            runs-on: ubuntu-latest
            steps:
              - uses: actions/checkout@v1.0.0
      `;
      upgrade.manager = 'github-actions';
      upgrade.updateType = 'replacement';
      upgrade.autoReplaceStringTemplate =
        '{{depName}}@{{#if newDigest}}{{newDigest}}{{#if newValue}} # {{newValue}}{{/if}}{{/if}}{{#unless newDigest}}{{newValue}}{{/unless}}';
      upgrade.depName = 'actions/checkout';
      upgrade.currentValue = 'v1.0.0';
      upgrade.currentDigest = undefined;
      upgrade.currentDigestShort = undefined;
      upgrade.depIndex = 0;
      upgrade.replaceString = 'actions/checkout@v1.0.0';
      upgrade.newValue = 'v2.0.0';
      upgrade.newDigest = '1cf887';
      upgrade.packageFile = 'workflows/build.yml';
      const res = await doAutoReplace(
        upgrade,
        githubAction,
        reuseExistingBranch,
      );
      expect(res).toBe(
        codeBlock`
          jobs:
            build:
              runs-on: ubuntu-latest
              steps:
                - uses: actions/checkout@1cf887 # v2.0.0
        `,
      );
    });

    it('github-actions: updates with pinDigest enabled but no currentDigest value', async () => {
      const githubAction = codeBlock`
        jobs:
          build:
            runs-on: ubuntu-latest
            steps:
              - uses: actions/checkout@v1.0.0
      `;
      upgrade.manager = 'github-actions';
      upgrade.updateType = 'replacement';
      upgrade.pinDigests = true;
      upgrade.autoReplaceStringTemplate =
        '{{depName}}@{{#if newDigest}}{{newDigest}}{{#if newValue}} # {{newValue}}{{/if}}{{/if}}{{#unless newDigest}}{{newValue}}{{/unless}}';
      upgrade.depName = 'actions/checkout';
      upgrade.currentValue = 'v1.0.0';
      upgrade.currentDigest = undefined;
      upgrade.currentDigestShort = undefined;
      upgrade.depIndex = 0;
      upgrade.replaceString = 'actions/checkout@v1.0.0';
      upgrade.newName = 'some-other-action/checkout';
      upgrade.newValue = 'v2.0.0';
      upgrade.newDigest = '1cf887';
      upgrade.packageFile = 'workflows/build.yml';
      const res = await doAutoReplace(
        upgrade,
        githubAction,
        reuseExistingBranch,
      );
      expect(res).toBe(
        codeBlock`
          jobs:
            build:
              runs-on: ubuntu-latest
              steps:
                - uses: some-other-action/checkout@v2.0.0
        `,
      );
    });

    it('github-actions: updates with pinDigest enabled and a currentDigest value', async () => {
      const githubAction = codeBlock`
        jobs:
          build:
            runs-on: ubuntu-latest
            steps:
              - uses: actions/checkout@2485f4 # tag=v1.0.0
      `;
      upgrade.manager = 'github-actions';
      upgrade.updateType = 'replacement';
      upgrade.pinDigests = true;
      upgrade.autoReplaceStringTemplate =
        '{{depName}}@{{#if newDigest}}{{newDigest}}{{#if newValue}} # {{newValue}}{{/if}}{{/if}}{{#unless newDigest}}{{newValue}}{{/unless}}';
      upgrade.depName = 'actions/checkout';
      upgrade.currentValue = 'v1.0.0';
      upgrade.currentDigestShort = '2485f4';
      upgrade.depIndex = 0;
      upgrade.replaceString = 'actions/checkout@2485f4 # tag=v1.0.0';
      upgrade.newName = 'some-other-action/checkout';
      upgrade.newValue = 'v2.0.0';
      upgrade.newDigest = '1cf887';
      upgrade.packageFile = 'workflow.yml';
      const res = await doAutoReplace(
        upgrade,
        githubAction,
        reuseExistingBranch,
      );
      expect(res).toBe(
        codeBlock`
          jobs:
            build:
              runs-on: ubuntu-latest
              steps:
                - uses: some-other-action/checkout@1cf887 # tag=v2.0.0
        `,
      );
    });

    it('github-actions: failes to update currentDigestShort', async () => {
      const githubAction = codeBlock`
        jobs:
          build:
            runs-on: ubuntu-latest
            steps:
              - uses: actions/checkout@2485f4 # tag=v1.0.0
      `;
      upgrade.manager = 'github-actions';
      upgrade.updateType = 'replacement';
      upgrade.pinDigests = true;
      upgrade.autoReplaceStringTemplate =
        '{{depName}}@{{#if newDigest}}{{newDigest}}{{#if newValue}} # {{newValue}}{{/if}}{{/if}}{{#unless newDigest}}{{newValue}}{{/unless}}';
      upgrade.depName = 'actions/checkout';
      upgrade.currentValue = 'v1.0.0';
      upgrade.currentDigestShort = 'wrong';
      upgrade.depIndex = 0;
      upgrade.replaceString = 'actions/checkout@2485f4 # tag=v1.0.0';
      upgrade.newName = 'some-other-action/checkout';
      upgrade.newValue = 'v2.0.0';
      upgrade.newDigest = '1cf887';
      upgrade.packageFile = 'workflow.yml';
      const res = await doAutoReplace(
        upgrade,
        githubAction,
        reuseExistingBranch,
      );
      expect(res).toBe(
        codeBlock`
          jobs:
            build:
              runs-on: ubuntu-latest
              steps:
                - uses: some-other-action/checkout@2485f4 # tag=v2.0.0
        `,
      );
    });

    it.each`
      newValue | expected
      ${'v4'}  | ${'ratchet:actions/setup-java@v4'}
      ${'v5'}  | ${'ratchet:actions/setup-java@v5'}
    `(
      'github-actions: keeps ratchet comment prefix when updating to $newValue',
      async ({ newValue, expected }) => {
        const content = codeBlock`
          jobs:
            build:
              steps:
                - uses: "actions/setup-java@387ac29b308b003ca37ba93a6cab5eb57c8f5f93" # ratchet:actions/setup-java@v4
        `;
        const dep = (await extractGithubActionsPackageFile(
          content,
          'workflow.yml',
          {},
        ))!.deps[0];
        upgrade = {
          ...upgrade,
          depName: dep.depName,
          currentValue: dep.currentValue!,
          currentDigest: dep.currentDigest,
          replaceString: dep.replaceString,
          autoReplaceStringTemplate: dep.autoReplaceStringTemplate,
          manager: 'github-actions',
          packageFile: 'workflow.yml',
          depIndex: 0,
          newValue,
          newDigest: '99b8673ff64fbf99d8d325f52d9a5bdedb8483e9',
        };
        const res = await doAutoReplace(upgrade, content, reuseExistingBranch);
        expect(res).toBe(
          codeBlock`
            jobs:
              build:
                steps:
                  - uses: "actions/setup-java@99b8673ff64fbf99d8d325f52d9a5bdedb8483e9" # ${expected}
          `,
        );
      },
    );

    it('github-actions: updates one of several tools in a single input', async () => {
      const githubAction = codeBlock`
        jobs:
          build:
            steps:
              - uses: taiki-e/install-action@v2
                with:
                  tool: cargo-hack@0.6.14,cargo-udeps@0.6.14
      `;
      upgrade.manager = 'github-actions';
      upgrade.depName = 'cargo-udeps';
      upgrade.currentValue = '0.6.14';
      upgrade.depIndex = 2;
      upgrade.newValue = '0.6.15';
      upgrade.packageFile = 'workflow.yml';

      const res = await doAutoReplace(
        upgrade,
        githubAction,
        reuseExistingBranch,
      );

      expect(res).toBe(
        codeBlock`
          jobs:
            build:
              steps:
                - uses: taiki-e/install-action@v2
                  with:
                    tool: cargo-hack@0.6.14,cargo-udeps@0.6.15
        `,
      );
    });

    it('docker: replacement with same digest should not corrupt digest via currentDigestShort', async () => {
      // Regression test for https://github.com/renovatebot/renovate/discussions/38703
      // When doing a replacement where currentDigest === newDigest, the currentDigestShort
      // should not be used to incorrectly replace part of the correct digest
      const dockerfile = codeBlock`
        FROM redis:8.2.1@sha256:5fa2edb1e408fa8235e6db8fab01d1afaaae96c9403ba67b70feceb8661e8621 AS base
      `;
      upgrade.manager = 'dockerfile';
      upgrade.updateType = 'replacement';
      upgrade.depName = 'redis';
      upgrade.currentValue = '8.2.1';
      upgrade.currentDigest =
        'sha256:5fa2edb1e408fa8235e6db8fab01d1afaaae96c9403ba67b70feceb8661e8621';
      upgrade.currentDigestShort = '5fa2edb';
      upgrade.depIndex = 0;
      upgrade.replaceString =
        'redis:8.2.1@sha256:5fa2edb1e408fa8235e6db8fab01d1afaaae96c9403ba67b70feceb8661e8621';
      upgrade.newName = 'docker.io/library/redis';
      upgrade.newValue = '8.2.1';
      // Same digest as currentDigest - this is the key scenario
      upgrade.newDigest =
        'sha256:5fa2edb1e408fa8235e6db8fab01d1afaaae96c9403ba67b70feceb8661e8621';
      upgrade.packageFile = 'Dockerfile';
      const res = await doAutoReplace(upgrade, dockerfile, reuseExistingBranch);
      expect(res).toBe(
        codeBlock`
          FROM docker.io/library/redis:8.2.1@sha256:5fa2edb1e408fa8235e6db8fab01d1afaaae96c9403ba67b70feceb8661e8621 AS base
        `,
      );
    });

    it('updates only digest', async () => {
      const githubAction = codeBlock`
        """Rules/toolchains for angular with Bazel."""
    module(
        name = "angular-cli",
    )

    bazel_dep(name = "rules_angular")
    git_override(
        module_name = "rules_angular",
        commit = "17eac47ea99057f7473a7d93292e76327c894ed9",
        remote = "https://github.com/devversion/rules_angular.git",
    )
      `;
      upgrade.manager = 'bazel-module';
      upgrade.updateType = 'digest';
      upgrade.pinDigests = false;
      upgrade.autoReplaceStringTemplate = undefined;
      upgrade.depName = 'rules_angular';
      upgrade.currentValue = undefined;
      upgrade.currentDigestShort = '17eac47';
      upgrade.currentDigest = '17eac47ea99057f7473a7d93292e76327c894ed9';
      upgrade.depIndex = 1;
      upgrade.replaceString = undefined;
      upgrade.newName = undefined;
      upgrade.newValue = undefined;
      upgrade.newDigest = '84f4bf185682d841c7e7b369f498e68c742229cc';
      upgrade.packageFile = 'MODULE.bazel';
      upgrade.autoReplaceGlobalMatch = true;
      const res = await doAutoReplace(
        upgrade,
        githubAction,
        reuseExistingBranch,
      );
      expect(res).toBe(
        codeBlock`
          """Rules/toolchains for angular with Bazel."""
    module(
        name = "angular-cli",
    )

    bazel_dep(name = "rules_angular")
    git_override(
        module_name = "rules_angular",
        commit = "84f4bf185682d841c7e7b369f498e68c742229cc",
        remote = "https://github.com/devversion/rules_angular.git",
    )
        `,
      );
    });

    // `constraints` has `sharedScopes`, but the `renovate-config` manager only extracts the top-level and `packageRules` constraints
    it('updates a tool constraint in the top-level, when the same value is set in both', async () => {
      const content = codeBlock`
        {
          "constraints": {
            "golang": "1.25"
          },
          "packageRules": [
            {
              "matchManagers": ["gomod"],
              "constraints": {
                "golang": "1.25"
              }
            }
          ]
        }
      `;
      upgrade.manager = 'renovate-config';
      upgrade.packageFile = 'renovate.json';
      const extracted = extractRenovateConfigPackageFile(
        content,
        'renovate.json',
      );
      Object.assign(upgrade, extracted!.deps[0], {
        newValue: '1.27',
        depIndex: 0,
      });
      const res = await doAutoReplace(upgrade, content, reuseExistingBranch);
      expect(res).toBe(codeBlock`
        {
          "constraints": {
            "golang": "1.27"
          },
          "packageRules": [
            {
              "matchManagers": ["gomod"],
              "constraints": {
                "golang": "1.25"
              }
            }
          ]
        }
      `);
    });

    it('updates a tool constraint in a `packageRules` entry, when the same value is set in both', async () => {
      const content = codeBlock`
        {
          "constraints": {
            "golang": "1.25"
          },
          "packageRules": [
            {
              "matchManagers": ["gomod"],
              "constraints": {
                "golang": "1.25"
              }
            }
          ]
        }
      `;
      upgrade.manager = 'renovate-config';
      upgrade.packageFile = 'renovate.json';
      const extracted = extractRenovateConfigPackageFile(
        content,
        'renovate.json',
      );
      Object.assign(upgrade, extracted!.deps[1], {
        newValue: '1.27',
        depIndex: 1,
      });
      const res = await doAutoReplace(upgrade, content, reuseExistingBranch);
      expect(res).toBe(codeBlock`
        {
          "constraints": {
            "golang": "1.25"
          },
          "packageRules": [
            {
              "matchManagers": ["gomod"],
              "constraints": {
                "golang": "1.27"
              }
            }
          ]
        }
      `);
    });
  });

  describe('checkBranchDepsMatchBaseDeps()', () => {
    const pyproject = codeBlock`
      [project]
      name = "app"
      version = "0.1.0"
      dependencies = ["attrs>=24.1.0"]
    `;

    beforeEach(() => {
      // `idna` is only in the lock file, so it is a transitive dependency
      fs.findLocalSiblingOrParent.mockImplementation((_, otherFileName) =>
        Promise.resolve(otherFileName === 'uv.lock' ? 'uv.lock' : null),
      );
      fs.readLocalFile.mockResolvedValue(codeBlock`
        version = 1

        [[package]]
        name = "app"
        version = "0.1.0"
        source = { virtual = "." }
        dependencies = [
            { name = "attrs" },
        ]

        [[package]]
        name = "attrs"
        version = "24.2.0"
        source = { registry = "https://pypi.org/simple" }

        [[package]]
        name = "idna"
        version = "3.10"
        source = { registry = "https://pypi.org/simple" }
      `);
    });

    // Platform alerts are turned into rules of this shape during init
    const alertRule = {
      matchPackageNames: ['idna'],
      matchCurrentVersion: '< 3.11',
      isVulnerabilityAlert: true,
    };

    it.each`
      alerts            | alertConfig
      ${'no'}           | ${{}}
      ${'OSV'}          | ${{ osvVulnerabilityAlerts: true }}
      ${'packageRules'} | ${{ packageRules: [alertRule] }}
    `(
      'matches the base deps of a branch with $alerts vulnerability alerts',
      async ({ alertConfig }) => {
        const config = { ...getConfig(), ...alertConfig };
        const packageFile = 'pyproject.toml';

        // Extract the base branch the way `extractAllDependencies()` does,
        // which includes `idna` only when vulnerability alerts are on
        const extracted = (await extractPep621PackageFile(
          pyproject,
          packageFile,
          { hasVulnerabilityAlertsRules: hasVulnerabilityAlertsRules(config) },
        ))!;
        extracted.deps.forEach(normalizeDepNames);

        // Simulate the lookup, which finds an update for `attrs` only
        for (const dep of extracted.deps) {
          dep.updates = dep.depName === 'attrs' ? [{ newValue: '>=25' }] : [];
        }

        // Turn the update into the upgrade config of its branch, which
        // records the extracted deps as `baseDeps`
        const [upgrade] = await flattenUpdates(config, {
          pep621: [{ ...extracted, packageFile }],
        });

        // Extract the unchanged branch content again and compare its deps
        // with `baseDeps`, a mismatch makes Renovate rebuild the branch
        const matches = await checkBranchDepsMatchBaseDeps(upgrade, pyproject);
        expect(matches).toBeTrue();
      },
    );
  });
});
