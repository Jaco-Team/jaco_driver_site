import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import type { HomeLocation } from '@/entities/order/model/order.types';
import {
  ENTRANCE_ZOOM,
  getGroupedMarkerTimes,
  splitGroupsByEntrance,
  type OrderMapGroup,
} from '@/entities/order/model/orderMapGroups';
import { sanitizeCssColor } from '@/shared/lib/escapeHtml';
import { devLog } from '@/shared/lib/devLog';
import { getOfflineMapRegionId } from '@/shared/lib/offline/offlineMapRegionId';
import {
  loadOfflineMapRuntime,
  type OfflineMapHandle,
  type OfflineRuntimeGroup,
} from '@/shared/lib/offline/offlineMapRuntime';
import { positionGroupedTimes, type MapViewport } from '../model/mapViewport';
import { useOfflineMapStore } from '@/entities/offline-map/model/offlineMap.store';
import { OrdersMapCompass } from './OrdersMapCompass';
import { OrdersMapOfflineList } from './OrdersMapOfflineList';
import { OrdersMapRasterFilter } from './OrdersMapRasterFilter';

function getErrorText(error: unknown): string {
  devLog('offline_map_open_failed', 'Не удалось открыть офлайн-карту', error);
  return error instanceof Error && error.message
    ? error.message
    : 'Не удалось открыть сохранённую карту.';
}

interface OrdersOfflineMapProps {
  pointId: number | null;
  groups: OrderMapGroup[];
  home: HomeLocation | null;
  dark: boolean;
  theme: string;
  mapScale: string;
  showZoomControls: boolean;
  typeText: string;
  globalFontSize: number;
  onOpenOrders: (selection: number | number[]) => void;
  onHomeClick: () => void;
  showCompass?: boolean;
  children?: ReactNode;
}

