import { finishOwner, pendingFinishes } from './pendingFinishes';
import { createWithEqualityFn } from 'zustand/traditional';
import { shallow } from 'zustand/shallow';
import {
  Order,
  OrderType,
  HomeLocation,
  PayData,
  DelOrder,
  ORDER_TYPES,
  ORDER_STATUS_TYPES,
  TYPE_STATUS_MAP,
} from './order.types';
import {
  normalizeOrderRow,
  filterOrdersByTypes,
  restoreOrderStatusSelection,
  ORDER_STATUS_FILTER_VERSION,
} from './order.utils';
import { getOrderMapLocationKey } from './orderMapGroups';
import { getApiErrorInfo } from '@/shared/api/errors';
import { getAuthToken } from '@/shared/api/token';
import { log } from '@/components/analytics';
import { devLog } from '@/shared/lib/devLog';
import { describeGeolocationError, readDriverPosition } from '@/shared/lib/geolocation';
import { useSettingsStore } from '@/entities/settings';
import {
  isAppOnline,
  markAppOffline,
  useConnectivityStore,
} from '@/features/offline/model/connectivity.store';
import { readOfflineCache, writeOfflineCache } from '@/shared/lib/offline/cache';
import { emitOrderTakeStarted, emitSuccessfulOrderAction } from '@/shared/lib/orderActionEvents';
import { isConnectivityError } from '@/shared/lib/offline/isConnectivityError';
import {
  fetchOrders,
  actionOrder as apiActionOrder,
  checkFakeOrder as apiCheckFakeOrder,
  getPayQr as apiGetPayQr,
  hideDelOrders as apiHideDelOrders,
  checkPayOrder as apiCheckPayOrder,
  normalizeOrdersResponse,
} from '../api/order.api';

const cachedOrders = readOfflineCache()?.orders ?? null;
const initialStatusSelection = restoreOrderStatusSelection(
  cachedOrders?.type_dop,
  cachedOrders?.statusFilterVersion
);
const initialSourceOrders = cachedOrders?.sourceOrders ?? cachedOrders?.orders ?? [];
const initialType = cachedOrders?.type ?? { id: 1, text: 'Активные' };

function getSelectedPointId(): number | null {
  return useSettingsStore.getState().pointId;
}

function getOrdersContextKey(typeId: number, pointId = getSelectedPointId()): string {
  return `${pointId ?? 'all'}:${typeId}`;
}

const initialOrdersByContext: Record<string, Order[]> = {
  ...(cachedOrders?.ordersByContext ?? {}),
};
let ordersWarmupPromise: Promise<void> | null = null;
let pendingOrdersWarmup: {
  pointId: number | null;
  activeTypeId: number;
  token: string | null;
} | null = null;
const inactiveOrdersSyncedAt = new Map<string, number>();
const INACTIVE_ORDERS_REFRESH_INTERVAL_MS = 45_000;
let activeOrdersRequestContextKey = '';
let activeOrdersRequestToken: string | null = null;
let ordersRequestSequence = 0;
let latestOrdersRequestId = 0;
const latestOrdersRequestByContext = new Map<string, number>();

if (cachedOrders && !initialOrdersByContext[getOrdersContextKey(cachedOrders.type.id)]) {
  initialOrdersByContext[getOrdersContextKey(cachedOrders.type.id)] = cachedOrders.sourceOrders;
}

function isApiOk(st: unknown): boolean {
  return st === true || st === 1 || st === '1';
}

function nestedApiStatus(res: { st?: unknown; text?: string; data?: unknown }): {
  st?: unknown;
  text?: string;
} {
  const nested = res.data;
  if (nested && typeof nested === 'object') {
    return nested as { st?: unknown; text?: string };
  }
  return res;
}

function formatOrderError(error: unknown): string {
  if (isConnectivityError(error) || !isAppOnline()) {
    return 'Нет интернета. Действие будет доступно после восстановления связи.';
  }

  const message = getApiErrorInfo(error).message.trim();

  return message || 'Не удалось выполнить запрос.';
}

function persistOrdersSnapshot(state: {
  orders: Order[];
  sourceOrders: Order[];
  ordersByContext: Record<string, Order[]>;
  type: OrderType;
  type_dop: string[];
  update_interval: number;
  limit: string;
  limit_count: string;
  home: HomeLocation | null;
  driver_pay: boolean;
  driver_need_gps: boolean;
}): boolean {
  return writeOfflineCache({
    orders: {
      orders: state.orders,
      sourceOrders: state.sourceOrders,
      ordersByContext: state.ordersByContext,
      type: state.type,
      type_dop: state.type_dop,
      statusFilterVersion: ORDER_STATUS_FILTER_VERSION,
      update_interval: state.update_interval,
      limit: state.limit,
      limit_count: state.limit_count,
      home: state.home,
      driver_pay: state.driver_pay,
      driver_need_gps: state.driver_need_gps,
    },
  });
}

// A request may finish after another section has confirmed completion.
// Preserve only transitions that happened while this request was waiting.
function preserveNewlyCompletedOrders(
  orders: Order[],
  before: Record<string, Order[]>,
  current: Record<string, Order[]>,
  scopePrefix: string
): Order[] {
  const completedIn = (cache: Record<string, Order[]>) =>
    Object.entries(cache)
      .filter(([key]) => key.startsWith(scopePrefix))
      .flatMap(([, rows]) => rows.filter((order) => Number(order.status_order) === 6));
  const alreadyCompleted = new Set(completedIn(before).map((order) => order.id));
  const newlyCompleted = new Map(
    completedIn(current)
      .filter((order) => !alreadyCompleted.has(order.id))
      .map((order) => [order.id, order])
  );
  return orders.map((order) =>
    Number(order.status_order) === 6 ? order : (newlyCompleted.get(order.id) ?? order)
  );
}

