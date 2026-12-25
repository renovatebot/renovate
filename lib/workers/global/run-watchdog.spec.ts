import { logger } from '~test/util.ts';
import { onBeforeExit, setActiveRepository } from './run-watchdog.ts';

describe('workers/global/run-watchdog', () => {
  let exitCode: typeof process.exitCode;

  beforeEach(() => {
    exitCode = process.exitCode;
    process.exitCode = undefined;
    setActiveRepository(undefined);
  });

  afterEach(() => {
    process.exitCode = exitCode;
  });

  it('fails the process when the event loop drains during a repository run', () => {
    setActiveRepository('some/repo');

    onBeforeExit();

    expect(process.exitCode).toBe(1);
    expect(logger.logger.fatal).toHaveBeenCalledWith(
      { repository: 'some/repo' },
      'Repository run aborted: the event loop drained while the run was still in progress',
    );
  });

  it('reports a drained run only once', () => {
    setActiveRepository('some/repo');

    onBeforeExit();
    onBeforeExit();

    expect(logger.logger.fatal).toHaveBeenCalledTimes(1);
  });

  it('leaves the exit code alone when no repository run is in progress', () => {
    onBeforeExit();

    expect(process.exitCode).toBeUndefined();
    expect(logger.logger.fatal).not.toHaveBeenCalled();
  });

  it('leaves the exit code alone once the repository run has settled', () => {
    setActiveRepository('some/repo');
    setActiveRepository(undefined);

    onBeforeExit();

    expect(process.exitCode).toBeUndefined();
    expect(logger.logger.fatal).not.toHaveBeenCalled();
  });
});
