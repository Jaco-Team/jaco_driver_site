import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { YMaps, Map, Placemark, useYMaps } from '@pbe/react-yandex-maps';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Slider from '@mui/material/Slider';
import Typography from '@mui/material/Typography';
import LocationOnIcon from '@mui/icons-material/LocationOn';
import LocationOffIcon from '@mui/icons-material/LocationOff';
import PinDropIcon from '@mui/icons-material/PinDrop';
import CachedIcon from '@mui/icons-material/Cached';
import { OrdersMapRasterFilter } from './OrdersMapRasterFilter';

import { useHeaderStore } from '@/features/header/model/header.store';
import { normalizeBooleanSetting, useSettingsStore } from '@/entities/settings';
import { useOrdersStore } from '@/entities/order/model/order.store';
import { isAppOnline, useConnectivityStore } from '@/features/offline/model/connectivity.store';
import { OrderRecommendationControl } from '@/features/order-recommendation/ui/OrderRecommendationControl';
import { useOrderRecommendationStore } from '@/features/order-recommendation/model/orderRecommendation.store';
import {
  ActiveOrderRecommendationMapLayer,
  type RecommendationRouteMapInstance,
} from '@/features/order-recommendation/ui/ActiveOrderRecommendationMapLayer';
import type { HomeLocation } from '@/entities/order/model/order.types';
import {
  ENTRANCE_ZOOM,
  getGroupedMarkerTimes,
  groupOrdersByMapLocation,
  splitGroupsByEntrance,
  type OrderMapGroup,
} from '@/entities/order/model/orderMapGroups';
import { escapeHtml, sanitizeCssColor, sanitizeCssIdent } from '@/shared/lib/escapeHtml';
import { devLog } from '@/shared/lib/devLog';
import { resolveMarkerTheme } from '@/shared/lib/markerTheme';
import { ensureOfflineMapAssets } from '@/shared/lib/offline/offlineMapAssets';
import { loadOfflineMapRuntime } from '@/shared/lib/offline/offlineMapRuntime';
import { appDarkSuccessPalette } from '@/shared/styles/appPalette';
import { roboto } from '@/shared/ui/Font';
import { ErrorModal } from '@/shared/ui/ErrorModal/ErrorModal';
import { OrdersFilterSheet } from '@/widgets/order/ui/components/OrdersFilterSheet';
import { OrderConfirmModal } from '@/widgets/order/ui/components/OrderConfirmModal';
import { useOrdersRefreshOnReturn } from '@/widgets/order/model/useOrdersRefreshOnReturn';
import { positionGroupedTimes } from '../model/mapViewport';
import { useOrdersMapScreen } from '../model/useOrdersMapScreen';
import { OrdersMapCompass } from './OrdersMapCompass';
import { OrdersOfflineMap } from './OrdersOfflineMap';

const YANDEX_MAPS_API_KEY = process.env.NEXT_PUBLIC_YANDEX_MAPS_API_KEY ?? '';
const ONLINE_MAP_RETRY_DELAY_MS = 4000;
const ONLINE_MAP_MAX_ATTEMPTS = 8;
const subscribeToClientMount = () => () => undefined;

type YMapsTemplateApi = {
  templateLayoutFactory: {
    createClass: (template: string, overrides?: Record<string, unknown>) => unknown;
  };
};

type LegacyMapInstance = {
  container?: { fitToViewport?: () => void };
  getZoom: () => number;
  setZoom: (zoom: number, options?: { duration?: number }) => void;
  events: {
    add: (event: string, handler: () => void) => void;
    remove: (event: string, handler: () => void) => void;
  };
  geoObjects: RecommendationRouteMapInstance['geoObjects'];
};

type TrafficProvider = { setMap: (map: LegacyMapInstance | null) => void };

type YMapsTrafficApi = {
  traffic: { provider: { Actual: new (...args: unknown[]) => TrafficProvider } };
};

type IconLayoutInstance = {
  _shapeFrame?: number;
  _onMarkerClick?: (event: Event) => void;
  getElement?: () => Element | null;
  getData?: () => {
    options?: { set?: (key: string, value: unknown) => void };
    geoObject?: { events?: { fire?: (type: string) => void } };
  };
};

type IconLayoutClass = {
  superclass?: {
    build?: (this: unknown) => void;
    clear?: (this: unknown) => void;
  };
};

function resolveMarkerElement(root: Element | null): HTMLElement | null {
  if (!root) {
    return null;
  }

  if (root instanceof HTMLElement && root.classList.contains('map-img')) {
    return root;
  }

  return root.querySelector('.map-img');
}

