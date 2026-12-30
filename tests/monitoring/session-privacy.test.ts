import { describe, expect, it, vi } from 'vitest';
import * as Sentry from '@sentry/browser';
import type { Envelope, EventHint } from '@sentry/core';
import { errorMonitoringOptions } from '@/shared/lib/monitoring/sentry';

import { reportSessionEvent } from '@/features/auth/model/sessionDiagnostics';
vi.mock('@sentry/nextjs', async () => ({ getClient: (await import('@sentry/browser')).getClient }));

const dsn = 'https://0123456789abcdef0123456789abcdef@sentry.jacochef.ru/3';
const options = errorMonitoringOptions(dsn);

describe('session diagnostics output boundary', () => {
  it('rejects unknown categories and drops invalid status values', () => {
    const hint: EventHint = { attachments: [{ filename: 'private.txt', data: 'private' }] };
    expect(
      options.beforeSend(
        {
          type: undefined,
          logger: 'driver.session',
          message: 'private',
          tags: { stage: 'private' },
        },
        hint
      )
    ).toBeNull();
    expect(hint.attachments).toEqual([]);
    for (const status of [99, 600, 401.1, NaN, Infinity, '503', 'private']) {
      const event = options.beforeSend(
        {
          type: undefined,
          message: 'driver.session',
          tags: { stage: 'refresh', reason: 'failed', status },
        },
        {}
      );
      expect(event?.tags).toEqual({ stage: 'refresh', reason: 'failed' });
    }
  });

  it('sends only fixed session fields and SDK metadata through the browser transport', async () => {
    const envelopes: Envelope[] = [];
    const client = Sentry.init({
      ...options,
      transport: () => ({
        send: async (envelope) => {
          envelopes.push(envelope);
          return { statusCode: 200 };
        },
        flush: async () => true,
      }),
    });
    try {
      client?.captureEvent(
        {
          logger: 'driver.session',
          message: 'private text',
          tags: { stage: 'sso_profile', reason: 'temporary', status: 503, other: 'private' },
          user: { id: 'private' },
          request: { url: 'https://example.invalid/private?token=private' },
          transaction: '/private',
          breadcrumbs: [{ category: 'navigation', data: { to: '/private' } }],
          extra: { value: 'private' },
          contexts: { browser: { name: 'private' } },
          fingerprint: ['private'],
        },
        { attachments: [{ filename: 'private.txt', data: 'private' }] }
      );
      expect(await client?.flush(2000)).toBe(true);
      const items = envelopes.flatMap<Envelope[1][number]>(([, payload]) => payload);
      expect(items.map(([header]) => header.type)).toEqual(['event']);
      const event = items[0][1] as Sentry.Event;
      expect(event.message).toBe('driver.session');
      expect(event.level).toBe('warning');
      expect(event.tags).toEqual({ stage: 'sso_profile', reason: 'temporary', status: 503 });
      expect(event.fingerprint).toEqual(['driver.session', 'sso_profile', 'temporary']);
      expect(event.sdk?.settings).toMatchObject({ infer_ip: 'never' });
      for (const key of ['user', 'request', 'contexts', 'transaction', 'breadcrumbs', 'extra']) {
        expect(event).not.toHaveProperty(key);
      }
      expect(JSON.stringify(envelopes)).not.toMatch(/private|example\.invalid/);
    } finally {
      await client?.close(2000);
    }
  });
  it('preserves a rejection immediately following a temporary failure through SDK deduplication', async () => {
    const events: Sentry.Event[] = [];
    const client = Sentry.init({
      ...options,
      transport: () => ({
        send: async (envelope) => {
          for (const [header, data] of envelope[1])
            if (header.type === 'event') events.push(data as Sentry.Event);
          return { statusCode: 200 };
        },
        flush: async () => true,
      }),
    });
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', dsn);
    try {
      reportSessionEvent('startup', 'temporary', 503);
      reportSessionEvent('startup', 'rejected', 401);
      await vi.dynamicImportSettled();
      expect(await client?.flush(2000)).toBe(true);
      expect(events.map((e) => e.tags?.status)).toEqual([503, 401]);
      expect(events.map((e) => e.fingerprint)).toEqual([
        ['driver.session', 'startup', 'temporary'],
        ['driver.session', 'startup', 'rejected'],
      ]);
    } finally {
      vi.unstubAllEnvs();
      await client?.close(2000);
    }
  });
});
