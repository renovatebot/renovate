import { logger } from '../../logger/index.ts';

let activeRepository: string | undefined;

/**
 * Records which repository is being run, or `undefined` once its run has settled.
 *
 * Used by `onBeforeExit()` to tell a finished run apart from one whose event loop drained while it was still in progress.
 */
export function setActiveRepository(repository: string | undefined): void {
  activeRepository = repository;
}

/**
 * A `beforeExit` handler that turns a silent mid-run exit into a failure.
 *
 * Node exits once the event loop has no work left, even when a promise that the run awaits was never settled. The run then never resumes, and the process exits with code 0 without any error being logged.
 * If that happens while a repository run is in progress, log it and set a non-zero exit code, so that whatever runs Renovate sees the run as failed.
 */
export function onBeforeExit(): void {
  if (!activeRepository) {
    return;
  }
  const repository = activeRepository;
  // logging may schedule more work, after which `beforeExit` fires again
  activeRepository = undefined;
  logger.fatal(
    { repository },
    'Repository run aborted: the event loop drained while the run was still in progress',
  );
  process.exitCode = 1;
}
