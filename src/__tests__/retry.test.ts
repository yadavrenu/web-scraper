import { withRetry } from '../utils';

// Mock the logger so no file I/O happens during tests
jest.mock('../logger', () => ({
  logInfo: jest.fn(),
  logError: jest.fn(),
  logWarn: jest.fn(),
  initLogger: jest.fn(),
}));

describe('withRetry()', () => {
  it('returns the result immediately on first success', async () => {
    const fn = jest.fn().mockResolvedValue('ok');
    const result = await withRetry(fn, 'test', 3, 0);
    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries on failure and returns on eventual success', async () => {
    let calls = 0;
    const fn = jest.fn().mockImplementation(async () => {
      calls++;
      if (calls < 3) throw new Error('transient');
      return 'success-after-retries';
    });
    const result = await withRetry(fn, 'test', 3, 0);
    expect(result).toBe('success-after-retries');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('throws the last error after exhausting all retries', async () => {
    const fn = jest.fn().mockRejectedValue(new Error('permanent'));
    await expect(withRetry(fn, 'test', 3, 0)).rejects.toThrow('permanent');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('does not retry when maxRetries is 1', async () => {
    const fn = jest.fn().mockRejectedValue(new Error('fail'));
    await expect(withRetry(fn, 'test', 1, 0)).rejects.toThrow('fail');
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