function applyMarkerIconShape(layout: IconLayoutInstance) {
  const root = layout.getElement?.() ?? null;
  const marker = resolveMarkerElement(root);

  if (!marker) {
    return;
  }

  const style = window.getComputedStyle(marker);
  const left = Number.parseFloat(style.left) || marker.offsetLeft || 0;
  const top = Number.parseFloat(style.top) || marker.offsetTop || 0;
  const rect = marker.getBoundingClientRect();
  const caption = marker.querySelector('[class*="map-caption-"]')?.getBoundingClientRect();
  const width = Math.ceil(Math.max(marker.offsetWidth, marker.scrollWidth, rect.width));
  const height = Math.ceil(Math.max(marker.offsetHeight, marker.scrollHeight, rect.height));
  const shape = {
    type: 'Rectangle',
    coordinates: caption
      ? [
          [left + Math.min(0, caption.left - rect.left), top + Math.min(0, caption.top - rect.top)],
          [
            left + Math.max(rect.width, caption.right - rect.left),
            top + Math.max(rect.height, caption.bottom - rect.top),
          ],
        ]
      : [
          [left, top],
          [left + (width || 240), top + (height || 36)],
        ],
  };

  const options = layout.getData?.()?.options;

  options?.set?.('shape', shape);
  options?.set?.('iconShape', shape);
}

function createMeasuredIconLayout(yMapsApi: YMapsTemplateApi, template: string) {
  const Layout = yMapsApi.templateLayoutFactory.createClass(template, {
    build(this: IconLayoutInstance) {
      (Layout as IconLayoutClass).superclass?.build?.call(this);
      applyMarkerIconShape(this);

      if (this._shapeFrame) {
        window.cancelAnimationFrame(this._shapeFrame);
      }

      this._shapeFrame = window.requestAnimationFrame(() => applyMarkerIconShape(this));

      const marker = resolveMarkerElement(this.getElement?.() ?? null);

      if (!marker) {
        return;
      }

      this._onMarkerClick = () => {
        this.getData?.()?.geoObject?.events?.fire?.('click');
      };
      marker.addEventListener('click', this._onMarkerClick);
    },
    clear(this: IconLayoutInstance) {
      if (this._shapeFrame) {
        window.cancelAnimationFrame(this._shapeFrame);
        this._shapeFrame = undefined;
      }

      const marker = resolveMarkerElement(this.getElement?.() ?? null);

      if (marker && this._onMarkerClick) {
        marker.removeEventListener('click', this._onMarkerClick);
        this._onMarkerClick = undefined;
      }

      (Layout as IconLayoutClass).superclass?.clear?.call(this);
    },
  });

  return Layout;
}

interface MapPointProps {
  group: OrderMapGroup;
  theme: string;
  mapScale: string;
  globalFontSize: number;
  showOrdersMap: (ids: number[]) => void;
  yMapsApi: YMapsTemplateApi;
}

const OrdersMapPoints = memo(function OrdersMapPoints({
  groups,
  theme,
  globalFontSize,
  mapScale,
  yMapsApi,
}: {
  groups: OrderMapGroup[];
  theme: string;
  globalFontSize: number;
  mapScale: string;
  yMapsApi: YMapsTemplateApi;
}) {
  const { getOrders, update_interval, showOrdersMap } = useOrdersStore((state) => ({
    getOrders: state.getOrders,
    update_interval: state.update_interval,
    showOrdersMap: state.showOrdersMap,
  }));

  useEffect(() => {
    const updateIntervalSeconds = Number.parseInt(`${update_interval}`, 10);

    if (!Number.isFinite(updateIntervalSeconds) || updateIntervalSeconds <= 0) {
      return undefined;
    }

    const interval = window.setInterval(() => {
      if (isAppOnline()) {
        getOrders();
      }
    }, updateIntervalSeconds * 1000);

    return () => window.clearInterval(interval);
  }, [getOrders, update_interval]);

  return (
    <>
      {groups.map((group) => (
        <OrdersMapPoint
          key={group.key}
          group={group}
          theme={theme}
          mapScale={mapScale}
          globalFontSize={globalFontSize}
          showOrdersMap={showOrdersMap}
          yMapsApi={yMapsApi}
        />
      ))}
    </>
  );
});

