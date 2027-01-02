import type { DepTypeMetadata } from '../types.ts';

export const knownDepTypes = [
  {
    depType: 'action',
    description:
      'A repository-based action reference in a `uses:` field (e.g. `actions/checkout@v4`)',
  },
  {
    depType: 'workflow',
    description:
      'A reusable workflow referenced in a job-level `uses:` field (e.g. `owner/repo/.github/workflows/release.yml@v1`)',
  },
  {
    depType: 'docker',
    description:
      'A Docker image reference in a `uses:` field (e.g. `uses: docker://alpine:3`), or in the `runs.image:` field of a Docker container action (e.g. `image: docker://alpine:3`)',
  },
  {
    depType: 'container',
    description: "A Docker image specified in a job's `container:` field",
  },
  {
    depType: 'service',
    description: "A Docker image specified in a job's `services:` field",
  },
  {
    depType: 'github-runner',
    description:
      'A GitHub-hosted runner version in a `runs-on:` field (e.g. `ubuntu-24.04`)',
  },
  {
    depType: 'blacksmith-runner',
    description:
      'A Blacksmith Ubuntu runner version in a `runs-on:` field (e.g. `blacksmith-4vcpu-ubuntu-2404-arm`)',
  },
  {
    depType: 'uses-with',
    description:
      'A language/runtime version passed as an input to a versioned action (e.g. `node-version` for `actions/setup-node`)',
  },
] as const satisfies readonly DepTypeMetadata[];
