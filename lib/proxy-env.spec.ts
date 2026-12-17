import { logger } from './logger/index.ts';
import { normalizeProxyUrl, validateProxyEnv } from './proxy-env.ts';

describe('proxy-env', () => {
  const processExitSpy = vi.spyOn(process, 'exit');

  beforeEach(() => {
    processExitSpy.mockImplementation(() => undefined as never);
  });

  describe('normalizeProxyUrl', () => {
    it.each`
      value                                       | expected
      ${'http://proxy.example.com:3128'}          | ${'http://proxy.example.com:3128'}
      ${'http://proxy.example.com:3128\n'}        | ${'http://proxy.example.com:3128'}
      ${' \thttps://proxy.example.com\r\n'}       | ${'https://proxy.example.com'}
      ${'HTTP://proxy.example.com'}               | ${'http://proxy.example.com'}
      ${'Https://User:PW@proxy.example.com/Path'} | ${'https://User:PW@proxy.example.com/Path'}
      ${'SOCKS5://proxy.example.com'}             | ${'SOCKS5://proxy.example.com'}
      ${'User:PW@proxy.example.com'}              | ${'User:PW@proxy.example.com'}
    `(
      'normalizes $value',
      ({ value, expected }: { value: string; expected: string }) => {
        expect(normalizeProxyUrl(value)).toBe(expected);
      },
    );
  });

  describe('validateProxyEnv', () => {
    it.each`
      value
      ${'http://proxy.example.com'}
      ${'http://proxy.example.com:8080/'}
      ${'https://proxy.example.com:8443'}
      ${'http://user:p%40ss@proxy.example.com:3128/path'}
      ${'http://127.0.0.1:3128'}
      ${'http://[::1]:3128'}
      ${'http://proxy.example.com:3128\n'}
      ${' https://proxy.example.com '}
      ${'HTTP://proxy.example.com'}
    `('accepts $value', ({ value }: { value: string }) => {
      validateProxyEnv({ HTTP_PROXY: value, HTTPS_PROXY: value }, 'fatal');
      validateProxyEnv({ HTTP_PROXY: value, HTTPS_PROXY: value }, 'warn');

      expect(logger.fatal).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
      expect(processExitSpy).not.toHaveBeenCalled();
    });

    it('ignores unset and empty values and NO_PROXY', () => {
      validateProxyEnv({ HTTP_PROXY: '', NO_PROXY: 'socks5://proxy' }, 'fatal');

      expect(logger.fatal).not.toHaveBeenCalled();
      expect(processExitSpy).not.toHaveBeenCalled();
    });

    it.each`
      value                                        | problem
      ${'socks5://proxy.example.com:1080'}         | ${'the proxy URL must start with http:// or https://'}
      ${'proxy.example.com:8080'}                  | ${'the proxy URL must start with http:// or https://'}
      ${'127.0.0.1:3128'}                          | ${'the proxy URL must start with http:// or https://'}
      ${'user:s3cr3t@proxy.example.com'}           | ${'the proxy URL must start with http:// or https://'}
      ${' '}                                       | ${'the proxy URL must start with http:// or https://'}
      ${'http://proxy.example.com\r\nX-Header: 1'} | ${'the proxy URL must not contain line breaks'}
      ${'http://proxy\n.example.com'}              | ${'the proxy URL must not contain line breaks'}
      ${'http://[proxy.example.com'}               | ${'the proxy URL cannot be parsed'}
      ${'http://user:s3cr3t@'}                     | ${'the proxy URL cannot be parsed'}
    `(
      'stops for HTTPS_PROXY=$value',
      ({ value, problem }: { value: string; problem: string }) => {
        validateProxyEnv(
          { HTTP_PROXY: 'http://proxy.example.com', HTTPS_PROXY: value },
          'fatal',
        );

        expect(vi.mocked(logger.fatal).mock.calls).toEqual([
          [{ variable: 'HTTPS_PROXY', problem }, 'Invalid proxy URL'],
        ]);
        expect(logger.warn).not.toHaveBeenCalled();
        expect(processExitSpy).toHaveBeenCalledExactlyOnceWith(1);
      },
    );

    it('reports every invalid variable before stopping', () => {
      validateProxyEnv(
        {
          HTTP_PROXY: 'socks5://proxy.example.com',
          HTTPS_PROXY: 'http://[proxy.example.com',
        },
        'fatal',
      );

      expect(vi.mocked(logger.fatal).mock.calls).toEqual([
        [
          {
            variable: 'HTTP_PROXY',
            problem: 'the proxy URL must start with http:// or https://',
          },
          'Invalid proxy URL',
        ],
        [
          {
            variable: 'HTTPS_PROXY',
            problem: 'the proxy URL cannot be parsed',
          },
          'Invalid proxy URL',
        ],
      ]);
      expect(processExitSpy).toHaveBeenCalledExactlyOnceWith(1);
    });

    it('warns about every invalid variable without stopping', () => {
      validateProxyEnv(
        {
          HTTP_PROXY: 'socks5://user:s3cr3t@proxy.example.com',
          HTTPS_PROXY: 'http://proxy\n.example.com',
        },
        'warn',
      );

      expect(vi.mocked(logger.warn).mock.calls).toEqual([
        [
          {
            variable: 'HTTP_PROXY',
            problem: 'the proxy URL must start with http:// or https://',
          },
          'Invalid proxy URL - Renovate v46 will stop at startup on it',
        ],
        [
          {
            variable: 'HTTPS_PROXY',
            problem: 'the proxy URL must not contain line breaks',
          },
          'Invalid proxy URL - Renovate v46 will stop at startup on it',
        ],
      ]);
      expect(logger.fatal).not.toHaveBeenCalled();
      expect(processExitSpy).not.toHaveBeenCalled();
    });
  });
});
