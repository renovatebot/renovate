import { getPnpmOverridePackageName } from './override-selector.ts';

describe('modules/manager/npm/extract/common/override-selector', () => {
  it.each`
    key                                | expected
    ${'leaf@'}                         | ${'leaf'}
    ${'  top@>=1> @scope/leaf:peer  '} | ${'@scope/leaf'}
    ${'leaf@1 || >2'}                  | ${'leaf'}
    ${'leaf@1||>2'}                    | ${'leaf'}
    ${'@scope/*:optional'}             | ${'@scope/*'}
    ${'top:peer>leaf'}                 | ${null}
    ${'top@1:prod>leaf'}               | ${null}
    ${'top>@scope/.leaf'}              | ${null}
    ${'top>middle>leaf'}               | ${null}
    ${'top@>1>leaf@>2:prod'}           | ${'leaf'}
    ${'top@\t>leaf'}                   | ${null}
    ${'top>leaf@'}                     | ${null}
    ${'leaf@:peer'}                    | ${null}
    ${'@scope/*@'}                     | ${null}
    ${'leaf@npm:alias'}                | ${null}
    ${'NODE_MODULES'}                  | ${null}
    ${'not a name>leaf'}               | ${null}
    ${'top>not a name'}                | ${null}
  `('parses $key', ({ key, expected }) => {
    expect(getPnpmOverridePackageName(key)).toBe(expected);
  });
});