function hasHomeMoved(current: HomeLocation | null, next: HomeLocation | null): boolean {
  if (!next) {
    return false;
  }

  if (!current) {
    return true;
  }

  return current.center[0] !== next.center[0] || current.center[1] !== next.center[1];
}

interface OrdersStore {
  // State
  orders: Order[];
  sourceOrders: Order[];
  ordersByContext: Record<string, Order[]>;
  isOpenMenu: boolean;
  update_interval: number;
  limit: string;
  limit_count: string;
  token: string;
  notifToken: string;
  type: OrderType;
  types: OrderType[];
  types_dop: OrderType[];
  type_dop: string[];
  is_showModalTypeDop: boolean;
  showErrOrder: boolean;
  textErrOrder: string;
  is_load: boolean;
  map: any | null;
  showOrders: Order[];
  isOpenOrderMap: boolean;
  del_orders: DelOrder[];
  showPay: boolean;
  payData: PayData | null;
  modalConfirm: boolean;
  is_map: boolean;
  order_finish_id: number | null;
  order_finish_is_delete: boolean | null;
  type_confirm: string | null;
  isClick: boolean;
  driver_pay: boolean;
  typeToStatus: Record<number, string>;
  is_check: boolean;
  ordersRefreshPending: boolean;
  location_driver: [number, number] | null;
  location_driver_time_text: string;
  home: HomeLocation | null;
  type_location: 'none' | 'location' | 'watch';
  id_watch: number | null;
  driver_need_gps: boolean;

  // Actions
  setShowPay: (active: boolean) => void;
  setActiveConfirm: (
    active: boolean,
    order_finish_id?: number | null,
    is_map?: boolean,
    type_confirm?: string | null,
    order_finish_is_delete?: boolean | null
  ) => void;
  showModalTypeDop: (is_show: boolean) => void;
  setTypeDop: (type: string[]) => void;
  setUpdateInterval: (interval: number) => void;
  hideDelOrders: () => Promise<void>;
  setToken: (token: string) => void;
  setNotifToken: (token: string) => void;
  closeErrOrder: () => void;
  openErrOrder: (text: string) => void;
  getOrders: (is_reload?: boolean) => Promise<void>;
  set_type_location: () => void;
  showLocationDriver: () => Promise<void>;
  MyCurrentLocation: (options?: { silent?: boolean }) => Promise<void>;
  showOrdersMap: (selection: number | string | number[]) => void;
  setType: (type: OrderType, pointId?: number) => void;
  switchPoint: (pointId: number | null) => void;
  setCloseMenu: () => void;
  setOpenMenu: () => void;
  actionFinishOrder: (order_id: number, is_map?: boolean) => Promise<void>;
  actionCencelOrder: (order_id: number, is_map?: boolean) => Promise<void>;
  actionGetOrder: (order_id: number, is_map?: boolean) => Promise<void>;
  actionFakeOrder: (order_id: number, is_map?: boolean) => Promise<void>;
  actionPayOrder: (order_id: number, is_map?: boolean) => Promise<void>;
  clearMap: () => void;
  renderMap: (home: any, orders: Order[]) => void;
  closeOrderMap: () => void;
  getCheckStatusPay: (params: {
    data: { order_id: number; is_map: boolean };
    latitude?: string;
    longitude?: string;
  }) => Promise<void>;
  checkPos: (callback: (coords: { latitude: string; longitude: string }) => void) => void;
  actionOrder: (params: {
    data: { order_id: number; type: number; is_map: boolean; point_id?: number };
    latitude: string;
    longitude: string;
  }) => Promise<void>;
  actionOrderFake: (params: {
    data: { order_id: number; type: number; is_map: boolean };
    latitude: string;
    longitude: string;
  }) => Promise<void>;
  actionPay: (params: {
    data: { order_id: number; is_map: boolean };
    latitude: string;
    longitude: string;
  }) => Promise<void>;
}

