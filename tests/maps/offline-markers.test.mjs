import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { compile } from 'sass';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { getMarkerOfflineDetailPlans } from '../../shared/lib/offline/offlineMapDetails';
import { listOfflineMapTiles, getOfflineTileUrl } from '../../shared/lib/offline/yandexOfflineMap';

const root = resolve(import.meta.dirname, '../..');
const runtimeSource = readFileSync(
  resolve(root, 'public/offline-map/offline-orders-map.mjs'),
  'utf8'
)
  .replace(/^import \* as maplibregl from '[^']+';\n/, '')
  .replace(/^export \{ mount \};$/m, '');
let styles;

beforeAll(() => {
  styles = document.createElement('style');
  styles.textContent = compile(resolve(root, 'styles/map.scss')).css;
  document.head.append(styles);
});
afterAll(() => styles.remove());
afterEach(() => {
  localStorage.clear();
  document.body.replaceChildren();
});

async function openMap(groups, options = {}) {
  const markers = [];
  const listeners = {};
  let mapOptions;
  const map = {
    once: vi.fn((event, callback) => {
      listeners[event] = callback;
    }),
    on: vi.fn((event, callback) => {
      listeners[event] = callback;
    }),
    off: vi.fn(),
    resize: vi.fn(),
    triggerRepaint: vi.fn(),
    getBounds: () => ({
      getSouthWest: () => ({ lat: 53.4, lng: 49.2 }),
      getNorthEast: () => ({ lat: 53.7, lng: 49.7 }),
    }),
    getCenter: () => ({ lat: 53.5, lng: 49.4 }),
    getZoom: vi.fn(() => mapOptions.zoom),
    remove: vi.fn(),
    stop: vi.fn(),
    easeTo: vi.fn(),
  };
  const container = document.createElement('div');
  document.body.append(container);
  localStorage.setItem(
    'jaco_yandex_offline_maps_v2',
    JSON.stringify({
      version: 2,
      regions: {
        ...(options.skipCity
          ? {}
          : {
              'city:tolyatti': {
                cityId: 'tolyatti',
                expiresAt: Date.now() + 60_000,
                minZoom: 10,
                maxZoom: 14,
                bounds: { west: 49.2, south: 53.4, east: 49.7, north: 53.7 },
              },
            }),
        ...(options.regions || {}),
      },
    })
  );
  const api = { dispatchEvent: vi.fn() };
  runInNewContext(runtimeSource, {
    maplibregl: {
      removeProtocol: vi.fn(),
      addProtocol: vi.fn(),
      Map: class {
        constructor(settings) {
          mapOptions = settings;
          return map;
        }
      },
      Marker: class {
        constructor(settings) {
          this.settings = settings;
          this.remove = vi.fn();
          markers.push(this);
        }
        setLngLat(coordinate) {
          this.coordinate = coordinate;
          return this;
        }
        addTo() {
          container.append(this.settings.element);
          return this;
        }
      },
    },
    globalThis: api,
    document,
    HTMLElement,
    localStorage,
    location,
    Event,
    caches: {
      open: vi.fn().mockResolvedValue({
        keys: async () => (options.cachedUrls || []).map((url) => new Request(url)),
      }),
    },
    URL,
    Request,
    requestAnimationFrame: vi.fn().mockReturnValue(1),
    cancelAnimationFrame: vi.fn(),
  });
  const onOrderClick = vi.fn();
  const handle = await api.JacoOfflineOrdersMap.mount({
    container,
    groups,
    center: [53.5, 49.4],
    entranceZoom: 18,
    showZoomControls: false,
    onOrderClick,
    ...options,
  });
  listeners.load();
  return { markers, handle, onOrderClick, mapOptions, map, listeners };
}

const order = {
  coordinate: [53.52, 49.42],
  orderId: 7,
  orderIds: [7],
  idText: '#7',
  label: '13:46 (38 мин.)',
  color: 'green',
  count: 1,
};