const OrdersMapPoint = memo(function OrdersMapPoint({
  group,
  theme,
  mapScale,
  globalFontSize,
  showOrdersMap,
  yMapsApi,
}: MapPointProps) {
  const item = group.representative;
  const scale = sanitizeCssIdent(String(mapScale).replace('.', '_'), '1');
  const markerColor = sanitizeCssColor(group.statusColors[0]);
  const rawLabel = String(item.point_text ?? '');
  const times = getGroupedMarkerTimes(group);
  const label = times.length
    ? times
        .map(
          ({ label, color }) =>
            `<span class="map-marker-time"><span class="map-marker-status" style="background:${sanitizeCssColor(color)}"></span>${escapeHtml(label)}</span>`
        )
        .join('')
    : escapeHtml(rawLabel);
  const themeClass = sanitizeCssIdent(theme === 'classic' ? 'white' : theme, 'white');
  const fontClass = sanitizeCssIdent(roboto.variable, 'font');
  const fontSize = Number.isFinite(globalFontSize) ? globalFontSize : 16;
  const placement = group.labelPosition ?? (times.length ? 'right' : null);
  const captionClass =
    (placement ? ` map-caption-${placement}` : '') + (times.length ? ' map-marker-times' : '');
  const caption = label
    ? `<span class='span_text_${themeClass}${captionClass}' style='font-size: ${fontSize}px'>${label}</span>`
    : '';
  const compactFontSize = group.count > 99 ? 9 : Math.min(14, Math.max(12, fontSize - 4));
  const numericMapScale = Number(mapScale);
  const groupMarkerSize = Math.round(
    26 * (Number.isFinite(numericMapScale) ? Math.min(1.3, Math.max(0.5, numericMapScale)) : 1)
  );
  const groupCount =
    group.count > 1
      ? `<span class="map-marker-cluster" style="font-size:${compactFontSize}px;width:${groupMarkerSize}px;height:${groupMarkerSize}px">${group.count > 99 ? '99+' : group.count}</span>`
      : '';
  const overflow = group.count - times.length;
  const moreOrders =
    times.length && overflow > 0
      ? `<span class="map-marker-status-overflow">+${overflow}</span>`
      : '';

  const circleLayout = useMemo(
    () =>
      createMeasuredIconLayout(
        yMapsApi,
        `<div class="map-img ${fontClass} map-img--group-${group.count > 1 ? 'multiple' : 'single'}"><span class="map-marker-icon">${group.count > 1 ? `${groupCount}${moreOrders}` : `<span class='span_svg_circle_${scale}'><svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" fill="none" viewBox="0 0 24 24"><path fill="${markerColor}" d="M11.969 2c-5.52 0-10 4.48-10 10s4.48 10 10 10 10-4.48 10-10-4.47-10-10-10m.03 14.23c-2.34 0-4.23-1.89-4.23-4.23s1.89-4.23 4.23-4.23 4.23 1.89 4.23 4.23-1.89 4.23-4.23 4.23" /></svg></span>`}</span>${caption}</div>`
      ),
    [caption, fontClass, group.count, groupCount, markerColor, scale, moreOrders, yMapsApi]
  );

  const locationLayout = useMemo(
    () =>
      createMeasuredIconLayout(
        yMapsApi,
        `<div class="map-img ${fontClass} map-img--group-${group.count > 1 ? 'multiple' : 'single'}"><span class="map-marker-icon">${group.count > 1 ? `${groupCount}${moreOrders}` : `<span class='span_svg_loc_${scale}'><svg xmlns="http://www.w3.org/2000/svg" xmlSpace="preserve" id="Layer_1" width="80" height="80" version="1" viewBox="0 0 64 64"><path fill="${markerColor}" d="M32 0C18.746 0 8 10.746 8 24c0 5.219 1.711 10.008 4.555 13.93.051.094.059.199.117.289l16 24a4 4 0 0 0 6.656 0l16-24c.059-.09.066-.195.117-.289C54.289 34.008 56 29.219 56 24 56 10.746 45.254 0 32 0m0 32a8 8 0 1 1 0-16 8 8 0 0 1 0 16" /></svg></span>`}</span>${caption}</div>`
      ),
    [caption, fontClass, group.count, groupCount, markerColor, scale, moreOrders, yMapsApi]
  );

  const openMarker = () => showOrdersMap(group.orders.map((order) => order.id));
  const iconOffset = [0, group.offsetY ?? 0];
  const markerRevision = JSON.stringify([
    group.count,
    caption,
    markerColor,
    item.close_time_ ? 1 : 0,
    scale,
    moreOrders,
    themeClass,
    fontSize,
  ]);

  if (theme !== 'classic' || group.count > 1) {
    return (
      <Placemark
        key={markerRevision}
        geometry={group.coordinate}
        onClick={openMarker}
        options={
          {
            iconOffset,
            iconLayout: !item.close_time_ ? circleLayout : locationLayout,
          } as any
        }
      />
    );
  }

  return (
    <Placemark
      key={markerRevision}
      geometry={group.coordinate}
      onClick={openMarker}
      properties={{ iconCaption: rawLabel }}
      options={{
        iconOffset,
        preset:
          parseInt(`${item?.status_order}`, 10) === 6
            ? 'islands#blueDotIcon'
            : 'islands#circleDotIcon',
        iconColor: markerColor,
      }}
    />
  );
});

const OrdersMapHomePoint = memo(function OrdersMapHomePoint({
  point,
  getHome,
  yMapsApi,
}: {
  point: [number, number];
  getHome: () => void;
  yMapsApi: YMapsTemplateApi;
}) {
  const isDarkMap = useHeaderStore((state) => state.darkTheme);
  const fill = sanitizeCssColor(isDarkMap ? '#f0f8ff' : '#000', '#000');
  const fontClass = sanitizeCssIdent(roboto.variable, 'font');
  const homeLayout = useMemo(
    () =>
      createMeasuredIconLayout(
        yMapsApi,
        `<span class="map-img ${fontClass}"><span class="span_svg_home"><svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" fill="none" viewBox="0 0 24 24"><path fill="${fill}" stroke="${fill}" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6.5 20v-9H3l9-6 9 6h-3.5v9h-3v-3.5A1.5 1.5 0 0 0 13 15h-2a1.5 1.5 0 0 0-1.5 1.5V20z" /></svg></span></span>`
      ),
    [fill, fontClass, yMapsApi]
  );

  return (
    <Placemark
      geometry={point}
      onClick={getHome}
      options={
        {
          iconLayout: homeLayout,
          zIndex: 1000,
          zIndexHover: 1000,
          zIndexActive: 1000,
        } as any
      }
    />
  );
});

