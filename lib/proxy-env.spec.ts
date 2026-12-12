import { logger } from './logger/index.ts';
import { validateProxyEnv } from './proxy-env.ts';

describe('proxy-env', () => {
  const processExitSpy = vi.spyOn(process, 'exit');

  beforeEach(() => {
    processExitSpy.mockImplementation(() => undefined as never);
  });

  it.each`
    value
    ${'http://proxy.example.com'}
    ${'http://proxy.example.com:8080/'}
    ${'https://proxy.example.com:8443'}
    ${'http://user:p%40ss@proxy.example.com:3128/path'}
    ${'http://127.0.0.1:3128'}
    ${'http://[::1]:3128'}
  `('accepts $value', ({ value }: { value: string }) => {
    validateProxyEnv({ HTTP_PROXY: value, HTTPS_PROXY: value });

    expect(logger.fatal).not.toHaveBeenCalled();
    expect(processExitSpy).not.toHaveBeenCalled();
  });

  it('ignores unset and empty values and NO_PROXY', () => {
    validateProxyEnv({ HTTP_PROXY: '', NO_PROXY: 'socks5://proxy' });

    expect(logger.fatal).not.toHaveBeenCalled();
    expect(processExitSpy).not.toHaveBeenCalled();
  });

  it.each`
    value                                        | problem
    ${'socks5://proxy.example.com:1080'}         | ${'the proxy URL must start with http:// or https://'}
    ${'proxy.example.com:8080'}                  | ${'the proxy URL must start with http:// or https://'}
    ${'127.0.0.1:3128'}                          | ${'the proxy URL must start with http:// or https://'}
    ${'user:s3cr3t@proxy.example.com'}           | ${'the proxy URL must start with http:// or https://'}
    ${'HTTP://proxy.example.com'}                | ${'the proxy URL must start with http:// or https://'}
    ${'http://proxy.example.com\r\nX-Header: 1'} | ${'the proxy URL must not contain line breaks'}
    ${'http://proxy.example.com\n'}              | ${'the proxy URL must not contain line breaks'}
    ${'http://[proxy.example.com'}               | ${'the proxy URL cannot be parsed'}
    ${'http://user:s3cr3t@'}                     | ${'the proxy URL cannot be parsed'}
  `(
    'stops for HTTPS_PROXY=$value',
    ({ value, problem }: { value: string; problem: string }) => {
      validateProxyEnv({
        HTTP_PROXY: 'http://proxy.example.com',
        HTTPS_PROXY: value,
      });

      expect(vi.mocked(logger.fatal).mock.calls).toEqual([
        [`Invalid HTTPS_PROXY: ${problem}`],
      ]);
      expect(processExitSpy).toHaveBeenCalledExactlyOnceWith(1);
    },
  );

  it('reports every invalid variable before stopping', () => {
    validateProxyEnv({
      HTTP_PROXY: 'socks5://proxy.example.com',
      HTTPS_PROXY: 'http://[proxy.example.com',
    });

    expect(vi.mocked(logger.fatal).mock.calls).toEqual([
      ['Invalid HTTP_PROXY: the proxy URL must start with http:// or https://'],
      ['Invalid HTTPS_PROXY: the proxy URL cannot be parsed'],
    ]);
    expect(processExitSpy).toHaveBeenCalledExactlyOnceWith(1);
  });
});
