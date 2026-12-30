import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({ getClient: vi.fn(), captureEvent: vi.fn() }));
vi.mock('@sentry/nextjs', () => ({ getClient: sdk.getClient }));

const key = 'jaco_driver_session_events';
const dsn = 'https://0123456789abcdef0123456789abcdef@sentry.jacochef.ru/3';
let report: typeof import('./sessionDiagnostics').reportSessionEvent;

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', dsn);
  window.sessionStorage.clear();
  const { errorMonitoringOptions } = await import('@/shared/lib/monitoring/sentry');
  sdk.getClient.mockReturnValue({
    getOptions: () => errorMonitoringOptions(dsn),
    captureEvent: sdk.captureEvent,
  });
  report = (await import('./sessionDiagnostics')).reportSessionEvent;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('session diagnostics', () => {
  it('keeps ordinary transitions and login input errors local', async () => {
    report('startup', 'no_token');
    report('startup', 'explicit');
    report('logout', 'manual');
    report('login', 'rejected', 401);
    report('login', 'failed', 422);
    report('reconnect', 'recovered');
    await vi.dynamicImportSettled();
    expect(sdk.getClient).not.toHaveBeenCalled();
    expect(JSON.parse(window.sessionStorage.getItem(key)!)).toHaveLength(6);
  });

  it('rebuilds stored entries from known fields and rejects arbitrary input', async () => {
    window.sessionStorage.setItem(
      key,
      JSON.stringify([
        { at: 1, stage: 'logout', reason: 'manual', extra: 'private' },
        { at: 2, stage: 'private', reason: 'failed' },
        null,
      ])
    );
    report('private' as never, 'failed');
    report('startup', 'private' as never);
    report('refresh', 'temporary', 'private' as never);
    await vi.dynamicImportSettled();
    expect(JSON.parse(window.sessionStorage.getItem(key)!)).toEqual([
      { at: 1, stage: 'logout', reason: 'manual', status: null },
      { at: expect.any(Number), stage: 'refresh', reason: 'temporary', status: null },
    ]);
    expect(sdk.captureEvent).toHaveBeenCalledTimes(1);
    expect(sdk.captureEvent).toHaveBeenCalledWith({
      logger: 'driver.session',
      message: 'driver.session',
      level: 'warning',
      fingerprint: ['driver.session', 'refresh', 'temporary', 'null', expect.any(String)],
      tags: { stage: 'refresh', reason: 'temporary', status: null },
    });
  });

  it('coalesces repeated failures and bounds both sends per minute and local history', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100_000);
    report('refresh', 'rejected', 401);
    report('refresh', 'rejected', 401);
    report('refresh', 'recovered');
    report('refresh', 'rejected', 401);
    for (let code = 500; code < 520; code++) report('login_profile', 'temporary', code);
    await vi.dynamicImportSettled();
    expect(sdk.captureEvent).toHaveBeenCalledTimes(4);
    expect(JSON.parse(window.sessionStorage.getItem(key)!)).toHaveLength(12);
    clock.mockReturnValue(160_000);
    report('refresh', 'rejected', 401);
    await vi.dynamicImportSettled();
    expect(sdk.captureEvent).toHaveBeenCalledTimes(5);
  });

  it('does not send to an unfiltered client or an unapproved DSN', async () => {
    sdk.getClient.mockReturnValue({
      getOptions: () => ({ dsn }),
      captureEvent: sdk.captureEvent,
    });
    report('sso', 'invalid_callback');
    await vi.dynamicImportSettled();
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://0123456789abcdef@example.invalid/3');
    report('login', 'rate_limit', 429);
    await vi.dynamicImportSettled();
    expect(sdk.getClient).toHaveBeenCalledTimes(1);
    expect(sdk.captureEvent).not.toHaveBeenCalled();
  });

  it('stays safe and rate-limited with blocked storage and a broken SDK', async () => {
    const fail = () => {
      throw new Error('synthetic failure');
    };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(fail);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(fail);
    sdk.captureEvent.mockImplementation(fail);
    report('reconnect', 'network');
    report('reconnect', 'network');
    await vi.dynamicImportSettled();
    expect(sdk.captureEvent).toHaveBeenCalledTimes(1);
  });
});