const OrdersMapDriverPoint = memo(function OrdersMapDriverPoint({
  theme,
  mapScale,
  location_driver,
  globalFontSize,
  location_driver_time_text,
  yMapsApi,
}: {
  theme: string;
  mapScale: string;
  location_driver: [number, number];
  globalFontSize: number;
  location_driver_time_text: string;
  yMapsApi: YMapsTemplateApi;
}) {
  const scale = sanitizeCssIdent(String(mapScale).replace('.', '_'), '1');
  const themeClass = sanitizeCssIdent(theme, 'white');
  const fontClass = sanitizeCssIdent(roboto.variable, 'font');
  const fontSize = Number.isFinite(globalFontSize) ? globalFontSize : 16;
  const timeText = escapeHtml(location_driver_time_text);
  const trackLayout = useMemo(
    () =>
      createMeasuredIconLayout(
        yMapsApi,
        `<span class="map-img ${fontClass}"><span class='span_svg_circle_${scale}'><svg xmlns="http://www.w3.org/2000/svg" xmlSpace="preserve" id="Capa_1" width="80" height="80" fill="red" version="1.1" viewBox="0 0 462.522 462.522"><path d="M432.958 222.262c-1.452-.305-2.823-.592-4.042-.909-13.821-3.594-20.129-5.564-24.793-14.569l-17.667-35.768c-5.678-10.961-20.339-19.879-32.682-19.879h-31.453v-41.303c0-7.416-6.034-13.45-13.452-13.45l-219.07.22c-7.218 0-12.661 5.736-12.661 13.343v12.208h-56.12C9.429 122.156 0 131.584 0 143.174s9.429 21.018 21.018 21.018h56.119v20.145H40.394c-11.589 0-21.018 9.429-21.018 21.018s9.429 21.018 21.018 21.018h36.743v20.145H59.77c-11.589 0-21.018 9.429-21.018 21.018s9.429 21.018 21.018 21.018h17.367v21.07c0 7.416 6.034 13.45 13.45 13.45h22.788c3.549 24.323 24.542 43.064 49.837 43.064 25.297 0 46.291-18.741 49.841-43.064h92.224c.479 0 .97-.032 1.46-.064 3.522 24.354 24.528 43.128 49.845 43.128 25.297 0 46.291-18.741 49.841-43.064h32.732c12.885 0 23.368-10.482 23.368-23.366V260.06c-.001-31.595-17.793-35.328-29.565-37.798" /></svg></span><span class='span_text_${themeClass}' style='font-size: ${fontSize}px'>${timeText}</span></span>`
      ),
    [fontClass, fontSize, scale, themeClass, timeText, yMapsApi]
  );

  return (
    <Placemark
      geometry={location_driver}
      options={
        {
          iconLayout: trackLayout,
        } as any
      }
    />
  );
});

const OrdersMapObjects = memo(function OrdersMapObjects({
  header,
  orders,
  groups,
  getHome,
}: {
  header: ReturnType<typeof useOrdersMapScreen>['header'];
  orders: ReturnType<typeof useOrdersMapScreen>['orders'];
  groups: OrderMapGroup[];
  getHome: () => void;
}) {
  const yMapsApi = useYMaps(['templateLayoutFactory']) as YMapsTemplateApi | null;
  const home = orders.home;
  const theme = resolveMarkerTheme(header.theme, header.darkTheme);

  return (
    <>
      {yMapsApi && home ? (
        <>
          <OrdersMapHomePoint
            key={home.center.join(',')}
            point={home.center}
            getHome={getHome}
            yMapsApi={yMapsApi}
          />

          {orders.location_driver && orders.type_location !== 'none' ? (
            <OrdersMapDriverPoint
              theme={theme}
              mapScale={header.mapScale}
              location_driver={orders.location_driver}
              globalFontSize={header.globalFontSize}
              location_driver_time_text={orders.location_driver_time_text}
              yMapsApi={yMapsApi}
            />
          ) : null}

          <OrdersMapPoints
            groups={groups}
            theme={theme}
            mapScale={header.mapScale}
            globalFontSize={header.globalFontSize}
            yMapsApi={yMapsApi}
          />
        </>
      ) : null}
    </>
  );
});

