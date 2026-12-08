import { OFFLINE_MAP_RUNTIME_URL } from './offlineMapRuntime';

export const OFFLINE_APP_CACHE_NAME = 'jaco-offline-app-v2';
export const OFFLINE_WARMUP_INITIAL_DELAY_MS = 8_000;
export const OFFLINE_WARMUP_IDLE_TIMEOUT_MS = 5_000;
const MAX_CONCURRENT_ASSET_FETCHES = 3;
const IS_DEVELOPMENT = process.env.NODE_ENV === 'development';
const OFFLINE_APP_ROUTES = IS_DEVELOPMENT
  ? []
  : ['/list_orders', '/map_orders', '/price', '/graph', '/statistics', '/settings', '/feedback'];
let ensurePromise: Promise<void> | null = null;

interface NetworkInformationLike {
  saveData?: boolean;
  effectiveType?: string;
}

type IdleWindow = Window & {
  requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

export const OFFLINE_MAP_ASSET_PATHS = [
  OFFLINE_MAP_RUNTIME_URL,
  '/offline-map/yandex-logo-ru.svg',
  '/offline-map/runtime/maplibre-gl.mjs?v=6.19.0',
  '/offline-map/runtime/maplibre-gl-shared.mjs?v=6.19.0',
  '/offline-map/runtime/maplibre-gl-worker.mjs?v=6.19.0',
  '/offline-map/runtime/maplibre-gl.css?v=6.19.0',
];

function getAssetUrl(path: string): URL {
  return new URL(path, window.location.origin);
}

function getAssetRequest(path: string): Request {
  return new Request(getAssetUrl(path).href);
}

function isImmutableVersionedAsset(url: URL): boolean {
  if (url.pathname.startsWith('/_next/static/')) {
    return true;
  }

  return url.pathname.startsWith('/offline-map/runtime/') && url.searchParams.has('v');
}

function resolveAssetFetchCacheMode(url: URL): RequestCache {
  return isImmutableVersionedAsset(url) ? 'default' : 'no-store';
}

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) {
    return;
  }

  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, limit), items.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const currentIndex = nextIndex;
        nextIndex += 1;
        await worker(items[currentIndex]!);
      }
    })
  );
}

function linkedAppAssets(html: string): URL[] {
  return [...html.matchAll(/(?:src|href)=["']([^"']+)["']/g)]
    .map((match) => new URL(match[1], window.location.origin))
    .filter(
      (url) =>
        url.origin === window.location.origin &&
        (url.pathname.startsWith('/_next/static/') || /\.(?:css|woff2?)$/i.test(url.pathname))
    );
}

export async function hasOfflineMapAssets(): Promise<boolean> {
  if (typeof window === 'undefined' || !('caches' in window)) {
    return false;
  }

  const controller = navigator.serviceWorker?.controller;
  if (!controller || new URL(controller.scriptURL, window.location.origin).pathname !== '/sw.js')
    return false;
  const cache = await caches.open(OFFLINE_APP_CACHE_NAME);
  const responses = await Promise.all(
    [...OFFLINE_MAP_ASSET_PATHS, ...OFFLINE_APP_ROUTES].map((path) =>
      cache.match(getAssetRequest(path), { ignoreVary: true })
    )
  );

  if (!responses.every((response) => response?.ok)) return false;
  // A cached HTML shell without its JS/CSS cannot reopen after a cold start.
  for (let index = 0; index < OFFLINE_APP_ROUTES.length; index += 1) {
    const response = responses[OFFLINE_MAP_ASSET_PATHS.length + index]!;
    const assets = linkedAppAssets(await response.clone().text());
    const cached = await Promise.all(
      assets.map((url) => cache.match(new Request(url.href), { ignoreVary: true }))
    );
    if (!cached.every((item) => item?.ok)) return false;
  }
  return true;
}

