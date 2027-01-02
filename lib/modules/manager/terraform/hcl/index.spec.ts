import { codeBlock } from 'common-tags';
import { Fixtures } from '~test/fixtures.ts';
import { parseHCL } from './index.ts';

const modulesTF = Fixtures.get('modules.tf');
const resourcesTF = Fixtures.get('resources.tf');
const lockedVersion = Fixtures.get('lockedVersion.tf');

describe('modules/manager/terraform/hcl/index', () => {
  describe('parseHCL() for .tf', () => {
    it('should return null for invalid content', async () => {
      const res = await parseHCL('module "foo" {', 'file.tf');
      expect(res).toBeNil();
    });

    it('should return flat modules', async () => {
      const res = await parseHCL(modulesTF, 'file.tf');
      expect(res?.module).toBeDefined();
      expect(Object.keys(res!.module!)).toBeArrayOfSize(6);
      expect(res).toMatchObject({
        module: {
          bar: [
            {
              source: 'github.com/hashicorp/example?ref=next',
            },
          ],
          consul: [
            {
              source: 'hashicorp/consul/aws',
              version: '0.1.0',
            },
          ],
          foo: [
            {
              source: 'github.com/hashicorp/example?ref=v1.0.0',
            },
          ],
          'repo-with-dot': [
            {
              source: 'github.com/hashicorp/example.2.3?ref=v1.0.0',
            },
          ],
          'repo-with-dot-and-git-suffix': [
            {
              source: 'github.com/hashicorp/example.2.3.git?ref=v1.0.0',
            },
          ],
          'repo-with-non-semver-ref': [
            {
              source:
                'github.com/githubuser/myrepo//terraform/modules/moduleone?ref=tfmodule_one-v0.0.9',
            },
          ],
        },
      });
    });

    it('should return nested terraform block', async () => {
      const res = await parseHCL(lockedVersion, 'file.tf');
      expect(res).toMatchObject({
        terraform: [
          {
            required_providers: [
              {
                aws: { source: 'aws', version: '~> 3.0' },
                azurerm: { version: '~> 2.50.0' },
                kubernetes: {
                  source: 'terraform.example.com/example/kubernetes',
                  version: '>= 1.0',
                },
              },
            ],
          },
        ],
      });
    });

    it('should drop an invalid provider block and keep a valid module', async () => {
      const content = codeBlock`
        provider "aws" {
          version = 3
        }

        module "foo" {
          source  = "hashicorp/consul/aws"
          version = "0.1.0"
        }
      `;

      const res = await parseHCL(content, 'file.tf');

      expect(res).toEqual({
        provider: { aws: [] },
        module: {
          foo: [{ source: 'hashicorp/consul/aws', version: '0.1.0' }],
        },
      });
    });

    it('should return resource blocks', async () => {
      const res = await parseHCL(resourcesTF, 'file.tf');
      expect(res).toMatchObject({
        resource: {
          docker_container: {
            foo: [{ name: 'foo', image: 'nginx:1.7.8' }],
            invalid: [{ name: 'foo' }],
          },
          docker_service: {
            foo: [
              {
                name: 'foo-service',
                task_spec: [
                  {
                    container_spec: [
                      { image: 'repo.mycompany.com:8080/foo-service:v1' },
                    ],
                  },
                ],
                endpoint_spec: [
                  {
                    ports: [{ target_port: '8080' }],
                  },
                ],
              },
            ],
          },
        },
      });
    });
  });

  describe('parseHCL() for .tf.json', () => {
    it('should return flat modules', async () => {
      const modulesTFJSON = codeBlock`
      {
        "module": {
          "foo": {
            "source": "github.com/hashicorp/example?ref=v1.0.0"
          },
          "bar": {
            "source": "github.com/hashicorp/example?ref=next"
          },
          "repo-with-non-semver-ref": {
            "source": "github.com/githubuser/myrepo//terraform/modules/moduleone?ref=tfmodule_one-v0.0.9"
          },
          "repo-with-dot": {
            "source": "github.com/hashicorp/example.2.3?ref=v1.0.0"
          },
          "repo-with-dot-and-git-suffix": {
            "source": "github.com/hashicorp/example.2.3.git?ref=v1.0.0"
          },
          "consul": {
            "source": "hashicorp/consul/aws",
            "version": "0.1.0"
          }
        }
      }
      `;
      const res = await parseHCL(modulesTFJSON, 'file.tf.json');
      expect(res?.module).toBeDefined();
      expect(res).toEqual({
        module: {
          bar: [
            {
              source: 'github.com/hashicorp/example?ref=next',
            },
          ],
          consul: [
            {
              source: 'hashicorp/consul/aws',
              version: '0.1.0',
            },
          ],
          foo: [
            {
              source: 'github.com/hashicorp/example?ref=v1.0.0',
            },
          ],
          'repo-with-dot': [
            {
              source: 'github.com/hashicorp/example.2.3?ref=v1.0.0',
            },
          ],
          'repo-with-dot-and-git-suffix': [
            {
              source: 'github.com/hashicorp/example.2.3.git?ref=v1.0.0',
            },
          ],
          'repo-with-non-semver-ref': [
            {
              source:
                'github.com/githubuser/myrepo//terraform/modules/moduleone?ref=tfmodule_one-v0.0.9',
            },
          ],
        },
      });
    });

    it('should return nested terraform block', async () => {
      const lockedVersionJSON = codeBlock`
      {
        "terraform": {
          "required_providers": {
            "aws": {
              "source": "aws",
              "version": "~> 3.0"
            },
            "azurerm": {
              "version": "~> 2.50.0"
            },
            "kubernetes": {
              "source": "terraform.example.com/example/kubernetes",
              "version": ">= 1.0"
            }
          }
        }
      }
      `;
      const res = await parseHCL(lockedVersionJSON, 'file.tf.json');
      expect(res).toMatchObject({
        terraform: [
          {
            required_providers: [
              {
                aws: { source: 'aws', version: '~> 3.0' },
                azurerm: { version: '~> 2.50.0' },
                kubernetes: {
                  source: 'terraform.example.com/example/kubernetes',
                  version: '>= 1.0',
                },
              },
            ],
          },
        ],
      });
    });

    it('should return resource blocks', async () => {
      const resourcesTFJSON = codeBlock`
      {
        "resource": {
          "docker_container": {
            "foo": {
              "name": "foo",
              "image": "nginx:1.7.8"
            },
            "invalid": {
              "name": "foo"
            }
          },
          "docker_service": {
            "foo": {
              "name": "foo-service",
              "task_spec": [
                {
                  "container_spec": [
                    {
                      "image": "repo.mycompany.com:8080/foo-service:v1"
                    }
                  ]
                }
              ],
              "endpoint_spec": [
                {
                  "ports": [
                    {
                      "target_port": "8080"
                    }
                  ]
                }
              ]
            }
          }
        }
      }
      `;
      const res = await parseHCL(resourcesTFJSON, 'file.tf.json');
      expect(res).toMatchObject({
        resource: {
          docker_container: {
            foo: [{ name: 'foo', image: 'nginx:1.7.8' }],
            invalid: [{ name: 'foo' }],
          },
          docker_service: {
            foo: [
              {
                name: 'foo-service',
                task_spec: [
                  {
                    container_spec: [
                      { image: 'repo.mycompany.com:8080/foo-service:v1' },
                    ],
                  },
                ],
                endpoint_spec: [
                  {
                    ports: [{ target_port: '8080' }],
                  },
                ],
              },
            ],
          },
        },
      });
    });

    it('should wrap single nested docker service blocks into arrays', async () => {
      const content = codeBlock`
      {
        "resource": {
          "docker_service": {
            "foo": {
              "name": "foo-service",
              "task_spec": {
                "container_spec": { "image": "nginx:1.25" }
              },
              "endpoint_spec": {
                "ports": { "target_port": "8080" }
              }
            }
          }
        }
      }
      `;

      const res = await parseHCL(content, 'file.tf.json');

      expect(res).toEqual({
        resource: {
          docker_service: {
            foo: [
              {
                name: 'foo-service',
                task_spec: [{ container_spec: [{ image: 'nginx:1.25' }] }],
                endpoint_spec: [{ ports: [{ target_port: '8080' }] }],
              },
            ],
          },
        },
      });
    });

    it('should merge blocks written as arrays of objects', async () => {
      const content = codeBlock`
      {
        "module": [
          { "consul": { "source": "hashicorp/consul/aws", "version": "0.1.0" } },
          { "vpc": { "source": "terraform-aws-modules/vpc/aws", "version": "5.0.0" } }
        ],
        "provider": [
          { "aws": { "version": "~> 4.0" } },
          { "aws": [{ "alias": "west", "version": "~> 4.1" }] },
          { "google": { "version": "~> 5.0" } }
        ],
        "resource": [
          { "helm_release": { "redis": { "chart": "redis", "version": "1.0.0" } } },
          { "helm_release": [{ "nginx": { "chart": "nginx", "version": "2.0.0" } }] }
        ],
        "data": [
          { "docker_registry_image": { "app": { "name": "nginx:1.25" } } }
        ]
      }
      `;

      const res = await parseHCL(content, 'file.tf.json');

      expect(res).toEqual({
        module: {
          consul: [{ source: 'hashicorp/consul/aws', version: '0.1.0' }],
          vpc: [{ source: 'terraform-aws-modules/vpc/aws', version: '5.0.0' }],
        },
        provider: {
          aws: [{ version: '~> 4.0' }, { alias: 'west', version: '~> 4.1' }],
          google: [{ version: '~> 5.0' }],
        },
        resource: {
          helm_release: {
            redis: [{ chart: 'redis', version: '1.0.0' }],
            nginx: [{ chart: 'nginx', version: '2.0.0' }],
          },
        },
        data: {
          docker_registry_image: { app: [{ name: 'nginx:1.25' }] },
        },
      });
    });

    it('should drop only the invalid values of a single terraform block', async () => {
      const content = codeBlock`
      {
        "terraform": {
          "required_version": 1.5,
          "required_providers": {
            "aws": { "source": "hashicorp/aws", "version": "~> 5.0" },
            "google": { "version": 5 }
          }
        }
      }
      `;

      const res = await parseHCL(content, 'file.tf.json');

      expect(res).toEqual({
        terraform: [
          {
            required_providers: [
              { aws: { source: 'hashicorp/aws', version: '~> 5.0' } },
            ],
          },
        ],
      });
    });

    it('should drop invalid top-level keys and keep the rest', async () => {
      const content = codeBlock`
      {
        "terraform": "oops",
        "module": "oops",
        "resource": 5,
        "data": [1],
        "provider": { "aws": { "version": "~> 4.0" } }
      }
      `;

      const res = await parseHCL(content, 'file.tf.json');

      expect(res).toEqual({
        provider: { aws: [{ version: '~> 4.0' }] },
      });
    });

    it('should drop only the invalid resources', async () => {
      const content = codeBlock`
      {
        "resource": {
          "helm_release": 5,
          "docker_image": { "app": { "name": "nginx:1.25" } },
          "tfe_workspace": {
            "bad": { "terraform_version": 1 },
            "good": { "terraform_version": "1.5.0" }
          },
          "aws_instance": "oops",
          "google_compute_instance": { "vm": { "image": "debian" } }
        }
      }
      `;

      const res = await parseHCL(content, 'file.tf.json');

      expect(res).toEqual({
        resource: {
          docker_image: { app: [{ name: 'nginx:1.25' }] },
          tfe_workspace: { good: [{ terraform_version: '1.5.0' }] },
          google_compute_instance: { vm: [{ image: 'debian' }] },
        },
      });
    });

    it('should normalize nested arrays for kubernetes instances', async () => {
      const nestedKube = codeBlock`
      {
        "resource": {
          "kubernetes_deployment": {
            "foo": [[{ "metadata": { "name": "nested" } }]]
          }
        }
      }
      `;
      const res = await parseHCL(nestedKube, 'file.tf.json');
      expect(res).toMatchObject({
        resource: {
          kubernetes_deployment: {
            foo: [
              {
                metadata: [
                  {
                    name: 'nested',
                  },
                ],
              },
            ],
          },
        },
      });
    });

    it('should wrap single kubernetes instance into array', async () => {
      const singleKube = codeBlock`
      {
        "resource": {
          "kubernetes_deployment": {
            "foo": { "metadata": { "name": "single" } }
          }
        }
      }
      `;
      const res = await parseHCL(singleKube, 'file.tf.json');
      expect(res).toMatchObject({
        resource: {
          kubernetes_deployment: {
            foo: [
              {
                metadata: [
                  {
                    name: 'single',
                  },
                ],
              },
            ],
          },
        },
      });
    });
  });
});