function OrdersMapOnlineControls({
  map,
  initialZoom,
  showZoomControls,
}: {
  map: LegacyMapInstance | null;
  initialZoom: number;
  showZoomControls: boolean;
}) {
  const yMapsApi = useYMaps(['traffic.provider.Actual']) as YMapsTrafficApi | null;
  const providerRef = useRef<TrafficProvider | null>(null);
  const [trafficVisible, setTrafficVisible] = useState(false);
  const [trafficErrorOpen, setTrafficErrorOpen] = useState(false);
  const [zoomValue, setZoomValue] = useState(initialZoom);

  useEffect(() => {
    if (!map || !yMapsApi?.traffic?.provider?.Actual) return undefined;

    const provider = new yMapsApi.traffic.provider.Actual({}, { infoLayerShown: true });
    providerRef.current = provider;

    return () => {
      provider.setMap(null);
      providerRef.current = null;
    };
  }, [map, yMapsApi]);

  useEffect(() => {
    if (!map) return undefined;

    const updateZoom = () => {
      const zoom = map.getZoom();
      if (Number.isFinite(zoom)) setZoomValue(zoom);
    };
    updateZoom();
    map.events.add('boundschange', updateZoom);
    return () => map.events.remove('boundschange', updateZoom);
  }, [map]);

  const toggleTraffic = () => {
    const provider = providerRef.current;
    if (!map || !provider) {
      setTrafficErrorOpen(true);
      return;
    }

    try {
      provider.setMap(trafficVisible ? null : map);
      setTrafficVisible(!trafficVisible);
    } catch (error) {
      devLog('orders_map_traffic_unavailable', 'Не удалось переключить пробки', error);
      setTrafficErrorOpen(true);
    }
  };

  return (
    <>
      <button
        type="button"
        className="orders-map-traffic"
        aria-label={trafficVisible ? 'Скрыть пробки на карте' : 'Показать пробки на карте'}
        aria-pressed={trafficVisible}
        onClick={toggleTraffic}
      >
        <svg viewBox="0 0 512 512" aria-hidden="true" fill="currentColor">
          <path d="M223.9 32l-76.2 0c-29.4 0-55.1 20.1-62.1 48.6L1.4 420.5C-6.1 450.7 16.8 480 48 480l175.9 0 0-64c0-17.7 14.3-32 32-32s32 14.3 32 32l0 64 176.1 0c31.2 0 54.1-29.3 46.6-59.5L426.5 80.6C419.4 52.1 393.8 32 364.3 32l-76.4 0 0 64c0 17.7-14.3 32-32 32s-32-14.3-32-32l0-64zm64 192l0 64c0 17.7-14.3 32-32 32s-32-14.3-32-32l0-64c0-17.7 14.3-32 32-32s32 14.3 32 32z" />
        </svg>
      </button>
      {showZoomControls ? (
        <div className="orders-map-zoom">
          <Slider
            orientation="vertical"
            aria-label="Масштаб карты"
            min={10}
            max={20}
            step={1}
            value={Math.min(20, Math.max(10, zoomValue))}
            onChange={(_, value) => {
              if (typeof value === 'number') setZoomValue(value);
            }}
            onChangeCommitted={(_, value) => {
              if (typeof value === 'number') map?.setZoom(value, { duration: 100 });
            }}
          />
        </div>
      ) : null}
      <ErrorModal
        open={trafficErrorOpen}
        errorText="Пробки сейчас недоступны на сайте. Попробуйте позже."
        onClose={() => setTrafficErrorOpen(false)}
      />
    </>
  );
}

function OrdersMapRefreshButton() {
  const getOrders = useOrdersStore((state) => state.getOrders);
  const busy = useOrdersStore((state) => state.isClick);
  const isOnline = useConnectivityStore((state) => state.isOnline);
  const disabled = busy;

  if (!isOnline) return null;

  return (
    <button
      type="button"
      className="orders-map-refresh"
      data-testid="orders-map-refresh"
      aria-label="Обновить заказы"
      aria-busy={busy}
      disabled={disabled}
      onClick={() => {
        if (!disabled) void getOrders(true);
      }}
    >
      <CachedIcon aria-hidden="true" />
    </button>
  );
}

function OrdersMapBottomControls({
  orders,
  globalFontSize,
  iconColor,
  activeTypeColor,
  offline = false,
}: {
  orders: ReturnType<typeof useOrdersMapScreen>['orders'];
  globalFontSize: number;
  iconColor: string;
  activeTypeColor: string;
  offline?: boolean;
}) {
  return (
    <>
      <div
        className={`orders-map-type-controls${offline ? ' orders-map-type-controls--offline' : ''}`}
        style={{ fontSize: globalFontSize }}
      >
        <Button
          className="noselect"
          style={{
            flex: 3,
            color: orders.type.id === 1 ? activeTypeColor : '#fff',
            fontWeight: 'bold',
          }}
          onClick={() => orders.setType({ id: 1, text: 'Активные' }, -1)}
        >
          Активные
        </Button>
        <Button
          className="noselect"
          style={{
            flex: 1,
            color: orders.type.id === 2 ? activeTypeColor : '#fff',
            fontWeight: 'bold',
          }}
          onClick={() => orders.setType({ id: 2, text: 'Мои отмеченные' }, -1)}
        >
          Мои
        </Button>
        <Button
          className="noselect"
          style={{
            flex: 3,
            color: orders.type.id === 5 ? activeTypeColor : '#fff',
            fontWeight: 'bold',
          }}
          onClick={() => orders.setType({ id: 5, text: 'У других курьеров' }, -1)}
        >
          У других
        </Button>
      </div>

      <div className="orders-map-limit-controls">
        <Typography
          style={{ fontSize: globalFontSize, fontWeight: 'bold', color: iconColor }}
          component="span"
        >
          {orders.limit}
        </Typography>
        {orders.limit_count?.length > 0 ? (
          <Typography
            style={{ fontSize: globalFontSize, fontWeight: 'bold', color: iconColor }}
            component="span"
          >
            {orders.limit_count}
          </Typography>
        ) : null}
      </div>
    </>
  );
}