describe('offline marker coordinate anchors', () => {
  it('shares the night palette between online ground tiles and the offline canvas only', () => {
    document.body.innerHTML = `
      <div class="orders-map-stage__online-map" data-map-theme="dark">
        <div class="ymaps-2-1-79-ground-pane" id="online-ground"></div>
        <div class="order-map-marker" id="online-marker"></div>
      </div>
      <div class="orders-offline-map-stage" data-map-theme="dark">
        <canvas class="maplibregl-canvas" id="offline-ground"></canvas>
        <div class="offline-order-marker" id="offline-marker"></div>
      </div>`;
    const filter = (id) => getComputedStyle(document.getElementById(id)).filter;

    expect(filter('online-ground')).toMatch(/^url\(["']#orders-map-dark-palette["']\)$/);
    expect(filter('offline-ground')).toBe(filter('online-ground'));
    expect(filter('online-marker')).not.toContain('orders-map-dark-palette');
    expect(filter('offline-marker')).not.toContain('orders-map-dark-palette');

    document.querySelectorAll('[data-map-theme]').forEach((stage) => {
      stage.dataset.mapTheme = 'light';
    });
    expect(filter('online-ground')).not.toContain('orders-map-dark-palette');
    expect(filter('offline-ground')).not.toContain('orders-map-dark-palette');
  });

  it('keeps the cafe above order markers after refreshing orders', async () => {
    const onHomeClick = vi.fn();
    const { markers, handle, onOrderClick } = await openMap([order], { onHomeClick });
    const home = markers[0].settings.element;
    const expectHomeAboveOrder = (marker) => {
      expect(Number(getComputedStyle(home).zIndex)).toBeGreaterThan(
        Number(getComputedStyle(marker.settings.element).zIndex)
      );
    };

    expectHomeAboveOrder(markers[1]);
    handle.updateGroups([
      { ...order, count: 2, times: [{ label: '8 мин.' }, { label: '12 мин.' }] },
    ]);
    expectHomeAboveOrder(markers[2]);
    home.click();
    expect(onHomeClick).toHaveBeenCalledOnce();
    expect(onOrderClick).not.toHaveBeenCalled();
    handle.destroy();
  });

  it.each([
    [{ incomplete: true, expiresAt: Date.now() + 60_000 }, 'Карта скачана не полностью'],
    [{ expiresAt: Date.now() - 1000 }, 'Срок хранения карты истёк'],
  ])('rejects an unusable stored city with its actual reason', async (state, reason) => {
    await expect(
      openMap([order], {
        regions: {
          'city:tolyatti': {
            cityId: 'tolyatti',
            minZoom: 10,
            maxZoom: 14,
            bounds: { west: 49.2, south: 53.4, east: 49.7, north: 53.7 },
            ...state,
          },
        },
      })
    ).rejects.toThrow(reason);
  });

  it('rejects a legacy automatically cached point area without a city package', async () => {
    await expect(
      openMap([order], {
        skipCity: true,
        regions: {
          12: {
            pointId: '12',
            expiresAt: Date.now() + 60_000,
            minZoom: 10,
            maxZoom: 14,
            bounds: { west: 49.2, south: 53.4, east: 49.7, north: 53.7 },
          },
        },
      })
    ).rejects.toThrow('Карта этого города не скачана');
  });

  it('reports the Yandex zoom and applies pixel offsets without changing coordinates', async () => {
    const onViewportChange = vi.fn();
    const { handle, markers, listeners, map } = await openMap([{ ...order, offsetY: 28 }], {
      onViewportChange,
    });
    expect(markers[1].settings.offset).toEqual([0, 28]);
    expect(markers[1].coordinate).toEqual([49.42, 53.52]);
    map.getZoom.mockReturnValue(17);
    listeners.moveend();
    expect(onViewportChange).toHaveBeenLastCalledWith(expect.objectContaining({ zoom: 18 }));
    handle.destroy();
  });

  it('allows opening the order from a caption placed away from a nearby pin', async () => {
    const { markers, handle, onOrderClick } = await openMap([{ ...order, labelPosition: 'left' }]);
    const details = markers[1].settings.element.querySelector('.map-caption-left');
    expect(getComputedStyle(details).left).toBe('auto');
    details.click();
    expect(onOrderClick).toHaveBeenCalledWith([7]);
    handle.destroy();
  });

  it('overlays completed house-level detail while retaining the base source for uncovered areas', async () => {
    const plan = getMarkerOfflineDetailPlans([[53.52, 49.42]])[0];
    const regions = { [plan.pointId]: { ...plan, expiresAt: Date.now() + 60_000 } };
    const cachedUrls = listOfflineMapTiles(plan.bounds, 16, 19).map(getOfflineTileUrl);
    const { handle, mapOptions } = await openMap([order], { regions, cachedUrls });
    expect(mapOptions.maxZoom).toBe(18);
    expect(mapOptions.style.sources.yandex.maxzoom).toBe(14);
    expect(mapOptions.style.sources['yandex-detail-0']).toMatchObject({ minzoom: 16, maxzoom: 19 });
    expect(mapOptions.style.layers.map((layer) => layer.source)).toEqual([
      'yandex',
      'yandex-detail-0',
    ]);
    handle.destroy();
  });

  it('ignores a partially missing detail region instead of making the entire map unavailable', async () => {
    const plan = getMarkerOfflineDetailPlans([[53.52, 49.42]])[0];
    const { handle, mapOptions } = await openMap([order], {
      regions: { [plan.pointId]: { ...plan, expiresAt: Date.now() + 60_000 } },
      cachedUrls: [],
    });
    expect(mapOptions.maxZoom).toBe(17);
    expect(mapOptions.style.sources.yandex.maxzoom).toBe(14);
    expect(Object.keys(mapOptions.style.sources)).toEqual(['yandex']);
    handle.destroy();
  });
  it.each(['transparent', 'white', 'white_border', 'black'])(
    'keeps the circle center at the coordinate with the %s theme',
    async (theme) => {
      const { markers, handle } = await openMap([order], { theme });
      const marker = markers[1];
      expect(markers[0].settings.anchor).toBe('center');
      expect(marker.settings).toMatchObject({ anchor: 'center', subpixelPositioning: true });
      expect(marker.coordinate).toEqual([49.42, 53.52]);
      expect(marker.settings.element.style.width).toBe('24px');
      expect(marker.settings.element.style.height).toBe('24px');
      expect(
        getComputedStyle(marker.settings.element.querySelector('.offline-order-marker__details'))
          .position
      ).toBe('absolute');
      handle.destroy();
    }
  );
  it('does not let a long label or a large font change a single marker coordinate footprint', async () => {
    const { markers, handle, onOrderClick } = await openMap([order], {
      globalFontSize: 22,
      mapScale: '1.3',
    });
    handle.updateGroups([{ ...order, label: 'Очень длинная подпись времени заказа' }]);
    const marker = markers.at(-1);
    const element = marker.settings.element;
    expect(marker.settings.anchor).toBe('center');
    expect(marker.coordinate).toEqual([49.42, 53.52]);
    expect(Number.parseFloat(element.style.width)).toBeCloseTo(31.2);
    expect(element.style.height).toBe(element.style.width);
    element.querySelector('.offline-order-marker__label').click();
    expect(onOrderClick).toHaveBeenCalledWith([7]);
    handle.destroy();
  });
  it.each([2, 5, 105])(
    'keeps the counter centered and all visible time rows clickable: %i',
    async (count) => {
      const { markers, handle, onOrderClick } = await openMap(
        [
          {
            ...order,
            count,
            orderIds: Array.from({ length: count }, (_, index) => 7 + index),
            isLocation: true,
            times: Array.from({ length: Math.min(count, 3) }, (_, index) => ({
              color: 'green',
              label: `20:1${index} (${index + 5} мин.)`,
            })),
          },
        ],
        { mapScale: '1.3', globalFontSize: 22 }
      );
      const marker = markers[1];
      const element = marker.settings.element;
      const icon = element.querySelector('.offline-order-marker__icon');
      const counter = element.querySelector('.map-marker-cluster');

      expect(marker.settings.anchor).toBe('center');
      expect(marker.coordinate).toEqual([49.42, 53.52]);
      expect(element.style.width).toBe('34px');
      expect(element.style.height).toBe('34px');
      expect(counter.parentElement).toBe(icon);
      expect(counter.style.width).toBe(element.style.width);
      expect(counter.style.height).toBe(element.style.height);
      expect(counter.textContent).toBe(count > 99 ? '99+' : String(count));
      const rows = element.querySelectorAll('.map-marker-time');
      expect(rows).toHaveLength(Math.min(count, 3));
      expect(rows[0].textContent).toBe('20:10 (5 мин.)');
      expect(rows[1].textContent).toBe('20:11 (6 мин.)');
      expect(element.getAttribute('aria-label')).toContain('20:11 (6 мин.)');
      expect(getComputedStyle(element.querySelector('.map-marker-times')).maxWidth).toBe('none');
      expect(element.querySelector('svg')).toBeNull();
      expect(element.querySelectorAll('.map-marker-status')).toHaveLength(Math.min(count, 3));
      if (count > 3)
        expect(element.querySelector('.map-marker-status-overflow').textContent).toBe(
          `+${count - 3}`
        );
      expect(getComputedStyle(icon).position).toBe('relative');
      rows[1].click();
      expect(onOrderClick).toHaveBeenCalledWith(
        Array.from({ length: count }, (_, index) => 7 + index)
      );
      handle.destroy();
    }
  );
  it('anchors a location pin by its tip, not by its label or circle center', async () => {
    const { markers, handle } = await openMap([{ ...order, isLocation: true }], {
      mapScale: '0.5',
    });
    const marker = markers[1];
    expect(marker.settings.anchor).toBe('bottom');
    expect(marker.settings.element.style.width).toBe('10px');
    expect(marker.settings.element.style.height).toBe('10px');
    expect(marker.coordinate).toEqual([49.42, 53.52]);
    handle.destroy();
  });
});