export const useOrdersStore = createWithEqualityFn<OrdersStore>((set, get) => {
  const confirmFinishedOrders = async (
    orders: Order[],
    pointId: number | null,
    requestOwner: string | null,
    persisted: boolean
  ): Promise<void> => {
    if (!persisted || finishOwner() !== requestOwner) return;
    const ids = orders
      .filter(
        (order) =>
          Number(order.status_order) === 6 &&
          pendingFinishes.find(requestOwner, pointId, order.id)?.acknowledged
      )
      .map((order) => order.id);
    if (ids.length > 0) await pendingFinishes.confirmAcknowledged(requestOwner, pointId, ids);
  };

  const warmOrdersCache = (pointId: number | null, activeTypeId: number): void => {
    const requestToken = getAuthToken();
    if (ordersWarmupPromise) {
      pendingOrdersWarmup = { pointId, activeTypeId, token: requestToken };
      return;
    }

    if (!isAppOnline() || getSelectedPointId() !== pointId) {
      return;
    }

    const now = Date.now();
    const inactiveTypes = get().types.filter((item) => item.id !== activeTypeId);
    const unsyncedTypes = inactiveTypes.filter(
      (item) => !inactiveOrdersSyncedAt.has(getOrdersContextKey(item.id, pointId))
    );
    const staleTypes = inactiveTypes.filter((item) => {
      const lastSync = inactiveOrdersSyncedAt.get(getOrdersContextKey(item.id, pointId)) ?? 0;
      return now - lastSync >= INACTIVE_ORDERS_REFRESH_INTERVAL_MS;
    });
    // Сначала обновляем все вкладки, включая устаревшие данные из прошлого
    // запуска. После прогрева обновляем по одной вкладке за цикл.
    const typesToWarm =
      unsyncedTypes.length > 0
        ? unsyncedTypes.sort((a, b) => Number(b.id === 5) - Number(a.id === 5))
        : staleTypes
            .sort((a, b) => {
              if (a.id === 5 || b.id === 5) return Number(b.id === 5) - Number(a.id === 5);
              return (
                (inactiveOrdersSyncedAt.get(getOrdersContextKey(a.id, pointId)) ?? 0) -
                (inactiveOrdersSyncedAt.get(getOrdersContextKey(b.id, pointId)) ?? 0)
              );
            })
            .slice(0, 1);

    if (typesToWarm.length === 0) {
      return;
    }

    ordersWarmupPromise = (async () => {
      for (const item of typesToWarm) {
        if (!isAppOnline() || getSelectedPointId() !== pointId || getAuthToken() !== requestToken)
          break;

        const contextKey = getOrdersContextKey(item.id, pointId);
        if (
          get().type.id === item.id ||
          (get().is_check && activeOrdersRequestContextKey === contextKey)
        )
          continue;
        const requestId = ++ordersRequestSequence;
        latestOrdersRequestByContext.set(contextKey, requestId);

        const cacheBeforeRequest = get().ordersByContext;
        try {
          const response = await fetchOrders({
            point_id: pointId ?? undefined,
            type_orders: item.id,
          });
          if (!isAppOnline() || getSelectedPointId() !== pointId || getAuthToken() !== requestToken)
            break;
          if (latestOrdersRequestByContext.get(contextKey) !== requestId) continue;

          const normalized = normalizeOrdersResponse(response);
          normalized.orders = preserveNewlyCompletedOrders(
            normalized.orders,
            cacheBeforeRequest,
            get().ordersByContext,
            `${pointId ?? 'all'}:`
          );
          const ordersByContext = {
            ...get().ordersByContext,
            [contextKey]: normalized.orders,
          };

          set({ ordersByContext });
          persistOrdersSnapshot({ ...get(), ordersByContext });
          inactiveOrdersSyncedAt.set(contextKey, Date.now());
        } catch (error) {
          devLog('orders_cache_warmup_error', 'Orders cache warmup error', error);
        }
      }
    })().finally(() => {
      ordersWarmupPromise = null;

      const pending = pendingOrdersWarmup;
      pendingOrdersWarmup = null;

      if (
        pending &&
        isAppOnline() &&
        getSelectedPointId() === pending.pointId &&
        getAuthToken() === pending.token
      ) {
        warmOrdersCache(pending.pointId, pending.activeTypeId);
      }
    });
  };

  const resolveDriverCoords = async (): Promise<{
    latitude: string;
    longitude: string;
  } | null> => {
    if (!get().driver_need_gps) {
      return { latitude: '', longitude: '' };
    }

    const result = await readDriverPosition({ showWait: true });

    if (result.blocked) {
      get().openErrOrder(result.message || 'Не удалось определить местоположение.');
      return null;
    }

    return {
      latitude: result.latitude,
      longitude: result.longitude,
    };
  };

  let payStatusCheckInFlight = false;

  const runLockedOrderAction = async (
    fn: () => Promise<void>,
    allowOffline = false
  ): Promise<void> => {
    if (get().isClick) {
      return;
    }

    if (!allowOffline && !isAppOnline()) {
      if (get().modalConfirm) get().setActiveConfirm(false);
      get().openErrOrder(formatOrderError(new Error('offline')));
      return;
    }

    set({ isClick: true, is_load: true });

    try {
      await fn();
    } catch (err) {
      devLog('orders_action_error', 'Order action error', err);
      get().openErrOrder(
        err instanceof Error && !isAppOnline() ? err.message : formatOrderError(err)
      );
    } finally {
      set({ isClick: false, is_load: false });
    }
  };

  const startOrderAction = () => {
    get().setActiveConfirm(false);
  };

  const invalidateInFlightPointRequests = (pointId: number | null): void => {
    const prefix = `${pointId ?? 'all'}:`;
    const nextSequence = ++ordersRequestSequence;

    for (const item of get().types) {
      latestOrdersRequestByContext.set(`${prefix}${item.id}`, nextSequence);
    }
    latestOrdersRequestByContext.set(getOrdersContextKey(get().type.id, pointId), nextSequence);

    if (get().is_check && activeOrdersRequestContextKey.startsWith(prefix)) {
      activeOrdersRequestContextKey = '';
      set({ is_check: false, ordersRefreshPending: false });
    }
  };

  const applyConfirmedOrderMutation = (
    orderId: number,
    actionType: number,
    pointId: number | null
  ): void => {
    if (actionType !== 1 && actionType !== 2) {
      return;
    }

    const prefix = `${pointId ?? 'all'}:`;
    const state = get();
    const currentOrdersByContext = state.ordersByContext;

    let knownOrder: Order | undefined =
      state.sourceOrders.find((item) => item.id === orderId) ??
      state.showOrders.find((item) => item.id === orderId);

    if (!knownOrder) {
      for (const [key, list] of Object.entries(currentOrdersByContext)) {
        if (!key.startsWith(prefix)) continue;
        const found = list.find((item) => item.id === orderId);
        if (found) {
          knownOrder = found;
          break;
        }
      }
    }

    const nextOrdersByContext: Record<string, Order[]> = { ...currentOrdersByContext };

    if (actionType === 1) {
      const takenOrder: Order | undefined = knownOrder
        ? (() => {
            const wasAssembled = Number(knownOrder.status_order) === 4;
            const nextStatusOrder = wasAssembled ? 5 : knownOrder.status_order;
            const nextStatus = wasAssembled ? 'В пути' : knownOrder.status;
            const nextPointColor =
              Number(nextStatusOrder) === 4 || Number(nextStatusOrder) === 5
                ? '#295fe5'
                : Number(nextStatusOrder) === 1
                  ? '#bababa'
                  : '#b5e737';

            return {
              ...knownOrder,
              is_get: 1,
              is_my: 1,
              status_order: nextStatusOrder,
              status: nextStatus,
              id_text:
                wasAssembled && knownOrder.id_text
                  ? `#${knownOrder.id} В пути`
                  : knownOrder.id_text,
              point_color: nextPointColor,
            };
          })()
        : undefined;

      for (const freeTabId of [1, 3]) {
        const key = `${prefix}${freeTabId}`;
        if (nextOrdersByContext[key]) {
          nextOrdersByContext[key] = nextOrdersByContext[key].filter((item) => item.id !== orderId);
        }
      }

      for (const assignedTabId of [2, 5]) {
        const key = `${prefix}${assignedTabId}`;
        if (nextOrdersByContext[key] && takenOrder) {
          const exists = nextOrdersByContext[key].some((item) => item.id === orderId);
          nextOrdersByContext[key] = exists
            ? nextOrdersByContext[key].map((item) => (item.id === orderId ? takenOrder : item))
            : [...nextOrdersByContext[key], takenOrder];
        }
      }

      const activeContextKey = getOrdersContextKey(state.type.id, pointId);
      const isSamePoint = (getSelectedPointId() ?? null) === (pointId ?? null);

      if (isSamePoint) {
        let nextSourceOrders = state.sourceOrders;
        if (state.type.id === 1 || state.type.id === 3) {
          nextSourceOrders = state.sourceOrders.filter((item) => item.id !== orderId);
          nextOrdersByContext[activeContextKey] = nextSourceOrders;
        } else if ((state.type.id === 2 || state.type.id === 5) && takenOrder) {
          const exists = state.sourceOrders.some((item) => item.id === orderId);
          nextSourceOrders = exists
            ? state.sourceOrders.map((item) => (item.id === orderId ? takenOrder : item))
            : [...state.sourceOrders, takenOrder];
          nextOrdersByContext[activeContextKey] = nextSourceOrders;
        }

        const nextOrders =
          state.type.id === 1 && state.type_dop.length !== state.types_dop.length
            ? filterOrdersByTypes(nextSourceOrders, state.type_dop, state.typeToStatus)
            : nextSourceOrders;

        set({
          ordersByContext: nextOrdersByContext,
          sourceOrders: nextSourceOrders,
          orders: nextOrders,
        });
        persistOrdersSnapshot({
          ...get(),
          ordersByContext: nextOrdersByContext,
          sourceOrders: nextSourceOrders,
          orders: nextOrders,
        });
        return;
      }
    } else if (actionType === 2) {
      const releasedOrder: Order | undefined = knownOrder
        ? (() => {
            const wasOnTheWay = Number(knownOrder.status_order) === 5;
            const nextStatusOrder = wasOnTheWay ? 4 : knownOrder.status_order;
            const nextStatus = wasOnTheWay ? 'Собран' : knownOrder.status;
            const nextPointColor =
              Number(nextStatusOrder) === 4 || Number(nextStatusOrder) === 5
                ? '#108410'
                : Number(nextStatusOrder) === 1
                  ? '#bababa'
                  : '#b5e737';

            return {
              ...knownOrder,
              is_get: 0,
              is_my: 0,
              driver_name: undefined,
              driver_login: null,
              status_order: nextStatusOrder,
              status: nextStatus,
              id_text:
                wasOnTheWay && knownOrder.id_text ? `#${knownOrder.id} Собран` : knownOrder.id_text,
              point_color: nextPointColor,
            };
          })()
        : undefined;

      for (const assignedTabId of [2, 5]) {
        const key = `${prefix}${assignedTabId}`;
        if (nextOrdersByContext[key]) {
          nextOrdersByContext[key] = nextOrdersByContext[key].filter((item) => item.id !== orderId);
        }
      }

      const freeKey = `${prefix}1`;
      const isDelayedPred =
        releasedOrder &&
        Number(releasedOrder.is_pred) === 1 &&
        typeof releasedOrder.to_time_sec === 'number' &&
        releasedOrder.to_time_sec > 90 * 60;
      if (
        nextOrdersByContext[freeKey] &&
        releasedOrder &&
        Number(releasedOrder.is_delete) !== 1 &&
        !isDelayedPred
      ) {
        const exists = nextOrdersByContext[freeKey].some((item) => item.id === orderId);
        if (!exists) {
          nextOrdersByContext[freeKey] = [...nextOrdersByContext[freeKey], releasedOrder];
        }
      }

      const activeContextKey = getOrdersContextKey(state.type.id, pointId);
      const isSamePoint = (getSelectedPointId() ?? null) === (pointId ?? null);

      if (isSamePoint) {
        let nextSourceOrders = state.sourceOrders;
        if (state.type.id === 2 || state.type.id === 5) {
          nextSourceOrders = state.sourceOrders.filter((item) => item.id !== orderId);
          nextOrdersByContext[activeContextKey] = nextSourceOrders;
        } else if (
          state.type.id === 1 &&
          releasedOrder &&
          Number(releasedOrder.is_delete) !== 1 &&
          !isDelayedPred
        ) {
          const exists = state.sourceOrders.some((item) => item.id === orderId);
          nextSourceOrders = exists
            ? state.sourceOrders.map((item) => (item.id === orderId ? releasedOrder : item))
            : [...state.sourceOrders, releasedOrder];
          nextOrdersByContext[activeContextKey] = nextSourceOrders;
        }

        const nextOrders =
          state.type.id === 1 && state.type_dop.length !== state.types_dop.length
            ? filterOrdersByTypes(nextSourceOrders, state.type_dop, state.typeToStatus)
            : nextSourceOrders;

        set({
          ordersByContext: nextOrdersByContext,
          sourceOrders: nextSourceOrders,
          orders: nextOrders,
        });
        persistOrdersSnapshot({
          ...get(),
          ordersByContext: nextOrdersByContext,
          sourceOrders: nextSourceOrders,
          orders: nextOrders,
        });
        return;
      }
    }

    set({ ordersByContext: nextOrdersByContext });
    persistOrdersSnapshot({ ...get(), ordersByContext: nextOrdersByContext });
  };

  return {
    orders:
      initialType.id === 1 && initialStatusSelection.length !== ORDER_STATUS_TYPES.length
        ? filterOrdersByTypes(initialSourceOrders, initialStatusSelection, TYPE_STATUS_MAP)
        : initialSourceOrders,
    sourceOrders: initialSourceOrders,
    ordersByContext: initialOrdersByContext,
    isOpenMenu: false,
    update_interval: cachedOrders?.update_interval ?? 30,
    limit: cachedOrders?.limit ?? '',
    limit_count: cachedOrders?.limit_count ?? '',
    token: '',
    notifToken: '',
    type: initialType,
    types: ORDER_TYPES,
    types_dop: ORDER_STATUS_TYPES,
    type_dop: initialStatusSelection,
    is_showModalTypeDop: false,
    showErrOrder: false,
    textErrOrder: '',
    is_load: false,
    map: null,
    showOrders: [],
    isOpenOrderMap: false,
    del_orders: [],
    showPay: false,
    payData: null,
    modalConfirm: false,
    is_map: false,
    order_finish_id: null,
    order_finish_is_delete: null,
    type_confirm: null,
    isClick: false,
    driver_pay: cachedOrders?.driver_pay ?? false,
    typeToStatus: TYPE_STATUS_MAP,
    is_check: false,
    ordersRefreshPending: false,
    location_driver: null,
    location_driver_time_text: '',
    home: cachedOrders?.home ?? null,
    type_location: 'none',
    id_watch: null,
    driver_need_gps: cachedOrders?.driver_need_gps ?? false,

    setShowPay: (active) => {
      set({ showPay: active });
      if (active === false) {
        set({ payData: null });
      }
    },

    setActiveConfirm: (active, order_finish_id, is_map, type_confirm, order_finish_is_delete) => {
      if (
        active &&
        order_finish_id != null &&
        pendingFinishes.find(finishOwner(), getSelectedPointId(), order_finish_id)?.acknowledged
      )
        return;
      if (active && type_confirm !== 'finish' && !isAppOnline()) {
        get().openErrOrder(formatOrderError(new Error('offline')));
        return;
      }

      if (active) {
        log('confirm_modal_open', 'Открытие модалки подтверждения заказа');
      } else {
        log('confirm_modal_close', 'Закрытие модалки подтверждения заказа');
      }

      set({
        modalConfirm: active,
        order_finish_id: order_finish_id ?? null,
        is_map: is_map ?? false,
        type_confirm: type_confirm ?? null,
        order_finish_is_delete: order_finish_is_delete ?? null,
      });
    },

    showModalTypeDop: (is_show) => {
      log(
        is_show ? 'orders_type_dop_modal_open' : 'orders_type_dop_modal_close',
        is_show ? 'Открытие модалки доп. типов заказов' : 'Закрытие модалки доп. типов заказов'
      );
      set({ is_showModalTypeDop: is_show });
    },

    setTypeDop: (type) => {
      const newType = type.length === 0 ? get().types_dop.map((status) => String(status.id)) : type;
      const { sourceOrders, type: currentType, types_dop, typeToStatus } = get();
      const orders =
        currentType.id === 1 && newType.length !== types_dop.length
          ? filterOrdersByTypes(sourceOrders, newType, typeToStatus)
          : sourceOrders;

      set({ type_dop: newType, orders });
      persistOrdersSnapshot({ ...get(), orders, type_dop: newType });
    },

    setUpdateInterval: (interval) => {
      set({ update_interval: interval });
      persistOrdersSnapshot(get());
    },

    hideDelOrders: async () => {
      if (!isAppOnline()) {
        get().openErrOrder(formatOrderError(new Error('offline')));
        return;
      }

      const idList = get().del_orders.map((item) => item.id);
      await apiHideDelOrders(get().token, idList, getSelectedPointId());
      set({ del_orders: [] });
    },

    setToken: (token) => {
      set({ token: `${token ?? ''}` });
    },

    setNotifToken: (token) => {
      set({ notifToken: token });
    },

    closeErrOrder: () => {
      set({ showErrOrder: false, textErrOrder: '' });
    },

    openErrOrder: (text) => {
      set({ showErrOrder: true, textErrOrder: text });
    },

    getOrders: async (is_reload = false) => {
      const { type, is_check } = get();
      const pointId = getSelectedPointId();
      const contextKey = getOrdersContextKey(type.id, pointId);
      const requestToken = getAuthToken();
      const requestOwner = finishOwner();

      if (
        is_check &&
        activeOrdersRequestContextKey === contextKey &&
        activeOrdersRequestToken === requestToken
      ) {
        set({ ordersRefreshPending: true });
        return;
      }

      if (!isAppOnline()) {
        void useConnectivityStore.getState().probeConnectivity();
        return;
      }

      const requestId = ++ordersRequestSequence;
      latestOrdersRequestByContext.set(contextKey, requestId);
      latestOrdersRequestId = requestId;
      activeOrdersRequestContextKey = contextKey;
      activeOrdersRequestToken = requestToken;
      const isCurrentResponse = () =>
        latestOrdersRequestByContext.get(contextKey) === requestId &&
        getAuthToken() === requestToken;
      set({ is_check: true, ordersRefreshPending: false });

      if (is_reload) {
        set({ is_load: true });
      }

      const cacheBeforeRequest = get().ordersByContext;
      try {
        const response = await fetchOrders({
          point_id: pointId ?? undefined,
          type_orders: type.id,
        });
        if (!isCurrentResponse()) return;

        const normalized = normalizeOrdersResponse(response);
        normalized.orders = preserveNewlyCompletedOrders(
          normalized.orders,
          cacheBeforeRequest,
          get().ordersByContext,
          `${pointId ?? 'all'}:`
        );
        let orders = normalized.orders;
        const completed = new Map(
          normalized.orders
            .filter(
              (order) =>
                Number(order.status_order) === 6 &&
                pendingFinishes.find(requestOwner, pointId, order.id)?.acknowledged
            )
            .map((order) => [order.id, order])
        );
        const prefix = `${pointId ?? 'all'}:`;
        const reconciledCache = Object.fromEntries(
          Object.entries(get().ordersByContext).map(([key, cached]) => [
            key,
            key.startsWith(prefix)
              ? cached.map((order) => completed.get(order.id) ?? order)
              : cached,
          ])
        );
        const ordersByContext = {
          ...reconciledCache,
          [contextKey]: normalized.orders,
        };
        const isCurrentContext = getOrdersContextKey(get().type.id) === contextKey;
        const { type_dop, types_dop, typeToStatus } = get();

        if (type.id === 1 && type_dop.length !== types_dop.length) {
          orders = filterOrdersByTypes(orders, type_dop, typeToStatus);
        }

        const nextHome = hasHomeMoved(get().home, normalized.home) ? normalized.home : get().home;

        set({
          ordersByContext,
          ...(isCurrentContext
            ? {
                orders,
                sourceOrders: normalized.orders,
                showOrders: get().showOrders.map((order) => completed.get(order.id) ?? order),
                update_interval: normalized.update_interval,
                limit: normalized.limit,
                limit_count: normalized.limit_count,
                del_orders: normalized.del_orders,
                driver_pay: normalized.driver_pay,
                driver_need_gps: normalized.driver_need_gps,
                ...(hasHomeMoved(get().home, normalized.home) ? { home: normalized.home } : {}),
              }
            : {}),
        });

        const persisted = persistOrdersSnapshot({
          ...get(),
          ordersByContext,
          ...(isCurrentContext
            ? {
                orders,
                sourceOrders: normalized.orders,
                update_interval: normalized.update_interval,
                limit: normalized.limit,
                limit_count: normalized.limit_count,
                home: nextHome,
                driver_pay: normalized.driver_pay,
                driver_need_gps: normalized.driver_need_gps,
              }
            : {}),
        });

        if (isCurrentContext) {
          await confirmFinishedOrders(normalized.orders, pointId, requestOwner, persisted);
        }

        log('orders_fetch_success', 'Получение списка заказов');
        warmOrdersCache(pointId, type.id);
      } catch (err) {
        if (
          !isCurrentResponse() ||
          requestId !== latestOrdersRequestId ||
          getOrdersContextKey(get().type.id) !== contextKey
        )
          return;
        devLog('orders_fetch_error', 'Orders fetch error', err);
        log('orders_fetch_fail', 'Ошибка при получении списка заказов');

        if (isConnectivityError(err)) {
          markAppOffline();

          if (getOrdersContextKey(get().type.id) === contextKey && get().orders.length === 0) {
            get().openErrOrder(formatOrderError(err));
          }
        } else {
          get().openErrOrder(formatOrderError(err));
        }
      } finally {
        setTimeout(() => {
          if (requestId !== latestOrdersRequestId) {
            return;
          }

          const shouldRefreshCurrent =
            get().ordersRefreshPending && getAuthToken() === requestToken;
          activeOrdersRequestContextKey = '';
          activeOrdersRequestToken = null;
          set({
            is_check: false,
            ordersRefreshPending: false,
            ...(get().isClick ? {} : { is_load: false }),
          });

          if (shouldRefreshCurrent) {
            void get().getOrders(false);
          }
        }, 300);
      }
    },

    set_type_location: () => {
      const { type_location, id_watch } = get();

      if (type_location === 'none') {
        get().showLocationDriver();
        set({ type_location: 'location' });
      } else if (type_location === 'location') {
        get().MyCurrentLocation();
        set({ type_location: 'watch' });
      } else if (type_location === 'watch' && id_watch) {
        set({ type_location: 'none', location_driver: null, location_driver_time_text: '' });
        navigator.geolocation.clearWatch(id_watch);
        setTimeout(() => set({ id_watch: null }), 300);
      }
    },

    showLocationDriver: async () => {
      try {
        set({ is_load: true });
        log('driver_location', 'Показать текущее местоположение водителя на карте');

        const result = await readDriverPosition({ showWait: true });

        if (result.blocked) {
          get().openErrOrder(result.message || 'Не удалось определить местоположение.');
          setTimeout(() => set({ is_load: false, type_location: 'none' }), 300);
          return;
        }

        if (!result.latitude || !result.longitude) {
          setTimeout(() => set({ is_load: false, type_location: 'none' }), 300);
          return;
        }

        const now = new Date();
        const min = now.getMinutes() < 10 ? `0${now.getMinutes()}` : `${now.getMinutes()}`;

        set({
          location_driver: [Number(result.latitude), Number(result.longitude)],
          location_driver_time_text: `${now.getHours()}:${min}`,
        });

        setTimeout(() => set({ is_load: false }), 300);

        setTimeout(() => {
          if (get().type_location === 'location') {
            set({ type_location: 'none', location_driver: null });
          }
        }, 30000);
      } catch (err) {
        const described = describeGeolocationError(err);
        get().openErrOrder(described.text);
        setTimeout(() => set({ is_load: false, type_location: 'none' }), 300);
      }
    },

    MyCurrentLocation: async (options = {}) => {
      if (!get().driver_need_gps) return;
      if (typeof navigator === 'undefined' || !('geolocation' in navigator)) return;
      if (get().id_watch !== null) return;

      try {
        let blockedNoticeShown = false;
        const id_watch = navigator.geolocation.watchPosition(
          ({ coords }) => {
            const { latitude, longitude } = coords;
            const now = new Date();
            const min = now.getMinutes() < 10 ? `0${now.getMinutes()}` : `${now.getMinutes()}`;

            set({
              location_driver: [latitude, longitude],
              location_driver_time_text: `${now.getHours()}:${min}`,
            });

            setTimeout(() => {
              if (get().type_location === 'none') {
                set({ type_location: 'watch' });
              }
            }, 100);
          },
          (error) => {
            const described = describeGeolocationError(error);
            devLog('orders_watch_position_error', 'Watch position error', error);

            if (!options.silent && !described.canContinue && !blockedNoticeShown) {
              blockedNoticeShown = true;
              get().openErrOrder(described.text);
            }
          },
          {
            maximumAge: 10000,
            timeout: 10000,
            enableHighAccuracy: true,
          }
        );

        set({ id_watch });
      } catch (err) {
        devLog('orders_current_location_error', 'Current location error', err);
      }
    },

    showOrdersMap: (selection) => {
      const { orders } = get();
      let showOrders: Order[];
      if (Array.isArray(selection)) {
        // Use the clicked marker's membership, even when other orders at the
        // same house are hidden by the route or belong to another entrance.
        const ids = new Set(selection);
        showOrders = orders.filter((item) => ids.has(item.id));
      } else {
        // The fallback list has no zoom and opens a whole house by its representative.
        const id = typeof selection === 'string' ? parseInt(selection, 10) : selection;
        const order = orders.find((item) => item.id === id);
        if (!order || id === -1) return;
        const locationKey = getOrderMapLocationKey(order);
        showOrders = locationKey
          ? orders.filter((item) => getOrderMapLocationKey(item) === locationKey)
          : [order];
      }

      if (!showOrders.length) return;
      log('order_map_open', 'Открытие заказа на карте');
      set({ showOrders, isOpenOrderMap: true });
    },

    setType: (type) => {
      const cached = get().ordersByContext[getOrdersContextKey(type.id)];
      const orders = cached
        ? type.id === 1 && get().type_dop.length !== get().types_dop.length
          ? filterOrdersByTypes(cached, get().type_dop, get().typeToStatus)
          : cached
        : [];

      set({
        type,
        orders,
        sourceOrders: cached ?? [],
        isOpenMenu: false,
      });
      persistOrdersSnapshot({ ...get(), type });

      if (!isAppOnline()) {
        return;
      }

      get().getOrders(false);
    },

    switchPoint: (pointId) => {
      const { type, types_dop, ordersByContext } = get();
      const type_dop = types_dop.map((status) => String(status.id));
      const cached = ordersByContext[getOrdersContextKey(type.id, pointId)];
      const sourceOrders = cached ?? [];
      const orders = sourceOrders;

      set({
        type_dop,
        is_showModalTypeDop: false,
        orders,
        sourceOrders,
        showOrders: [],
        isOpenOrderMap: false,
        ordersRefreshPending: false,
      });
      persistOrdersSnapshot({ ...get(), orders, sourceOrders });

      if (isAppOnline()) {
        void get().getOrders(true);
      }
    },

    setCloseMenu: () => set({ isOpenMenu: false }),
    setOpenMenu: () => set({ isOpenMenu: true }),

    checkPos: (callback: (coords: { latitude: string; longitude: string }) => void) => {
      void readDriverPosition().then((result) => {
        if (result.blocked) {
          devLog('orders_geolocation_error', 'Geolocation error', result.message);
          get().openErrOrder(result.message || 'Не удалось определить местоположение.');
          set({ is_load: false });
          return;
        }

        callback({
          latitude: result.latitude,
          longitude: result.longitude,
        });
      });
    },

    actionOrder: async ({ data, latitude, longitude }) => {
      const { order_id, type, is_map, point_id } = data;
      if (
        pendingFinishes.find(finishOwner(), point_id ?? getSelectedPointId(), order_id)
          ?.acknowledged
      )
        return;
      if (
        type !== 3 &&
        pendingFinishes.find(finishOwner(), point_id ?? getSelectedPointId(), order_id)
      ) {
        get().openErrOrder('Завершение сохранено. Ожидает отправки.');
        return;
      }

      if (type === 3) {
        const owner = finishOwner();
        const pointId = point_id ?? getSelectedPointId();
        if (!owner || !pointId) throw new Error('Не удалось определить курьера и кафе.');
        await pendingFinishes.put({
          owner,
          pointId,
          orderId: order_id,
          completedAt: new Date().toISOString(),
          latitude,
          longitude,
        });
        get().setShowPay(false);
        await pendingFinishes.flush().catch(() => undefined);
        const pending = pendingFinishes.find(owner, pointId, order_id);
        if (pending && !pending.acknowledged)
          get().openErrOrder(pending.error || 'Завершение сохранено. Ожидает отправки.');
        if (!pending) get().closeOrderMap();
        return;
      }

      const resolvedPointId = point_id ?? getSelectedPointId() ?? null;
      const res = await apiActionOrder({
        type: 'actionOrder',
        id: order_id,
        point_id: resolvedPointId ?? undefined,
        type_action: type,
        latitude,
        longitude,
      });

      if (!isApiOk(res?.st)) {
        get().openErrOrder(res?.text || 'Ошибка');
        return;
      }

      invalidateInFlightPointRequests(resolvedPointId);
      applyConfirmedOrderMutation(order_id, type, resolvedPointId);
      get().closeOrderMap();
      get().setShowPay(false);
      emitSuccessfulOrderAction({
        orderId: order_id,
        type: type === 1 ? 'take' : type === 2 ? 'cancel' : 'finish',
      });
      void get().getOrders(false);
    },

    actionOrderFake: async ({ data, latitude, longitude }) => {
      const { order_id, is_map } = data;

      const res = await apiCheckFakeOrder({
        type: 'checkFakeOrder',
        token: get().token,
        order_id,
        point_id: getSelectedPointId() ?? undefined,
        latitude,
        longitude,
      });
      const dataRes = nestedApiStatus(res);

      if (!isApiOk(dataRes?.st ?? res?.st)) {
        get().openErrOrder(dataRes?.text || res?.text || 'Ошибка');
        return;
      }

      const now = new Date();
      const min = now.getMinutes() < 10 ? `0${now.getMinutes()}` : `${now.getMinutes()}`;

      set({
        location_driver: [parseFloat(latitude), parseFloat(longitude)],
        location_driver_time_text: `${now.getHours()}:${min}`,
      });

      get().closeOrderMap();
      void get().getOrders(false);
      setTimeout(() => set({ location_driver: null }), 300000);
    },

    actionPay: async ({ data, latitude, longitude }) => {
      const { order_id, is_map } = data;

      const res = await apiGetPayQr({
        type: 'get_pay_qr',
        token: get().token,
        order_id,
        point_id: getSelectedPointId() ?? undefined,
      });

      if (!isApiOk(res?.st)) {
        get().openErrOrder(res?.text || 'Ошибка');
        return;
      }

      if (res.pay) {
        res.pay.check_data = { data: { order_id, is_map }, latitude, longitude };
      }

      get().openErrOrder('Заказ оплачен');
      set({ showPay: true, payData: res.pay });
    },

    actionFinishOrder: (order_id, is_map = false) => {
      return runLockedOrderAction(async () => {
        if (pendingFinishes.find(finishOwner(), getSelectedPointId(), order_id)?.acknowledged)
          return;
        log('confirm_finish', 'Заказ завершен');
        startOrderAction();

        const completedAt = new Date().toISOString();
        const owner = finishOwner();
        const pointId = getSelectedPointId();
        if (!owner || !pointId) throw new Error('Не удалось определить курьера и кафе.');
        const coords = await resolveDriverCoords();
        if (!coords) return;
        if (finishOwner() !== owner || getSelectedPointId() !== pointId) return;
        await pendingFinishes.put({
          owner,
          pointId,
          orderId: order_id,
          completedAt,
          latitude: coords.latitude,
          longitude: coords.longitude,
        });
        if (finishOwner() !== owner || getSelectedPointId() !== pointId) return;
        get().closeOrderMap();
        await pendingFinishes.flush().catch(() => undefined);
        const pending = pendingFinishes.find(owner, pointId, order_id);
        if (pending && !pending.acknowledged)
          get().openErrOrder(pending.error || 'Завершение сохранено. Ожидает отправки.');
        if (!pending && isAppOnline()) void get().getOrders(false);
      }, true);
    },

    actionCencelOrder: (order_id, is_map = false) => {
      return runLockedOrderAction(async () => {
        log('confirm_cancel', 'Заказ отменен');
        startOrderAction();

        const coords = await resolveDriverCoords();
        if (!coords) return;

        await get().actionOrder({
          latitude: coords.latitude,
          longitude: coords.longitude,
          data: { order_id, type: 2, is_map },
        });
      });
    },

    actionGetOrder: (order_id, is_map = false) => {
      return runLockedOrderAction(async () => {
        log('confirm_approve', 'Взятие заказа');
        emitOrderTakeStarted(order_id);
        startOrderAction();

        await get().actionOrder({
          latitude: '',
          longitude: '',
          data: { order_id, type: 1, is_map },
        });
      });
    },

    actionFakeOrder: (order_id, is_map = false) => {
      return runLockedOrderAction(async () => {
        log('confirm_fake', 'Клиент не вышел на связь');
        startOrderAction();

        const coords = await resolveDriverCoords();
        if (!coords) return;

        await get().actionOrderFake({
          latitude: coords.latitude,
          longitude: coords.longitude,
          data: { order_id, type: 1, is_map },
        });
      });
    },

    actionPayOrder: (order_id, is_map = false) => {
      return runLockedOrderAction(async () => {
        get().setActiveConfirm(false);

        const coords = await resolveDriverCoords();
        if (!coords) return;

        await get().actionPay({
          latitude: coords.latitude,
          longitude: coords.longitude,
          data: { order_id, is_map },
        });
      });
    },

    clearMap: () => set({ map: null }),

    renderMap: (home, orders) => {
      // Yandex maps implementation - simplified for now
      devLog('orders_render_map', 'Render map called', { home, orders });
    },

    closeOrderMap: () => {
      log('order_map_close', 'Закрытие заказа на карте');
      set({ showOrders: [], isOpenOrderMap: false });
    },

    getCheckStatusPay: async ({ data, latitude = '', longitude = '' }) => {
      const { order_id, is_map } = data;

      // PayModel polls every 5 seconds; a slow check must not start a second finish.
      if (payStatusCheckInFlight || get().isClick) {
        return;
      }

      payStatusCheckInFlight = true;

      try {
        const res = await apiCheckPayOrder(get().token, order_id, getSelectedPointId());

        if (isApiOk(res?.st)) {
          await runLockedOrderAction(() =>
            get().actionOrder({ latitude, longitude, data: { order_id, type: 3, is_map } })
          );
        }
      } finally {
        payStatusCheckInFlight = false;
      }
    },
  };
}, shallow);
