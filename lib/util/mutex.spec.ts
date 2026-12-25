import { acquireLock, getMutex, isTimeout } from './mutex.ts';

vi.unmock('./mutex.ts');

describe('util/mutex', () => {
  describe('getMutex', () => {
    it('returns mutex with default namespace', () => {
      expect(getMutex('test')).toBeDefined();
    });
  });

  describe('acquireLock', () => {
    afterEach(() => {
      getMutex('test').release();
    });

    it('return lock function with default namespace', async () => {
      await expect(acquireLock('test')).resolves.toBeFunction();
    });

    it('should lock if already used', async () => {
      const mutex = getMutex('test');
      const releaseLock = await acquireLock('test');
      expect(mutex.isLocked()).toBeTrue();
      releaseLock();
      expect(mutex.isLocked()).toBeFalse();
    });
  });

  describe('isTimeout', () => {
    afterEach(() => {
      getMutex('timeout').release();
    });

    it('returns true for a lock timeout', async () => {
      await acquireLock('timeout');
      const err = await acquireLock('timeout', undefined, 1).catch(
        (e: unknown) => e,
      );
      expect(isTimeout(err)).toBeTrue();
    });

    it('returns false for other errors', () => {
      expect(isTimeout(new Error('timeout'))).toBeFalse();
    });
  });
});
