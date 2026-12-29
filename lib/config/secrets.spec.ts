import {
  CONFIG_SECRETS_INVALID,
  CONFIG_VALIDATION,
  CONFIG_VARIABLES_INVALID,
} from '../constants/error-messages.ts';
import { setCustomEnv } from '../util/env.ts';
import { getConfig } from './defaults.ts';
import {
  applyEnvToGlobalHostRules,
  applySecretsAndVariablesToConfig,
  validateConfigSecretsAndVariables,
} from './secrets.ts';

describe('config/secrets', () => {
  describe('validateConfigSecretsAndVariables(config)', () => {
    it('works with default config', () => {
      expect(() =>
        validateConfigSecretsAndVariables(getConfig()),
      ).not.toThrow();
    });

    it('returns if no secrets/variables', () => {
      expect(validateConfigSecretsAndVariables({})).toBeUndefined();
    });

    it('throws for invalid secret name', () => {
      expect(() =>
        validateConfigSecretsAndVariables({
          secrets: { '123': 'abc' },
        }),
      ).toThrow(CONFIG_SECRETS_INVALID);
    });

    it('throws for invalid variable name', () => {
      expect(() =>
        validateConfigSecretsAndVariables({
          variables: { '123': 'abc' },
        }),
      ).toThrow(CONFIG_VARIABLES_INVALID);
    });

    it('throws for secrets in repositories', () => {
      expect(() =>
        // oxlint-disable-next-line renovate/prefer-partial-in-specs -- intentionally invalid secret value type
        validateConfigSecretsAndVariables({
          repositories: [{ repository: 'x/y', secrets: { abc: 123 } }],
        } as any),
      ).toThrow(CONFIG_SECRETS_INVALID);
    });

    it('throws for variables in repositories', () => {
      expect(() =>
        // oxlint-disable-next-line renovate/prefer-partial-in-specs -- intentionally invalid variable value type
        validateConfigSecretsAndVariables({
          repositories: [{ repository: 'x/y', variables: { abc: 123 } }],
        } as any),
      ).toThrow(CONFIG_VARIABLES_INVALID);
    });
  });

  describe('applySecretsAndVariablesToConfig(config)', () => {
    it('replaces both secrets and variables', () => {
      const config = {
        secrets: { TOKEN: 'secret123' },
        variables: { MANAGER: 'npm' },
        hostRules: [
          {
            hostType: '{{ variables.MANAGER }}',
            token: '{{ secrets.TOKEN }}',
          },
        ],
      };
      const result = applySecretsAndVariablesToConfig({ config });
      expect(result).toEqual({
        hostRules: [{ hostType: 'npm', token: 'secret123' }],
      });
    });

    it('replaces all secrets and variables', () => {
      const config = {
        secrets: { FOO: 'foo', BAR: 'bar', BAZ: 'baz' },
        variables: { FOO: 'foo', BAR: 'bar', BAZ: 'baz' },
        customEnvVariables: {
          SECRETS: '{{ secrets.FOO }} {{ secrets.BAR }} {{ secrets.BAZ }}',
          VARIABLES:
            '{{ variables.FOO }} {{ variables.BAR }} {{ variables.BAZ }}',
        },
      };
      const result = applySecretsAndVariablesToConfig({ config });
      expect(result).toEqual({
        customEnvVariables: {
          SECRETS: 'foo bar baz',
          VARIABLES: 'foo bar baz',
        },
      });
    });

    it('handles a mix of space characters around the curly braces', () => {
      const config = {
        secrets: { TOKEN: 'secret123' },
        variables: { MANAGER: 'npm' },
        hostRules: [
          {
            hostType: '{{variables.MANAGER   }}',
            token: '{{secrets.TOKEN}}',
          },
        ],
      };
      const result = applySecretsAndVariablesToConfig({ config });
      expect(result).toEqual({
        hostRules: [{ hostType: 'npm', token: 'secret123' }],
      });
    });

    it('does not handle non-space characters around the curly braces', () => {
      const config = {
        secrets: { TOKEN: 'secret123' },
        variables: { MANAGER: 'npm' },
        hostRules: [
          {
            hostType: '{{variables.MANAGER   }}',
            token: '{{\tsecrets.token\t}}',
          },
        ],
      };
      const result = applySecretsAndVariablesToConfig({ config });
      expect(result).toEqual({
        hostRules: [{ hostType: 'npm', token: '{{\tsecrets.token\t}}' }],
      });
    });

    it('preserves secrets and variables if delete flags are false', () => {
      const config = {
        secrets: { TOKEN: 'secret123' },
        variables: { MANAGER: 'npm' },
        hostRules: [
          {
            hostType: '{{ variables.MANAGER }}',
            token: '{{ secrets.TOKEN }}',
          },
        ],
      };
      const result = applySecretsAndVariablesToConfig({
        config,
        deleteSecrets: false,
        deleteVariables: false,
      });
      expect(result).toEqual({
        secrets: { TOKEN: 'secret123' },
        variables: { MANAGER: 'npm' },
        hostRules: [{ hostType: 'npm', token: 'secret123' }],
      });
    });

    it('throws if secret is missing', () => {
      const config = {
        hostRules: [{ token: '{{ secrets.MISSING_SECRET }}' }],
      };
      expect(() => applySecretsAndVariablesToConfig({ config })).toThrow(
        CONFIG_VALIDATION,
      );
    });

    it('does not replace {{ env.X }}', () => {
      setCustomEnv({ EXAMPLE_USER: 'some-user' });
      const config = {
        hostRules: [{ username: '{{ env.EXAMPLE_USER }}' }],
        prHeader: '{{ env.EXAMPLE_USER }}',
      };
      expect(applySecretsAndVariablesToConfig({ config })).toEqual({
        hostRules: [{ username: '{{ env.EXAMPLE_USER }}' }],
        prHeader: '{{ env.EXAMPLE_USER }}',
      });
      setCustomEnv({});
    });

    it('throws if variable is missing', () => {
      const config = {
        hostRules: [{ hostType: '{{ variables.MISSING_VAR }}' }],
      };
      expect(() => applySecretsAndVariablesToConfig({ config })).toThrow(
        CONFIG_VALIDATION,
      );
    });
  });

  describe('applyEnvToGlobalHostRules(hostRules, globalConfig)', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('replaces {{ env.X }} with customEnvVariables values', () => {
      const hostRules = [
        { matchHost: 'example.com', username: '{{ env.EXAMPLE_USER }}' },
        { matchHost: 'example.org', username: '{{env.EXAMPLE_USER}}' },
      ];
      expect(
        applyEnvToGlobalHostRules(hostRules, {
          customEnvVariables: { EXAMPLE_USER: 'some-user' },
        }),
      ).toEqual([
        { matchHost: 'example.com', username: 'some-user' },
        { matchHost: 'example.org', username: 'some-user' },
      ]);
    });

    it('prefers customEnvVariables over process.env', () => {
      vi.stubEnv('HOME', '/home/process');
      const hostRules = [{ username: '{{ env.HOME }}' }];
      expect(applyEnvToGlobalHostRules(hostRules, {})).toEqual([
        { username: '/home/process' },
      ]);
      expect(
        applyEnvToGlobalHostRules(hostRules, {
          customEnvVariables: { HOME: '/home/custom' },
        }),
      ).toEqual([{ username: '/home/custom' }]);
    });

    it('only allows other process.env variables with exposeAllEnv', () => {
      vi.stubEnv('EXAMPLE_USER', 'some-user');
      const hostRules = [{ username: '{{ env.EXAMPLE_USER }}' }];
      expect(() => applyEnvToGlobalHostRules(hostRules, {})).toThrow(
        CONFIG_VALIDATION,
      );
      expect(
        applyEnvToGlobalHostRules(hostRules, { exposeAllEnv: true }),
      ).toEqual([{ username: 'some-user' }]);
    });
  });
});
