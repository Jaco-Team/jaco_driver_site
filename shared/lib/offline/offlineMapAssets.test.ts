import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  OFFLINE_APP_CACHE_NAME,
  OFFLINE_MAP_ASSET_PATHS,
  OFFLINE_WARMUP_INITIAL_DELAY_MS,
  hasOfflineMapAssets,
  ensureOfflineMapAssets,
  prepareOfflineCabinetPage,
  scheduleOfflineAppWarmup,
  shouldSkipAutomaticOfflineWarmup,
} from './offlineMapAssets';

describe('offline application assets', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', {
      serviceWorker: { controller: { scriptURL: 'https://localhost/sw.js' } },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('checks the map runtime and every offline page shell in one cache', async () => {
    const matchedUrls: string[] = [];
    const match = vi.fn(async (request: Request) => {
      matchedUrls.push(request.url);
      return new Response('cached');
    });
    const open = vi.fn(async () => ({ match }));
    vi.stubGlobal('caches', { open });

    await expect(hasOfflineMapAssets()).resolves.toBe(true);
    expect(open).toHaveBeenCalledWith(OFFLINE_APP_CACHE_NAME);
    for (const [request] of match.mock.calls) {
      expect(match).toHaveBeenCalledWith(request, { ignoreVary: true });
    }

    for (const path of OFFLINE_MAP_ASSET_PATHS) {
      expect(matchedUrls).toContain(new URL(path, window.location.origin).href);
    }
    for (const route of [
      '/list_orders',
      '/map_orders',
      '/price',
      '/graph',
      '/statistics',
      '/settings',
      '/feedback',
    ]) {
      expect(matchedUrls).toContain(new URL(route, window.location.origin).href);
    }
  });

  it('prepares the cabinet HTML and its local scripts without fetching personal data or map assets', async () => {
    const cache = { match: vi.fn(), put: vi.fn() };
    const open = vi.fn(async () => cache);
    vi.stubGlobal('caches', { open });
    const fetchPage = vi.fn(async (request: Request) => {
      if (request.url.endsWith('/lk')) {
        return new Response(
          '<script src="/_next/static/chunks/pages/lk.js"></script><img src="/api/v1/cabinet">'
        );
      }
      return new Response('script');
    });
    vi.stubGlobal('fetch', fetchPage);

    await prepareOfflineCabinetPage();

    expect(open).toHaveBeenCalledWith(OFFLINE_APP_CACHE_NAME);
    const paths = ['/lk', '/_next/static/chunks/pages/lk.js'];
    expect(fetchPage.mock.calls.map(([request]) => new URL(request.url).pathname)).toEqual(paths);
    expect(cache.put.mock.calls.map(([request]) => new URL(request.url).pathname)).toEqual(
      [...paths].reverse()
    );
  });

  it('reports an incomplete cache when any required entry is absent', async () => {
    let calls = 0;
    const match = vi.fn(async () => {
      calls += 1;
      return calls === 1 ? undefined : new Response('cached');
    });
    vi.stubGlobal('caches', { open: vi.fn(async () => ({ match })) });

    await expect(hasOfflineMapAssets()).resolves.toBe(false);
  });

  it('does not treat cached page HTML as sufficient when its script was evicted', async () => {
    const match = vi.fn(async (request: Request) => {
      if (request.url.endsWith('/_next/static/missing.js')) return undefined;
      if (request.url.endsWith('/map_orders'))
        return new Response('<script src="/_next/static/missing.js"></script>');
      return new Response('cached');
    });
    vi.stubGlobal('caches', { open: vi.fn(async () => ({ match })) });
    try {
      await expect(hasOfflineMapAssets()).resolves.toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('fails preparation on a missing page script and allows a later retry', async () => {
    const entries = new Map<string, Response>();
    const cache = {
      match: vi.fn(async (request: Request) => entries.get(request.url)?.clone()),
      put: vi.fn(async (request: Request, response: Response) => {
        entries.set(request.url, response.clone());
      }),
    };
    vi.stubGlobal('caches', { open: vi.fn(async () => cache) });
    let missing = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: Request) => {
        const path = new URL(request.url).pathname;
        if (path === '/_next/static/required.js')
          return new Response('script', { status: missing ? 404 : 200 });
        if (path === '/map_orders')
          return new Response('<script src="/_next/static/required.js"></script>');
        return new Response('asset');
      })
    );
    try {
      await expect(ensureOfflineMapAssets()).rejects.toThrow(/Не удалось сохранить файлы/);
      await expect(hasOfflineMapAssets()).resolves.toBe(false);
      missing = false;
      await ensureOfflineMapAssets();
      await expect(hasOfflineMapAssets()).resolves.toBe(true);
      entries.delete(new URL('/_next/static/required.js', location.origin).href);
      await ensureOfflineMapAssets();
      await expect(hasOfflineMapAssets()).resolves.toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not claim cold offline readiness before a service worker controls the page', async () => {
    vi.stubGlobal('navigator', { serviceWorker: { controller: null } });
    const open = vi.fn();
    vi.stubGlobal('caches', { open });
    await expect(hasOfflineMapAssets()).resolves.toBe(false);
    expect(open).not.toHaveBeenCalled();
  });
  it('does not mistake a different worker for the offline site worker', async () => {
    vi.stubGlobal('navigator', {
      serviceWorker: { controller: { scriptURL: 'https://localhost/firebase-messaging-sw.js' } },
    });
    vi.stubGlobal('caches', { open: vi.fn() });
    await expect(hasOfflineMapAssets()).resolves.toBe(false);
  });

  it('reuses browser HTTP cache for immutable Next static and versioned runtime assets while keeping HTML fresh', async () => {
    const cache = { match: vi.fn(async () => undefined), put: vi.fn(async () => undefined) };
    vi.stubGlobal('caches', { open: vi.fn(async () => cache) });
    const seenModes = new Map<string, RequestCache | undefined>();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: Request, init?: RequestInit) => {
        const url = new URL(request.url);
        seenModes.set(`${url.pathname}${url.search}`, init?.cache);
        if (url.pathname === '/lk') {
          return new Response(
            '<script src="/_next/static/chunks/main-abc123.js"></script><link rel="stylesheet" href="/_next/static/css/app.css">'
          );
        }
        return new Response('asset');
      })
    );

    await prepareOfflineCabinetPage();
    expect(seenModes.get('/lk')).toBe('no-store');
    expect(seenModes.get('/_next/static/chunks/main-abc123.js')).toBe('default');
    expect(seenModes.get('/_next/static/css/app.css')).toBe('default');

    await ensureOfflineMapAssets();
    expect([...seenModes]).toContainEqual([
      expect.stringMatching(/^\/offline-map\/runtime\/maplibre-gl\.mjs\?v=\d+\.\d+\.\d+$/),
      'default',
    ]);
    expect(seenModes.get('/offline-map/yandex-logo-ru.svg')).toBe('no-store');
    expect(seenModes.get('/list_orders')).toBe('no-store');
  });

  it('defers automatic background warmup until after the startup delay and cancels cleanly', async () => {
    vi.useFakeTimers();
    try {
      const warmup = vi.fn(async () => undefined);
      const cancel = scheduleOfflineAppWarmup(warmup);

      expect(warmup).not.toHaveBeenCalled();
      vi.advanceTimersByTime(OFFLINE_WARMUP_INITIAL_DELAY_MS - 1);
      expect(warmup).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(warmup).toHaveBeenCalledTimes(1);

      const secondWarmup = vi.fn(async () => undefined);
      const cancelSecond = scheduleOfflineAppWarmup(secondWarmup);
      cancelSecond();
      vi.advanceTimersByTime(OFFLINE_WARMUP_INITIAL_DELAY_MS + 1000);
      expect(secondWarmup).not.toHaveBeenCalled();
      cancel();
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips automatic background warmup on saveData or 2g connections', () => {
    vi.stubGlobal('navigator', {
      connection: { saveData: true, effectiveType: '4g' },
      serviceWorker: { controller: { scriptURL: 'https://localhost/sw.js' } },
    });
    expect(shouldSkipAutomaticOfflineWarmup()).toBe(true);

    vi.stubGlobal('navigator', {
      connection: { saveData: false, effectiveType: '2g' },
      serviceWorker: { controller: { scriptURL: 'https://localhost/sw.js' } },
    });
    expect(shouldSkipAutomaticOfflineWarmup()).toBe(true);

    vi.stubGlobal('navigator', {
      connection: { saveData: false, effectiveType: '4g' },
      serviceWorker: { controller: { scriptURL: 'https://localhost/sw.js' } },
    });
    expect(shouldSkipAutomaticOfflineWarmup()).toBe(false);
  });
});
