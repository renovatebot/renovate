import {
  isDevEnginesDepType,
  isPackageManagerDepType,
  isToolDepType,
  isToolOrVoltaDepType,
} from './dep-types.ts';

describe('modules/manager/npm/dep-types', () => {
  it.each`
    depType                        | packageManager | devEngines | tool     | toolOrVolta
    ${'engines'}                   | ${false}       | ${false}   | ${true}  | ${true}
    ${'packageManager'}            | ${true}        | ${false}   | ${true}  | ${true}
    ${'devEngines.runtime'}        | ${false}       | ${true}    | ${true}  | ${true}
    ${'devEngines.packageManager'} | ${true}        | ${true}    | ${true}  | ${true}
    ${'dependencies'}              | ${false}       | ${false}   | ${false} | ${false}
    ${'volta'}                     | ${false}       | ${false}   | ${false} | ${true}
    ${undefined}                   | ${false}       | ${false}   | ${false} | ${false}
  `(
    'classifies $depType',
    ({ depType, packageManager, devEngines, tool, toolOrVolta }) => {
      expect(isPackageManagerDepType(depType)).toBe(packageManager);
      expect(isDevEnginesDepType(depType)).toBe(devEngines);
      expect(isToolDepType(depType)).toBe(tool);
      expect(isToolOrVoltaDepType(depType)).toBe(toolOrVolta);
    },
  );
});