export function OrdersMapScreen() {
  const {
    setMapInstance,
    viewport,
    header,
    orders,
    iconColor,
    getHome,
    centerOnCoordinate,
    handleConfirm,
  } = useOrdersMapScreen();
  useOrdersRefreshOnReturn();
  const acceptedOrderIds = useOrderRecommendationStore((state) => state.acceptedOrderIds);
  const recommendationOrderTypeId = useOrderRecommendationStore((state) => state.orderTypeId);
  const isRecommendationRouteVisible = useOrderRecommendationStore((state) => state.isRouteVisible);
  const resetOrderRecommendation = useOrderRecommendationStore((state) => state.reset);
  const pointId = useSettingsStore((state) => state.pointId);
  const mapHintsEnabled = useSettingsStore((state) =>
    state.settings?.map_hints === undefined
      ? true
      : normalizeBooleanSetting(state.settings.map_hints)
  );
  const aiRecommendEnabled = useSettingsStore((state) =>
    normalizeBooleanSetting(state.settings?.ai_recommend)
  );
  const isOnline = useConnectivityStore((state) => state.isOnline);
  const visibleMarkerOrders = useMemo(() => {
    if (
      !isOnline ||
      !aiRecommendEnabled ||
      !isRecommendationRouteVisible ||
      recommendationOrderTypeId !== orders.type.id
    ) {
      return orders.orders;
    }

    const hiddenIds = new Set(acceptedOrderIds);
    return orders.orders.filter((order) => !hiddenIds.has(order.id));
  }, [
    acceptedOrderIds,
    aiRecommendEnabled,
    isOnline,
    isRecommendationRouteVisible,
    orders.orders,
    orders.type.id,
    recommendationOrderTypeId,
  ]);
  const houseGroups = useMemo(
    () => groupOrdersByMapLocation(visibleMarkerOrders, orders.type.id === 5),
    [orders.type.id, visibleMarkerOrders]
  );
  const showEntrances = isOnline && (viewport?.zoom ?? 0) >= ENTRANCE_ZOOM;
  const markerGroups = useMemo(
    () => (showEntrances ? splitGroupsByEntrance(houseGroups) : houseGroups),
    [houseGroups, showEntrances]
  );
  const groups = useMemo(
    () => positionGroupedTimes(markerGroups, viewport),
    [markerGroups, viewport]
  );
  const hasMounted = useSyncExternalStore(
    subscribeToClientMount,
    () => true,
    () => false
  );
  const [onlineMapAttempt, setOnlineMapAttempt] = useState(0);
  const [onlineMapReady, setOnlineMapReady] = useState(false);
  const [onlineMapError, setOnlineMapError] = useState<string | null>(null);
  const [onlineMapInstance, setOnlineMapInstance] = useState<LegacyMapInstance | null>(null);
  const mapStageRef = useRef<HTMLDivElement | null>(null);
  const onlineMapReadyTimerRef = useRef<number | null>(null);
  const canResetRecommendationOnUnmountRef = useRef(false);
  const isDarkMap = header.darkTheme;
  const isOpenMenu = useHeaderStore((state) => Boolean(state.isOpenMenu));
  const activeTypeColor = header.darkTheme ? appDarkSuccessPalette.text : 'green';
  const isOfflineFallback = hasMounted && !isOnline;

  const syncMapViewport = useCallback(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      return;
    }

    if (window.scrollY !== 0 || window.scrollX !== 0) {
      window.scrollTo?.(0, 0);
    }

    const root = document.documentElement;
    const visualViewport = window.visualViewport;
    const scale = visualViewport?.scale ?? 1;
    const isUnscaled = !Number.isFinite(scale) || Math.abs(scale - 1) < 0.02;

    if (isUnscaled) {
      const vvHeight =
        visualViewport && Number.isFinite(visualViewport.height) && visualViewport.height > 0
          ? visualViewport.height
          : 0;
      const fallbackHeight =
        Number.isFinite(window.innerHeight) && window.innerHeight > 0 ? window.innerHeight : 0;
      const resolvedHeight = Math.round(vvHeight || fallbackHeight);
      const offsetTop =
        visualViewport && Number.isFinite(visualViewport.offsetTop)
          ? Math.max(0, Math.round(visualViewport.offsetTop))
          : 0;

      if (resolvedHeight > 0) {
        root.style.setProperty('--map-viewport-height', `${resolvedHeight}px`);
      }
      root.style.setProperty('--map-viewport-offset-top', `${offsetTop}px`);
    } else {
      root.style.removeProperty('--map-viewport-height');
      root.style.setProperty('--map-viewport-offset-top', '0px');
    }
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      return undefined;
    }

    const root = document.documentElement;
    root.dataset.mapFullscreen = 'true';
    syncMapViewport();

    let frameId: number | null = null;
    const scheduleSync = () => {
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
      frameId = window.requestAnimationFrame(() => {
        frameId = null;
        syncMapViewport();
      });
    };

    window.addEventListener('resize', scheduleSync);
    window.addEventListener('orientationchange', scheduleSync);
    const visualViewport = window.visualViewport;
    visualViewport?.addEventListener('resize', scheduleSync);
    visualViewport?.addEventListener('scroll', scheduleSync);

    return () => {
      window.removeEventListener('resize', scheduleSync);
      window.removeEventListener('orientationchange', scheduleSync);
      visualViewport?.removeEventListener('resize', scheduleSync);
      visualViewport?.removeEventListener('scroll', scheduleSync);
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
      delete root.dataset.mapFullscreen;
      root.style.removeProperty('--map-viewport-height');
      root.style.removeProperty('--map-viewport-offset-top');
    };
  }, [syncMapViewport]);

  useEffect(() => {
    if (typeof window === 'undefined' || isOpenMenu) {
      return undefined;
    }

    syncMapViewport();
    const fastTimer = window.setTimeout(() => {
      syncMapViewport();
      onlineMapInstance?.container?.fitToViewport?.();
    }, 120);
    const settleTimer = window.setTimeout(() => {
      syncMapViewport();
      onlineMapInstance?.container?.fitToViewport?.();
    }, 320);

    return () => {
      window.clearTimeout(fastTimer);
      window.clearTimeout(settleTimer);
    };
  }, [isOpenMenu, onlineMapInstance, syncMapViewport]);

  useEffect(() => {
    if (!onlineMapInstance || typeof window === 'undefined') {
      return undefined;
    }

    let resizeFrame: number | null = null;
    const scheduleFit = () => {
      if (resizeFrame !== null) {
        window.cancelAnimationFrame(resizeFrame);
      }
      resizeFrame = window.requestAnimationFrame(() => {
        resizeFrame = null;
        onlineMapInstance.container?.fitToViewport?.();
      });
    };

    const stage = mapStageRef.current;
    const resizeObserver =
      stage && typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleFit) : null;
    if (stage) {
      resizeObserver?.observe(stage);
    }

    window.addEventListener('resize', scheduleFit);
    window.addEventListener('orientationchange', scheduleFit);
    const visualViewport = window.visualViewport;
    visualViewport?.addEventListener('resize', scheduleFit);

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', scheduleFit);
      window.removeEventListener('orientationchange', scheduleFit);
      visualViewport?.removeEventListener('resize', scheduleFit);
      if (resizeFrame !== null) {
        window.cancelAnimationFrame(resizeFrame);
      }
    };
  }, [onlineMapInstance]);

  useEffect(() => {
    if (!aiRecommendEnabled) resetOrderRecommendation();
  }, [aiRecommendEnabled, resetOrderRecommendation]);

  useEffect(() => {
    if (!isOnline) {
      if (onlineMapReadyTimerRef.current !== null) {
        window.clearTimeout(onlineMapReadyTimerRef.current);
        onlineMapReadyTimerRef.current = null;
      }

      let cancelled = false;
      queueMicrotask(() => {
        if (!cancelled) {
          setOnlineMapReady(false);
          setOnlineMapAttempt(0);
        }
      });

      return () => {
        cancelled = true;
      };
    }

    void ensureOfflineMapAssets().catch((error) => {
      devLog('offline_map_cache_failed', 'Не удалось сохранить офлайн-карту', error);
    });
    // Execute modules while online; a cached file alone is not a loaded module.
    void loadOfflineMapRuntime().catch((error) => {
      devLog('offline_map_runtime_warmup_failed', 'Не удалось подготовить офлайн-карту', error);
    });

    return undefined;
  }, [isOnline]);

  useEffect(() => {
    if (!hasMounted || !isOnline || onlineMapReady) {
      return undefined;
    }

    if (onlineMapAttempt >= ONLINE_MAP_MAX_ATTEMPTS - 1) {
      return undefined;
    }

    const retryTimer = window.setTimeout(() => {
      setOnlineMapAttempt((attempt) => attempt + 1);
    }, ONLINE_MAP_RETRY_DELAY_MS);

    return () => window.clearTimeout(retryTimer);
  }, [hasMounted, isOnline, onlineMapAttempt, onlineMapReady]);

  useEffect(
    () => () => {
      if (onlineMapReadyTimerRef.current !== null) {
        window.clearTimeout(onlineMapReadyTimerRef.current);
      }
    },
    []
  );

  useEffect(() => {
    const commitTimer = window.setTimeout(() => {
      canResetRecommendationOnUnmountRef.current = true;
    }, 0);

    return () => {
      window.clearTimeout(commitTimer);
      if (canResetRecommendationOnUnmountRef.current) resetOrderRecommendation();
    };
  }, [resetOrderRecommendation]);

  const handleOnlineMapInstance = useCallback(
    (instance: any) => {
      setMapInstance(instance);
      setOnlineMapInstance(instance);

      if (!instance) {
        if (onlineMapReadyTimerRef.current !== null) {
          window.clearTimeout(onlineMapReadyTimerRef.current);
          onlineMapReadyTimerRef.current = null;
        }

        return;
      }

      instance.container?.fitToViewport?.();

      if (onlineMapReadyTimerRef.current !== null) {
        window.clearTimeout(onlineMapReadyTimerRef.current);
      }

      onlineMapReadyTimerRef.current = window.setTimeout(() => {
        instance.container?.fitToViewport?.();
        setOnlineMapReady(true);
        onlineMapReadyTimerRef.current = null;
      }, 500);
    },
    [setMapInstance]
  );

  if (isOfflineFallback) {
    return (
      <>
        <OrdersFilterSheet />

        <OrdersOfflineMap
          pointId={pointId}
          groups={houseGroups}
          home={orders.home}
          dark={isDarkMap}
          theme={resolveMarkerTheme(header.theme, isDarkMap)}
          mapScale={header.mapScale}
          showZoomControls={header.is_scaleMap}
          showCompass={mapHintsEnabled}
          typeText={orders.type.text}
          globalFontSize={header.globalFontSize}
          onOpenOrders={orders.showOrdersMap}
          onHomeClick={getHome}
        >
          <OrdersMapBottomControls
            offline
            orders={orders}
            globalFontSize={header.globalFontSize}
            iconColor={iconColor}
            activeTypeColor={activeTypeColor}
          />
        </OrdersOfflineMap>

        <OrderConfirmModal
          open={orders.modalConfirm}
          orderId={orders.order_finish_id}
          typeConfirm={orders.type_confirm}
          busy={orders.isClick || orders.is_load}
          onClose={() => orders.setActiveConfirm(false, null, true, null, null)}
          onConfirm={handleConfirm}
        />
      </>
    );
  }

  return (
    <>
      <OrdersFilterSheet />

      <OrdersMapRasterFilter />

      <div ref={mapStageRef} className="orders-map-stage">
        {orders.home ? (
          <>
            {!onlineMapReady && !orders.is_load ? (
              <div className="orders-map-stage__loading">
                {onlineMapError && onlineMapAttempt >= ONLINE_MAP_MAX_ATTEMPTS - 1 ? (
                  <Typography>{onlineMapError}</Typography>
                ) : (
                  <CircularProgress aria-label="Загрузка карты" size={36} />
                )}
              </div>
            ) : null}

            <div
              className={`orders-map-stage__map orders-map-stage__online-map${
                onlineMapReady ? ' orders-map-stage__online-map--ready' : ''
              }`}
              data-map-theme={isDarkMap ? 'dark' : 'light'}
              style={{
                backgroundColor: isDarkMap ? '#2e3c4e' : undefined,
              }}
            >
              <YMaps
                key={`orders-online-map-${onlineMapAttempt}`}
                query={{
                  lang: 'ru_RU',
                  ...(YANDEX_MAPS_API_KEY ? { apikey: YANDEX_MAPS_API_KEY } : {}),
                }}
              >
                <Map
                  key={`${onlineMapAttempt}:${orders.home.center.join(',')}`}
                  defaultState={orders.home as HomeLocation}
                  options={{ suppressMapOpenBlock: true, autoFitToViewport: 'always' }}
                  instanceRef={handleOnlineMapInstance}
                  onError={(error) =>
                    setOnlineMapError(
                      error instanceof Error ? error.message : 'Не удалось открыть карту'
                    )
                  }
                  width="100%"
                  height="100%"
                  className="orders-map-stage__canvas"
                  style={{ width: '100%', height: '100%' }}
                  modules={['traffic.provider.Actual']}
                >
                  <OrdersMapObjects
                    header={header}
                    orders={orders}
                    groups={groups}
                    getHome={getHome}
                  />
                  {aiRecommendEnabled && orders.type.id === 1 ? (
                    <ActiveOrderRecommendationMapLayer
                      map={onlineMapInstance}
                      orders={orders.orders}
                      isDark={isDarkMap}
                      orderTypeId={orders.type.id}
                      mapScale={header.mapScale}
                    />
                  ) : null}
                </Map>
                <OrdersMapOnlineControls
                  map={onlineMapInstance}
                  initialZoom={orders.home.zoom}
                  showZoomControls={header.is_scaleMap}
                />
              </YMaps>
            </div>

            <OrdersMapRefreshButton />

            <div className="location_svg">
              <Button onClick={orders.set_type_location} aria-label="Показать мою геопозицию">
                {orders.type_location === 'location' ? (
                  <LocationOnIcon style={{ color: iconColor }} />
                ) : orders.type_location === 'watch' ? (
                  <PinDropIcon style={{ color: iconColor }} />
                ) : (
                  <LocationOffIcon style={{ color: iconColor }} />
                )}
              </Button>
            </div>

            {mapHintsEnabled ? (
              <OrdersMapCompass
                groups={groups}
                viewport={viewport}
                globalFontSize={header.globalFontSize}
                onCenter={centerOnCoordinate}
              />
            ) : null}

            {aiRecommendEnabled && orders.type.id === 1 && (
              <OrderRecommendationControl
                surface="map"
                orders={orders.orders}
                pointId={pointId ? Number(pointId) : null}
                limit={orders.limit || ''}
                limitCount={orders.limit_count || ''}
                globalFontSize={header.globalFontSize}
                orderTypeId={orders.type.id}
                disabled={orders.isClick || orders.is_load}
              />
            )}
          </>
        ) : null}

        <OrdersMapBottomControls
          orders={orders}
          globalFontSize={header.globalFontSize}
          iconColor={iconColor}
          activeTypeColor={activeTypeColor}
        />
      </div>

      <OrderConfirmModal
        open={orders.modalConfirm}
        orderId={orders.order_finish_id}
        typeConfirm={orders.type_confirm}
        busy={orders.isClick || orders.is_load}
        onClose={() => orders.setActiveConfirm(false, null, true, null, null)}
        onConfirm={handleConfirm}
      />
    </>
  );
}