async function cacheOfflinePage(cache: Cache, route: string): Promise<void> {
  const routeRequest = getAssetRequest(route);
  const routeResponse = await fetch(routeRequest, { cache: 'no-store' });

  if (!routeResponse.ok) {
    throw new Error(`Не удалось сохранить страницу ${route}.`);
  }

  const html = await routeResponse.clone().text();
  const linkedAssets = linkedAppAssets(html);
  await runWithConcurrency(linkedAssets, MAX_CONCURRENT_ASSET_FETCHES, async (url) => {
    const request = new Request(url.href);
    const cached = await cache.match(request, { ignoreVary: true });
    if (cached?.ok) return;
    const response = await fetch(request, { cache: resolveAssetFetchCacheMode(url) });
    if (!response.ok)
      throw new Error('Не удалось сохранить файлы для открытия сайта без интернета.');
    await cache.put(request, response);
  });
  await cache.put(routeRequest, routeResponse);
}

export async function prepareOfflineCabinetPage(): Promise<void> {
  if (!('caches' in window)) return;
  const cache = await caches.open(OFFLINE_APP_CACHE_NAME);
  await cacheOfflinePage(cache, '/lk');
}

async function cacheOfflineAppAssets(): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) {
    throw new Error('Браузер не поддерживает локальное хранение карты.');
  }

  const cache = await caches.open(OFFLINE_APP_CACHE_NAME);

  for (const path of OFFLINE_MAP_ASSET_PATHS) {
    const url = getAssetUrl(path);
    const request = new Request(url.href);
    const cached = await cache.match(request, { ignoreVary: true });

    if (cached) {
      continue;
    }

    const response = await fetch(request, { cache: resolveAssetFetchCacheMode(url) });

    if (!response.ok) {
      throw new Error(`Не удалось сохранить ${path}`);
    }

    await cache.put(request, response);
  }

  for (const route of OFFLINE_APP_ROUTES) {
    await cacheOfflinePage(cache, route);
  }

  void navigator.storage?.persist?.().catch(() => false);
}

export function shouldSkipAutomaticOfflineWarmup(): boolean {
  if (typeof navigator === 'undefined') {
    return false;
  }

  const connection = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
  if (!connection) {
    return false;
  }

  if (connection.saveData === true) {
    return true;
  }

  return connection.effectiveType === 'slow-2g' || connection.effectiveType === '2g';
}

export function scheduleOfflineAppWarmup(
  runWarmup: () => Promise<void>,
  delayMs: number = OFFLINE_WARMUP_INITIAL_DELAY_MS
): () => void {
  if (typeof window === 'undefined' || shouldSkipAutomaticOfflineWarmup()) {
    return () => {};
  }

  const idleWindow = window as IdleWindow;
  let cancelled = false;
  let idleHandle: number | null = null;

  const timerId = window.setTimeout(() => {
    if (cancelled || shouldSkipAutomaticOfflineWarmup()) {
      return;
    }

    const start = () => {
      idleHandle = null;
      if (!cancelled && !shouldSkipAutomaticOfflineWarmup()) {
        void runWarmup();
      }
    };

    if (typeof idleWindow.requestIdleCallback === 'function') {
      idleHandle = idleWindow.requestIdleCallback(start, {
        timeout: OFFLINE_WARMUP_IDLE_TIMEOUT_MS,
      });
      return;
    }

    start();
  }, delayMs);

  return () => {
    cancelled = true;
    window.clearTimeout(timerId);
    if (idleHandle !== null && typeof idleWindow.cancelIdleCallback === 'function') {
      idleWindow.cancelIdleCallback(idleHandle);
      idleHandle = null;
    }
  };
}

export function ensureOfflineMapAssets(): Promise<void> {
  if (!ensurePromise) {
    ensurePromise = hasOfflineMapAssets()
      .then((isReady) => (isReady ? undefined : cacheOfflineAppAssets()))
      .catch((error) => {
        ensurePromise = null;
        throw error;
      })
      .finally(() => {
        ensurePromise = null;
      });
  }

  return ensurePromise;
}
