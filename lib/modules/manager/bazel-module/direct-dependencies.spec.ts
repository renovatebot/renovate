import { codeBlock } from 'common-tags';
import type { Upgrade } from '../types.ts';
import { getDirectDependencyChanges } from './direct-dependencies.ts';

const content = codeBlock`
  bazel_dep(name = "alpha", version = "1.1")
  bazel_dep(
    name = "bravo",
    version = "1.0", # Comments do not affect literal arguments.
    repo_name = "alias_b",
  )
  bazel_dep(name="charlie",version="1.9")
`;

const alpha = { name: 'alpha', version: '1.1', apparentName: 'alpha' };
const bravo = {
  name: 'bravo',
  originalVersion: '1.0',
  version: '1.1',
  apparentName: 'alias_b',
};
const charlie = { name: 'charlie', originalVersion: '1.9', version: '1.10' };

function graph(...dependencies: unknown[]): string {
  return JSON.stringify({ key: '<root>', root: true, dependencies });
}

describe('modules/manager/bazel-module/direct-dependencies', () => {
  it('uses the module name for an aliased dependency', () => {
    const updatedDeps: Upgrade[] = [{ depName: 'alpha', newValue: '1.1' }];

    const result = getDirectDependencyChanges(
      graph(alpha, bravo),
      content,
      updatedDeps,
    );

    expect(result).toEqual([
      { depName: 'bravo', currentValue: '1.0', newValue: '1.1' },
    ]);
  });

  it('collects every increase to a root dependency', () => {
    const stdout = graph(
      { ...alpha, originalVersion: '1.1', dependencies: [charlie] },
      { name: 'unrelated_local_override', version: '' },
      bravo,
      charlie,
    );
    const candidate = codeBlock`
      ${content}
      include("//:extra.MODULE.bazel")
      single_version_override(module_name = "alpha", patches = ["//:alpha.patch"])
    `;

    const result = getDirectDependencyChanges(stdout, candidate, []);

    expect(result).toEqual([
      { depName: 'bravo', currentValue: '1.0', newValue: '1.1' },
      { depName: 'charlie', currentValue: '1.9', newValue: '1.10' },
    ]);
  });

  it('ignores unchanged direct entries and transitive mismatches', () => {
    const stdout = graph(
      { ...alpha, dependencies: [bravo] },
      { ...charlie, version: charlie.originalVersion },
    );

    const result = getDirectDependencyChanges(stdout, content, []);

    expect(result).toBeNull();
  });

  it('keeps a versionless local module out of a repair', () => {
    const candidate = codeBlock`
      ${content}
      bazel_dep(name = "local_only", version = "")
      local_path_override(module_name = "local_only", path = "./local_only")
    `;
    const stdout = graph(bravo, { name: 'local_only', version: '' });

    const result = getDirectDependencyChanges(stdout, candidate, []);

    expect(result).toEqual([
      { depName: 'bravo', currentValue: '1.0', newValue: '1.1' },
    ]);
  });

  it('ignores similarly named repository rule calls', () => {
    const candidate = `${content}\ncustom_bazel_dep(name = "other", version = "1.0")`;

    const result = getDirectDependencyChanges(graph(bravo), candidate, []);

    expect(result).toEqual([
      { depName: 'bravo', currentValue: '1.0', newValue: '1.1' },
    ]);
  });

  it('ignores extension tags named bazel_dep', () => {
    const candidate = codeBlock`
      bazel_dep(name = "bravo", version = "1.0", repo_name = "alias_b")
      ext.bazel_dep(name = "charlie", version = "1.9")
    `;

    const result = getDirectDependencyChanges(
      graph(bravo, charlie),
      candidate,
      [],
    );

    expect(result).toBeNull();
  });

  it.each`
    declaration                                                                                 | selected
    ${'single_version_override(module_name = "charlie", version = "1.10")'}                     | ${'1.10'}
    ${'local_path_override(module_name = "charlie", path = "vendor/charlie")'}                  | ${''}
    ${'archive_override(module_name = "charlie", urls = ["https://example.com"])'}              | ${''}
    ${'git_override(module_name = "charlie", remote = "https://example.com", commit = "1234")'} | ${''}
  `('ignores a version forced by $declaration', ({ declaration, selected }) => {
    const stdout = graph(bravo, { ...charlie, version: selected });
    const candidate = `${content}\n${declaration}`;

    const result = getDirectDependencyChanges(stdout, candidate, []);

    expect(result).toEqual([
      { depName: 'bravo', currentValue: '1.0', newValue: '1.1' },
    ]);
  });

  it.each`
    scenario                         | stdout
    ${'a diagnostic string'}         | ${'Direct dependency bravo should be 1.1'}
    ${'a missing root marker'}       | ${JSON.stringify({ key: '<root>', dependencies: [bravo] })}
    ${'a missing root key'}          | ${JSON.stringify({ root: true, dependencies: [bravo] })}
    ${'a non-root graph'}            | ${JSON.stringify({ key: 'other@1.0', root: false, dependencies: [bravo] })}
    ${'a missing dependencies list'} | ${JSON.stringify({ key: '<root>', root: true })}
    ${'a missing version'}           | ${graph(bravo, { name: 'charlie', originalVersion: '1.9' })}
    ${'an invalid original version'} | ${graph(bravo, { ...charlie, originalVersion: '1.*' })}
    ${'an invalid selected version'} | ${graph(bravo, { ...charlie, version: '1.*' })}
    ${'an empty original version'}   | ${graph(bravo, { ...charlie, originalVersion: '' })}
    ${'an empty selected version'}   | ${graph(bravo, { ...charlie, version: '' })}
    ${'a lower selected version'}    | ${graph(bravo, { ...charlie, version: '1.8' })}
    ${'equal version precedence'}    | ${graph(bravo, { ...charlie, version: '1.9+meta' })}
    ${'a duplicate graph entry'}     | ${graph(bravo, { name: 'bravo', version: '1.0' })}
    ${'an unknown module name'}      | ${graph(bravo, { ...charlie, name: 'delta', apparentName: 'charlie' })}
    ${'a stale original version'}    | ${graph(bravo, { ...charlie, originalVersion: '1.8' })}
    ${'a higher declared version'}   | ${graph(bravo, { ...charlie, originalVersion: '1.7', version: '1.8' })}
  `('rejects the full set with $scenario', ({ stdout }: { stdout: string }) => {
    const result = getDirectDependencyChanges(stdout, content, []);

    expect(result).toBeNull();
  });

  it('rejects any further change to a planned dependency', () => {
    const updatedDeps: Upgrade[] = [{ depName: 'charlie', newValue: '1.9' }];

    const result = getDirectDependencyChanges(
      graph(bravo, charlie),
      content,
      updatedDeps,
    );

    expect(result).toBeNull();
  });

  it.each`
    scenario                         | declaration
    ${'another declaration'}         | ${'bazel_dep(name = "charlie", version = "1.8", repo_name = "other_c")'}
    ${'a single version override'}   | ${'single_version_override(module_name = "charlie", version = "1.9")'}
    ${'a registry override'}         | ${'single_version_override(module_name = "charlie", registry = "https://example.com")'}
    ${'a patch-only override'}       | ${'single_version_override(module_name = "charlie", patches = ["//:charlie.patch"])'}
    ${'a multiple version override'} | ${'multiple_version_override(module_name = "charlie", versions = ["1.9", "1.10"])'}
    ${'a git override'}              | ${'git_override(module_name = "charlie", remote = "https://example.com/charlie", commit = "1234")'}
    ${'an archive override'}         | ${'archive_override(module_name = "charlie", urls = ["https://example.com/charlie.tar.gz"])'}
    ${'a local path override'}       | ${'local_path_override(module_name = "charlie", path = "vendor/charlie")'}
    ${'an unknown override target'}  | ${'single_version_override(module_name = "char" + "lie", version = "1.9")'}
    ${'a computed duplicate name'}   | ${'bazel_dep(name = "char" + "lie", version = "1.8", repo_name = "other_c")'}
  `(
    'rejects the full set with $scenario for a required module',
    ({ declaration }: { declaration: string }) => {
      const result = getDirectDependencyChanges(
        graph(bravo, charlie),
        `${content}\n${declaration}`,
        [],
      );

      expect(result).toBeNull();
    },
  );

  it.each`
    version
    ${'VERSION'}
    ${'"1.9" + ""'}
  `(
    'rejects a computed version ($version)',
    ({ version }: { version: string }) => {
      const candidate = codeBlock`
      VERSION = "1.9"
      bazel_dep(name = "bravo", version = "1.0", repo_name = "alias_b")
      bazel_dep(name = "charlie", version = ${version})
    `;

      const result = getDirectDependencyChanges(
        graph(bravo, charlie),
        candidate,
        [],
      );

      expect(result).toBeNull();
    },
  );
});
