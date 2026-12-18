import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  resetHeaderPositionSyncThrottleForTests,
  resolvePageTitle,
  useAppHeader,
} from './useAppHeader';

const mocks = vi.hoisted(() => ({
  session: { isAuth: true as boolean | 'load', token: 'token-1' },
  pointId: null as number | null,
  settingsSynced: false,
  getMySetting: vi.fn(),
  getStat: vi.fn(),
  getMyAvgTime: vi.fn(),
  checkMyPos: vi.fn(),
  applySettings: vi.fn(),
  myCurrentLocation: vi.fn(),
  isOnline: true,
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/map_orders',
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('@/components/analytics', () => ({ log: vi.fn() }));
vi.mock('@/shared/lib/devLog', () => ({ devLog: vi.fn() }));
vi.mock('@/features/auth/model/logoutSession', () => ({ logoutAndClearSession: vi.fn() }));
vi.mock('@/features/auth/model/auth.store', () => ({
  useSession: () => mocks.session,
}));
vi.mock('@/entities/settings', () => ({
  useSettingsStore: (selector: (state: any) => any) =>
    selector({
      getMySetting: mocks.getMySetting,
      pointId: mocks.pointId,
      settingsSynced: mocks.settingsSynced,
    }),
}));
vi.mock('@/features/header/model/header.store', () => ({
  useHeaderStore: (selector: (state: any) => any) =>
    selector({
      activePageRU: 'Карта заказов',
      setOpenMenu: vi.fn(),
      getStat: mocks.getStat,
      checkMyPos: mocks.checkMyPos,
      globalFontSize: 16,
      applySettings: mocks.applySettings,
      getMyAvgTime: mocks.getMyAvgTime,
    }),
}));
vi.mock('@/entities/order/model/order.store', () => ({
  useOrdersStore: (selector: (state: any) => any) =>
    selector({
      MyCurrentLocation: mocks.myCurrentLocation,
      showModalTypeDop: vi.fn(),
      getOrders: vi.fn(),
      type: { id: 1, text: 'Активные' },
      type_dop: ['1', '2', '4', '3'],
      types_dop: [
        { id: 1, text: 'В очереди' },
        { id: 2, text: 'Готовится' },
        { id: 4, text: 'На сборке' },
        { id: 3, text: 'Собран' },
      ],
    }),
}));
vi.mock('@/features/offline/model/connectivity.store', () => ({
  useConnectivityStore: Object.assign(
    (selector: (state: any) => any) => selector({ isOnline: mocks.isOnline }),
    { getState: () => ({ isOnline: mocks.isOnline }) }
  ),
}));
vi.mock('@/features/order-recommendation/model/orderRecommendation.store', () => ({
  useOrderRecommendationStore: (selector: (state: any) => any) =>
    selector({ isLoading: false, result: null }),
}));

describe('resolvePageTitle', () => {
  it('uses the current URL title instead of a stale title left by the previous page', () => {
    expect(
      resolvePageTitle(
        '/settings',
        { '/settings': 'Настройки', '/feedback': 'Предложения' },
        'Предложения'
      )
    ).toBe('Настройки');
  });

  it('uses the store title only for an unknown route', () => {
    expect(resolvePageTitle('/unknown', {}, 'Текущий экран')).toBe('Текущий экран');
  });
});

describe('useAppHeader startup deduplication', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetHeaderPositionSyncThrottleForTests();
    mocks.session = { isAuth: true, token: 'token-1' };
    mocks.pointId = null;
    mocks.settingsSynced = false;
    mocks.isOnline = true;
    mocks.getStat.mockResolvedValue(undefined);
    mocks.getMyAvgTime.mockResolvedValue(undefined);
    mocks.myCurrentLocation.mockResolvedValue(undefined);
  });

  it('waits for point resolution on cold start and fetches phones and avg-time once', async () => {
    let resolveSettings!: (value: any) => void;
    mocks.getMySetting.mockReturnValue(
      new Promise((resolve) => {
        resolveSettings = resolve;
      })
    );

    const { rerender, unmount } = renderHook(() =>
      useAppHeader({ '/map_orders': 'Карта заказов' })
    );

    // Before settings resolve pointId, avg-time and phones are NOT fired prematurely with null.
    expect(mocks.getMySetting).toHaveBeenCalledTimes(1);
    expect(mocks.getMySetting).toHaveBeenCalledWith('token-1');
    expect(mocks.getStat).not.toHaveBeenCalled();
    expect(mocks.getMyAvgTime).not.toHaveBeenCalled();
    expect(mocks.checkMyPos).toHaveBeenCalledTimes(1);

    mocks.pointId = 1;
    mocks.settingsSynced = true;
    await act(async () => {
      resolveSettings({ point_id: 1 });
    });
    rerender();

    await waitFor(() => {
      expect(mocks.getStat).toHaveBeenCalledTimes(1);
      expect(mocks.getMyAvgTime).toHaveBeenCalledTimes(1);
    });
    expect(mocks.getStat).toHaveBeenCalledWith('token-1', 1);
    expect(mocks.getMyAvgTime).toHaveBeenCalledWith('token-1', 1);

    // Remounting on SPA route transition reuses synced settings and throttles position report.
    unmount();
    renderHook(() => useAppHeader({ '/list_orders': 'Список заказов' }));
    expect(mocks.checkMyPos).toHaveBeenCalledTimes(1);
  });
});
