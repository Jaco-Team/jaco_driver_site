import { useEffect, useState } from 'react';

import { usePathname, useRouter } from 'next/navigation';

import { log } from '@/components/analytics';
import { useSession } from '@/features/auth/model/auth.store';
import { logoutAndClearSession } from '@/features/auth/model/logoutSession';
import { useSettingsStore } from '@/entities/settings';
import { useOrdersStore } from '@/entities/order/model/order.store';
import { useHeaderStore } from '@/features/header/model/header.store';
import { useConnectivityStore } from '@/features/offline/model/connectivity.store';
import { useOrderRecommendationStore } from '@/features/order-recommendation/model/orderRecommendation.store';
import { devLog } from '@/shared/lib/devLog';
import type { UseAppHeaderResult } from './useAppHeader.type';

type RouteTitles = Record<string, string>;

const POSITION_SYNC_INTERVAL_MS = 120 * 1000;
let lastHeaderPosSyncAt = 0;
let lastHeaderPosSyncToken = '';

export function resetHeaderPositionSyncThrottleForTests(): void {
  lastHeaderPosSyncAt = 0;
  lastHeaderPosSyncToken = '';
}

export function resolvePageTitle(
  pathname: string,
  routeTitles: RouteTitles,
  activePageTitle: string
): string {
  return routeTitles[pathname] || activePageTitle || '';
}

export function useAppHeader(routeTitles: RouteTitles): UseAppHeaderResult {
  const router = useRouter();
  const pathname = usePathname();
  const session = useSession();
  const sessionToken = `${session?.token ?? ''}`.trim();

  const getMySetting = useSettingsStore((state) => state.getMySetting);
  const selectedPointId = useSettingsStore((state) => state.pointId);
  const settingsSynced = useSettingsStore((state) => state.settingsSynced);
  const [attemptedSettingsToken, setAttemptedSettingsToken] = useState<string | null>(null);

  const [
    activePageRU,
    setOpenMenu,
    getStat,
    checkMyPos,
    globalFontSize,
    applySettings,
    getMyAvgTime,
  ] = useHeaderStore((state) => [
    state.activePageRU,
    state.setOpenMenu,
    state.getStat,
    state.checkMyPos,
    state.globalFontSize,
    state.applySettings,
    state.getMyAvgTime,
  ]);

  const [myCurrentLocation, showModalTypeDop, getOrders, orderType, selectedStatuses, statusTypes] =
    useOrdersStore((state) => [
      state.MyCurrentLocation,
      state.showModalTypeDop,
      state.getOrders,
      state.type,
      state.type_dop,
      state.types_dop,
    ]);
  const isOnline = useConnectivityStore((state) => state.isOnline);
  const isRecommendationActive = useOrderRecommendationStore(
    (state) => state.isLoading || state.result !== null
  );

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    if (window.location.protocol !== 'https:' && window.location.hostname !== 'localhost') {
      window.location.replace(
        `https:${window.location.href.substring(window.location.protocol.length)}`
      );
    }
  }, []);

  useEffect(() => {
    if (session?.isAuth !== true) {
      return;
    }

    let cancelled = false;

    void (async () => {
      try {
        const settings = await getMySetting(sessionToken);
        if (!cancelled) {
          applySettings(settings);
        }
      } catch (error) {
        devLog('header_settings_load_failed', 'Header settings load failed', error);
      } finally {
        if (!cancelled) {
          setAttemptedSettingsToken(sessionToken);
        }
      }

      if (!cancelled) {
        await Promise.resolve(myCurrentLocation({ silent: true }));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [applySettings, getMySetting, myCurrentLocation, session?.isAuth, sessionToken, isOnline]);

  useEffect(() => {
    if (session?.isAuth !== true) return;

    const refreshTheme = () => {
      if (!useConnectivityStore.getState().isOnline) return;
      void getMySetting(sessionToken, true)
        .then(applySettings)
        .catch((error) => devLog('header_theme_refresh_failed', 'Theme refresh failed', error));
    };

    window.addEventListener('focus', refreshTheme);
    return () => window.removeEventListener('focus', refreshTheme);
  }, [applySettings, getMySetting, session?.isAuth, sessionToken]);

  const settingsAttempted = session?.isAuth === true && attemptedSettingsToken === sessionToken;
  const isPointResolved = selectedPointId !== null || settingsSynced || settingsAttempted;

  useEffect(() => {
    if (session?.isAuth !== true || !isPointResolved) {
      return;
    }

    void getStat(sessionToken, selectedPointId).catch((error) => {
      devLog('header_point_phones_load_failed', 'Header point phones load failed', error);
    });

    void getMyAvgTime(sessionToken, selectedPointId).catch((error) => {
      devLog('header_avg_time_load_failed', 'Header average time load failed', error);
    });
  }, [
    getMyAvgTime,
    getStat,
    isOnline,
    isPointResolved,
    selectedPointId,
    session?.isAuth,
    sessionToken,
  ]);

  useEffect(() => {
    if (session?.isAuth !== true) {
      return;
    }

    const now = Date.now();
    if (
      lastHeaderPosSyncToken !== sessionToken ||
      now - lastHeaderPosSyncAt >= POSITION_SYNC_INTERVAL_MS
    ) {
      lastHeaderPosSyncToken = sessionToken;
      lastHeaderPosSyncAt = now;
      checkMyPos();
    }

    const intervalId = window.setInterval(() => {
      lastHeaderPosSyncToken = sessionToken;
      lastHeaderPosSyncAt = Date.now();
      checkMyPos();
      void getMyAvgTime(sessionToken);
    }, POSITION_SYNC_INTERVAL_MS);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [checkMyPos, getMyAvgTime, session?.isAuth, sessionToken]);

  const handleLogout = () => {
    if (!isOnline) {
      return;
    }

    void logoutAndClearSession().finally(() => {
      let pushed = false;
      const go = () => {
        if (pushed) {
          return;
        }

        pushed = true;
        router.push('/auth', { scroll: false });
      };

      log('logout', 'Выход из аккаунта', undefined, { callback: go });
      setTimeout(go, 200);
    });
  };

  const pageTitle = resolvePageTitle(pathname, routeTitles, activePageRU);
  const isOrdersActionsVisible = pathname === '/list_orders' || pathname === '/map_orders';
  const isStatusFilterVisible =
    isOrdersActionsVisible && orderType.id === 1 && !isRecommendationActive;
  const isStatusFilterActive =
    isStatusFilterVisible && selectedStatuses.length < statusTypes.length;

  return {
    pathname,
    pageTitle,
    globalFontSize,
    setOpenMenu,
    showModalTypeDop,
    getOrders,
    isOrdersActionsVisible,
    isStatusFilterVisible,
    isStatusFilterActive,
    isOnline,
    handleLogout,
  };
}