export function OrdersOfflineMap({
  pointId,
  groups: houseGroups,
  home,
  dark,
  theme,
  mapScale,
  showZoomControls,
  typeText,
  globalFontSize,
  onOpenOrders,
  onHomeClick,
  showCompass = true,
  children,
}: OrdersOfflineMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapHandleRef = useRef<OfflineMapHandle | null>(null);
  const onOpenOrdersRef = useRef(onOpenOrders);
  const onHomeClickRef = useRef(onHomeClick);
  const [isReady, setIsReady] = useState(false);
  const [error, setError] = useState('');
  // Reopen when validation finds eviction, expiry metadata or a repaired map.
  // Progress of an update does not change the installed package.
  const savedMapsState = useOfflineMapStore((state) =>
    Object.entries(state.maps)
      .map(([id, map]) => `${id}:${map.expiresAt}:${Boolean(map.incomplete)}`)
      .sort()
      .join('|')
  );
  const [viewport, setViewport] = useState<MapViewport | null>(null);
  const showEntrances = (viewport?.zoom ?? 0) >= ENTRANCE_ZOOM;
  const markerGroups = useMemo(
    () => (showEntrances ? splitGroupsByEntrance(houseGroups) : houseGroups),
    [houseGroups, showEntrances]
  );
  const groups = useMemo(
    () => positionGroupedTimes(markerGroups, viewport),
    [markerGroups, viewport]
  );
  const runtimeGroups = useMemo<OfflineRuntimeGroup[]>(
    () =>
      groups.map((group) => ({
        key: group.key,
        coordinate: group.coordinate,
        offsetY: group.offsetY,
        labelPosition: group.labelPosition,
        orderIds: group.orders.map((order) => order.id),
        orderId: group.representative.id,
        idText: group.representative.id_text || `#${group.representative.id}`,
        address: group.representative.addr || '',
        label:
          group.representative.point_text ||
          group.representative.id_text ||
          `#${group.representative.id}`,
        color: sanitizeCssColor(group.statusColors[0]),
        times: getGroupedMarkerTimes(group).map(({ label, color }) => ({
          label,
          color: sanitizeCssColor(color),
        })),
        count: group.count,
        isLocation: Boolean(group.representative.close_time_),
      })),
    [groups]
  );
  const runtimeGroupsRef = useRef(runtimeGroups);
  const homeLatitude = home?.center?.[0];
  const homeLongitude = home?.center?.[1];
  const homeCenter = useMemo<[number, number] | undefined>(
    () =>
      typeof homeLatitude === 'number' &&
      Number.isFinite(homeLatitude) &&
      typeof homeLongitude === 'number' &&
      Number.isFinite(homeLongitude)
        ? [homeLatitude, homeLongitude]
        : undefined,
    [homeLatitude, homeLongitude]
  );

  useEffect(() => {
    onOpenOrdersRef.current = onOpenOrders;
    onHomeClickRef.current = onHomeClick;
  }, [onHomeClick, onOpenOrders]);

  useEffect(() => {
    runtimeGroupsRef.current = runtimeGroups;
    mapHandleRef.current?.updateGroups(runtimeGroups);
  }, [runtimeGroups]);

  useEffect(() => {
    const container = containerRef.current;

    if (!container) {
      return undefined;
    }

    let cancelled = false;
    let mapHandle: OfflineMapHandle | null = null;
    const abortController = new AbortController();

    setIsReady(false);
    setError('');
    setViewport(null);

    void loadOfflineMapRuntime()
      .then((runtime) =>
        runtime.mount({
          container,
          signal: abortController.signal,
          pointId: getOfflineMapRegionId(pointId, home),
          center: homeCenter,
          zoom: home?.zoom,
          entranceZoom: ENTRANCE_ZOOM,
          groups: runtimeGroupsRef.current,
          dark,
          theme,
          mapScale,
          globalFontSize,
          showZoomControls,
          onOrderClick: (ids) => onOpenOrdersRef.current(ids),
          onHomeClick: () => onHomeClickRef.current(),
          onViewportChange: setViewport,
          onReady: () => {
            if (!cancelled) {
              setIsReady(true);
            }
          },
          onError: (runtimeError) => {
            if (!cancelled) {
              setError(getErrorText(runtimeError));
            }
          },
        })
      )
      .then((handle) => {
        if (cancelled) {
          handle.destroy();
          return;
        }

        mapHandle = handle;
        mapHandleRef.current = handle;
        handle.updateGroups(runtimeGroupsRef.current);
      })
      .catch((runtimeError) => {
        if (!cancelled) {
          setError(getErrorText(runtimeError));
        }
      });

    return () => {
      cancelled = true;
      abortController.abort();
      if (mapHandleRef.current === mapHandle) {
        mapHandleRef.current = null;
      }
      mapHandle?.destroy();
    };
  }, [
    dark,
    globalFontSize,
    home,
    homeCenter,
    mapScale,
    pointId,
    showZoomControls,
    theme,
    savedMapsState,
  ]);

  const centerOnCoordinate = (coordinate: [number, number]) => {
    mapHandleRef.current?.centerOnCoordinate(coordinate);
  };

  return (
    <div className="orders-offline-map-stage" data-map-theme={dark ? 'dark' : 'light'}>
      <OrdersMapRasterFilter />
      <div
        ref={containerRef}
        className="orders-offline-map-stage__map"
        aria-label="Сохранённая офлайн-карта заказов"
      />

      {showCompass && isReady && !error ? (
        <OrdersMapCompass
          groups={groups}
          viewport={viewport}
          globalFontSize={globalFontSize}
          onCenter={centerOnCoordinate}
        />
      ) : null}

      {!isReady && !error ? (
        <div className="orders-offline-map-status">Открываем сохранённую карту…</div>
      ) : null}

      {error ? (
        <div className="orders-offline-map-stage__fallback">
          <OrdersMapOfflineList
            mapError={error}
            groups={houseGroups}
            typeText={typeText}
            globalFontSize={globalFontSize}
            onOpenOrders={onOpenOrders}
          />
        </div>
      ) : null}

      {children}
    </div>
  );
}
