import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type React from 'react';

import { OrdersMapScreen } from './OrdersMapScreen';

const mocks = vi.hoisted(() => {
  const setCenter = vi.fn();
  const getBounds = vi.fn(() => [
    [55.6, 37.5],
    [55.8, 37.7],
  ]);
  const getCenter = vi.fn(() => [55.7, 37.6]);
  const eventsAdd = vi.fn();
  const eventsRemove = vi.fn();
  const getZoom = vi.fn(() => 12);
  const setZoom = vi.fn();
  const trafficSetMap = vi.fn();
  const placemarkMount = vi.fn();
  const placemarkUnmount = vi.fn();

  return {
    headerState: {
      isOpenMenu: false,
      globalFontSize: 16,
      theme: 'white',
      mapScale: '1',
      night_map: false,
      darkTheme: false,
      is_scaleMap: true,
    },
    settingsState: {
      pointId: 12,
      settings: {
        map_hints: 1,
        ai_recommend: 0,
      },
    },
    orderState: {
      orders: [],
      sourceOrders: [],
      update_interval: 30,
      type: { id: 1, text: 'Активные' },
      limit: '1/5',
      limit_count: '2',
      home: { center: [55.7, 37.6], zoom: 12, controls: [] },
      location_driver: null,
      type_location: 'none',
      location_driver_time_text: '',
      modalConfirm: false,
      order_finish_id: null,
      type_confirm: null,
      showErrOrder: false,
      textErrOrder: '',
      types_dop: [
        { id: 1, text: 'В очереди' },
        { id: 2, text: 'Готовится' },
      ],
      type_dop: ['1', '2'],
      typeToStatus: { 1: 'В очереди', 2: 'Готовится' },
      is_showModalTypeDop: false,
      isClick: false,
      is_load: false,
      is_check: false,
      getOrders: vi.fn(),
      showOrdersMap: vi.fn(),
      setType: vi.fn(),
      set_type_location: vi.fn(),
      closeErrOrder: vi.fn(),
      setActiveConfirm: vi.fn(),
      actionFinishOrder: vi.fn(),
      actionCencelOrder: vi.fn(),
      actionGetOrder: vi.fn(),
      actionFakeOrder: vi.fn(),
      showModalTypeDop: vi.fn(),
      setTypeDop: vi.fn(),
    } as any,
    setCenter,
    getBounds,
    getCenter,
    eventsAdd,
    eventsRemove,
    getZoom,
    setZoom,
    trafficSetMap,
    placemarkMount,
    placemarkUnmount,
    createClass: vi.fn((template: string) => template),
    loadOfflineMapRuntime: vi.fn().mockResolvedValue(undefined),
    isOnline: true,
    mapInstance: {
      container: { fitToViewport: vi.fn() },
      setCenter,
      getBounds,
      getCenter,
      getZoom,
      setZoom,
      events: { add: eventsAdd, remove: eventsRemove },
    },
  };
});

vi.mock('@pbe/react-yandex-maps', async () => {
  const { useEffect } = await vi.importActual<typeof import('react')>('react');

  return {
    YMaps: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    Map: ({
      children,
      className,
      style,
      instanceRef,
      options,
    }: {
      children: React.ReactNode;
      className?: string;
      style?: React.CSSProperties;
      instanceRef?: (ref: any) => void;
      options?: { suppressMapOpenBlock?: boolean; autoFitToViewport?: string };
    }) => {
      useEffect(() => {
        instanceRef?.(mocks.mapInstance);

        return () => instanceRef?.(null);
      }, [instanceRef]);

      return (
        <div
          data-testid="map"
          className={className}
          style={style}
          data-suppress-map-open-block={options?.suppressMapOpenBlock}
          data-auto-fit-to-viewport={options?.autoFitToViewport}
        >
          {children}
        </div>
      );
    },
    Placemark: ({
      onClick,
      options,
      geometry,
    }: {
      onClick?: () => void;
      geometry?: number[];
      options?: {
        zIndex?: number;
        zIndexHover?: number;
        zIndexActive?: number;
        iconOffset?: number[];
      };
    }) => {
      useEffect(() => {
        mocks.placemarkMount();

        return () => mocks.placemarkUnmount();
      }, []);

      return (
        <button
          type="button"
          data-testid="placemark"
          data-coordinate={geometry?.join(',')}
          data-offset-y={options?.iconOffset?.[1]}
          data-z-index={options?.zIndex}
          data-z-index-hover={options?.zIndexHover}
          data-z-index-active={options?.zIndexActive}
          onClick={onClick}
        />
      );
    },
    TrafficControl: () => <div data-testid="traffic-control" />,
    ZoomControl: () => <div data-testid="zoom-control" />,
    useYMaps: () => ({
      templateLayoutFactory: {
        createClass: mocks.createClass,
      },
      traffic: {
        provider: {
          Actual: class {
            setMap = mocks.trafficSetMap;
          },
        },
      },
    }),
  };
});

vi.mock('@/features/header/model/header.store', () => ({
  useHeaderStore: (selector: (state: typeof mocks.headerState) => any) =>
    selector(mocks.headerState),
}));

vi.mock('@/entities/order/model/order.store', () => ({
  useOrdersStore: (selector: (state: typeof mocks.orderState) => any) => selector(mocks.orderState),
}));

vi.mock('@/shared/api/client', () => ({
  log: vi.fn(),
}));

vi.mock('@/shared/ui/Font', () => ({
  roboto: { variable: 'roboto-variable' },
}));

vi.mock('@/shared/config/fonts', () => ({
  roboto: { variable: 'roboto-variable' },
}));

vi.mock('@/features/offline/model/connectivity.store', () => ({
  isAppOnline: () => mocks.isOnline,
  markAppOffline: vi.fn(),
  useConnectivityStore: (selector: (state: { isOnline: boolean }) => any) =>
    selector({ isOnline: mocks.isOnline }),
}));

vi.mock('@/entities/settings', () => ({
  normalizeBooleanSetting: (value: unknown) => Number(value) === 1 || value === true,
  useSettingsStore: (selector: (state: typeof mocks.settingsState) => any) =>
    selector(mocks.settingsState),
}));

vi.mock('@/features/order-recommendation/ui/OrderRecommendationControl', () => ({
  OrderRecommendationControl: () => <div data-testid="order-recommendation-control" />,
}));

vi.mock('@/features/order-recommendation/ui/ActiveOrderRecommendationMapLayer', () => ({
  ActiveOrderRecommendationMapLayer: () => <div data-testid="order-recommendation-map-layer" />,
}));

vi.mock('@/shared/lib/offline/offlineMapAssets', () => ({
  ensureOfflineMapAssets: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/shared/lib/offline/offlineMapRuntime', () => ({
  loadOfflineMapRuntime: mocks.loadOfflineMapRuntime,
}));

vi.mock('./OrdersOfflineMap', () => ({
  OrdersOfflineMap: ({
    onOpenOrders,
    children,
  }: {
    onOpenOrders: (id: number) => void;
    children?: React.ReactNode;
  }) => (
    <div data-testid="offline-map">
      <button type="button" onClick={() => onOpenOrders(7)}>
        Открыть сохранённый заказ
      </button>
      {children}
    </div>
  ),
}));

vi.mock('@/widgets/order/ui/components/OrderConfirmModal', () => ({
  OrderConfirmModal: () => <div data-testid="confirm-modal" />,
}));

describe('OrdersMapScreen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getZoom.mockReturnValue(12);
    mocks.orderState.type = { id: 1, text: 'Активные' };
    mocks.orderState.orders = [];
    mocks.orderState.update_interval = 30;
    mocks.orderState.isClick = false;
    mocks.orderState.is_load = false;
    mocks.orderState.is_check = false;
    mocks.headerState.is_scaleMap = true;
    mocks.isOnline = true;
    mocks.headerState.night_map = false;
    mocks.headerState.darkTheme = false;
    mocks.headerState.theme = 'white';
    mocks.settingsState.settings.map_hints = 1;
    mocks.settingsState.settings.ai_recommend = 0;
    delete (window as { ymaps?: unknown }).ymaps;
  });

  it('renders map controls and current limits', () => {
    render(<OrdersMapScreen />);

    expect(screen.getByTestId('map')).toBeInTheDocument();
    expect(screen.getByTestId('map')).toHaveAttribute('data-suppress-map-open-block', 'true');
    expect(screen.getByRole('button', { name: 'Показать пробки на карте' })).toBeInTheDocument();
    expect(screen.getByRole('slider', { name: 'Масштаб карты' })).toBeInTheDocument();
    expect(screen.getByText('1/5')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(mocks.loadOfflineMapRuntime).toHaveBeenCalledTimes(1);
  });

  it('switches API 2.1 traffic without changing the map controls', () => {
    render(<OrdersMapScreen />);

    fireEvent.click(screen.getByRole('button', { name: 'Показать пробки на карте' }));
    expect(mocks.trafficSetMap).toHaveBeenCalledWith(mocks.mapInstance);

    fireEvent.click(screen.getByRole('button', { name: 'Скрыть пробки на карте' }));
    expect(mocks.trafficSetMap).toHaveBeenLastCalledWith(null);
  });

  it('refreshes orders using the same action as the header', () => {
    render(<OrdersMapScreen />);

    fireEvent.click(screen.getByRole('button', { name: 'Обновить заказы' }));

    expect(mocks.orderState.getOrders).toHaveBeenCalledTimes(1);
    expect(mocks.orderState.getOrders).toHaveBeenCalledWith(true);
    expect(mocks.setZoom).not.toHaveBeenCalled();
  });

  it('keeps the refresh control when zoom is disabled and the theme is dark', () => {
    mocks.headerState.is_scaleMap = false;
    mocks.headerState.darkTheme = true;
    render(<OrdersMapScreen />);

    expect(screen.queryByRole('slider', { name: 'Масштаб карты' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Обновить заказы' })).toBeEnabled();
  });

  it.each(['is_check', 'is_load'])('accepts refresh while regular loading %s is active', (flag) => {
    mocks.orderState[flag] = true;
    render(<OrdersMapScreen />);

    const refresh = screen.getByRole('button', { name: 'Обновить заказы' });
    expect(refresh).toBeEnabled();
    fireEvent.click(refresh);
    expect(mocks.orderState.getOrders).toHaveBeenCalledWith(true);
  });

  it('blocks refresh only during an order action', () => {
    mocks.orderState.isClick = true;
    render(<OrdersMapScreen />);

    const refresh = screen.getByRole('button', { name: 'Обновить заказы' });
    expect(refresh).toBeDisabled();
    fireEvent.click(refresh);
    expect(mocks.orderState.getOrders).not.toHaveBeenCalled();
  });

  it('hides refresh offline and restores it when the connection returns', () => {
    mocks.isOnline = false;
    const { rerender } = render(<OrdersMapScreen />);
    expect(screen.queryByRole('button', { name: 'Обновить заказы' })).not.toBeInTheDocument();

    mocks.isOnline = true;
    rerender(<OrdersMapScreen />);
    expect(screen.getByRole('button', { name: 'Обновить заказы' })).toBeInTheDocument();
  });

  it('does not show the cached map before the online map is ready', () => {
    render(<OrdersMapScreen />);

    expect(screen.getByRole('progressbar', { name: 'Загрузка карты' })).toBeInTheDocument();
    expect(screen.queryByTestId('offline-map')).not.toBeInTheDocument();
  });

  it('switches map order type through footer controls', () => {
    render(<OrdersMapScreen />);

    fireEvent.click(screen.getByText('Мои'));

    expect(mocks.orderState.setType).toHaveBeenCalledWith({ id: 2, text: 'Мои отмеченные' }, -1);
  });

  it('uses the dark map style when the interface theme is dark', () => {
    mocks.headerState.darkTheme = true;

    const { container } = render(<OrdersMapScreen />);
    const mapStage = container.querySelector('.orders-map-stage__map');

    expect(mapStage).toHaveAttribute('data-map-theme', 'dark');
    expect(mapStage).toHaveStyle({ backgroundColor: '#2e3c4e' });
    expect(mapStage?.getAttribute('style')).not.toContain('filter:');
  });

  it('renders one counted marker for orders at the same location', () => {
    mocks.orderState.orders = [
      {
        id: 1,
        point_color: '#cc0033',
        point_text: 'Первый',
        xy: { latitude: 55.7, longitude: 37.6 },
      },
      {
        id: 2,
        point_color: '#42627d',
        point_text: 'Второй',
        xy: { latitude: 55.700004, longitude: 37.600004 },
      },
      {
        id: 3,
        point_color: '#cc0033',
        point_text: 'Третий',
        xy: { latitude: 55.75, longitude: 37.65 },
      },
    ];

    render(<OrdersMapScreen />);

    expect(screen.getAllByTestId('placemark')).toHaveLength(3);
    const home = screen
      .getAllByTestId('placemark')
      .find((marker) => marker.hasAttribute('data-z-index'));
    expect(home).toHaveAttribute('data-z-index', '1000');
    expect(home).toHaveAttribute('data-z-index-hover', '1000');
    expect(home).toHaveAttribute('data-z-index-active', '1000');
    expect(mocks.createClass).toHaveBeenCalledWith(
      expect.stringContaining('map-marker-cluster'),
      expect.any(Object)
    );
    const groupedTemplates = mocks.createClass.mock.calls
      .map(([template]) => String(template))
      .filter((template) => template.includes('map-marker-cluster'));
    expect(groupedTemplates).not.toHaveLength(0);
    for (const template of groupedTemplates) {
      expect(template).toContain('map-marker-times');
      expect(template).toContain('Первый');
      expect(template).toContain('Второй');
      expect(template).not.toContain('Третий');
    }
  });

  it('refreshes both time rows of a grouped classic marker even when only the later order changes', () => {
    mocks.headerState.theme = 'classic';
    const xy = { latitude: 55.7, longitude: 37.6 };
    const first = { id: 1, pd: '7', point_text: '20:12 (68 мин.)', to_time_sec: 4080, xy };
    const second = { id: 2, pd: '6', point_text: '20:18 (74 мин.)', to_time_sec: 4440, xy };
    mocks.orderState.orders = [second, first];
    const { rerender } = render(<OrdersMapScreen />);
    const initialMounts = mocks.placemarkMount.mock.calls.length;
    expect(mocks.createClass).toHaveBeenCalledWith(
      expect.stringMatching(/20:12 \(68 мин.\) · пд. 7.*20:18 \(74 мин.\) · пд. 6/),
      expect.any(Object)
    );
    mocks.createClass.mockClear();
    mocks.orderState.orders = [{ ...second, point_text: '73 мин. <img>' }, first];
    rerender(<OrdersMapScreen />);
    expect(mocks.placemarkMount).toHaveBeenCalledTimes(initialMounts + 1);
    expect(mocks.createClass).toHaveBeenCalledWith(
      expect.stringContaining('73 мин. &lt;img&gt;'),
      expect.any(Object)
    );
  });

  it('splits the house on zoom, follows order refreshes and opens only the visible marker', () => {
    mocks.headerState.is_scaleMap = false;
    const house = { house_group_key: 'house-1', addr: 'улица Мира, 89' };
    mocks.orderState.orders = [
      { ...house, id: 1, pd: '7', point_text: '20:12', xy: { latitude: 55.7, longitude: 37.6 } },
      { ...house, id: 2, pd: '6', xy: { latitude: 55.7, longitude: 37.601 } },
    ];
    const { rerender } = render(<OrdersMapScreen />);
    const markers = () =>
      screen.getAllByTestId('placemark').filter((marker) => !marker.hasAttribute('data-z-index'));
    const changeZoom = (zoom: number) => {
      mocks.getZoom.mockReturnValue(zoom);
      act(() => {
        for (const [event, listener] of mocks.eventsAdd.mock.calls) {
          if (event === 'boundschange') listener();
        }
      });
    };

    expect(markers()).toHaveLength(1);
    fireEvent.click(markers()[0]);
    expect(mocks.orderState.showOrdersMap).toHaveBeenLastCalledWith([1, 2]);
    changeZoom(18);
    expect(markers()).toHaveLength(2);
    expect(mocks.createClass).toHaveBeenCalledWith(
      expect.stringContaining('map-caption-left'),
      expect.any(Object)
    );
    expect(markers()[0]).toHaveAttribute('data-coordinate', '55.7,37.6');
    expect(markers()[1]).toHaveAttribute('data-coordinate', '55.7,37.601');
    fireEvent.click(markers()[1]);
    expect(mocks.orderState.showOrdersMap).toHaveBeenLastCalledWith([2]);

    mocks.orderState.orders = [
      ...mocks.orderState.orders,
      { ...mocks.orderState.orders[1], id: 3 },
    ];
    rerender(<OrdersMapScreen />);
    expect(markers()).toHaveLength(2);
    fireEvent.click(markers()[1]);
    expect(mocks.orderState.showOrdersMap).toHaveBeenLastCalledWith([2, 3]);
    changeZoom(17);
    expect(markers()).toHaveLength(1);
    fireEvent.click(markers()[0]);
    expect(mocks.orderState.showOrdersMap).toHaveBeenLastCalledWith([1, 2, 3]);
    expect(mocks.orderState.getOrders).not.toHaveBeenCalled();
    expect(mocks.setZoom).not.toHaveBeenCalled();
  });

  it('shows an edge hint when only one entrance is outside the visible area', () => {
    mocks.getZoom.mockReturnValue(18);
    mocks.orderState.orders = [
      { id: 1, house_group_key: 'h', pd: '7', xy: { latitude: 55.7, longitude: 37.6999 } },
      { id: 2, house_group_key: 'h', pd: '6', xy: { latitude: 55.7, longitude: 37.7001 } },
    ];
    render(<OrdersMapScreen />);
    fireEvent.click(screen.getByRole('button', { name: /Показать 1 заказ,/ }));
    expect(mocks.setCenter).toHaveBeenLastCalledWith([55.7, 37.7001]);
  });

  it('offsets coincident entrances at the initial close zoom', () => {
    mocks.getZoom.mockReturnValue(19);
    const xy = { latitude: 55.7, longitude: 37.6 };
    mocks.orderState.orders = [
      { id: 1, pd: '7', xy },
      { id: 2, pd: '6', xy },
    ];
    render(<OrdersMapScreen />);
    const pins = screen
      .getAllByTestId('placemark')
      .filter((pin) => pin.hasAttribute('data-offset-y'));
    expect(pins).toHaveLength(2);
    expect(pins[0].dataset.offsetY).not.toBe(pins[1].dataset.offsetY);
  });

  it('recreates an order placemark when its remaining-time label changes', () => {
    mocks.orderState.orders = [
      {
        id: 1,
        point_color: '#cc0033',
        point_text: '15:59 (64 мин.)',
        xy: { latitude: 55.7, longitude: 37.6 },
      },
    ];

    const { rerender } = render(<OrdersMapScreen />);
    const mountsBeforeRefresh = mocks.placemarkMount.mock.calls.length;
    const unmountsBeforeRefresh = mocks.placemarkUnmount.mock.calls.length;

    mocks.orderState.orders = [
      {
        ...mocks.orderState.orders[0],
        point_text: '15:59 (63 мин.)',
      },
    ];
    rerender(<OrdersMapScreen />);

    expect(mocks.placemarkMount).toHaveBeenCalledTimes(mountsBeforeRefresh + 1);
    expect(mocks.placemarkUnmount).toHaveBeenCalledTimes(unmountsBeforeRefresh + 1);
  });

  it('does not start order polling when automatic refresh is disabled', () => {
    mocks.orderState.update_interval = 0;
    const setIntervalSpy = vi.spyOn(window, 'setInterval');

    render(<OrdersMapScreen />);

    expect(setIntervalSpy.mock.calls.some(([, delay]) => delay === 0)).toBe(false);
    setIntervalSpy.mockRestore();
  });

  it('shows three order colors and the hidden-order count for a group of five', () => {
    mocks.orderState.orders = Array.from({ length: 5 }, (_, index) => ({
      id: index + 20,
      point_color: index < 2 ? '#cc0033' : `#42627${index}`,
      point_text: `Заказ ${index + 1}`,
      xy: { latitude: 55.7, longitude: 37.6 },
    }));

    render(<OrdersMapScreen />);

    const groupedTemplates = mocks.createClass.mock.calls
      .map(([template]) => String(template))
      .filter((template) => template.includes('map-marker-cluster'));
    expect(groupedTemplates).not.toHaveLength(0);
    expect(groupedTemplates.every((template) => template.includes('+2'))).toBe(true);
  });

  it('shows a grouped edge arrow and centers the map when it is tapped', () => {
    mocks.orderState.orders = [
      {
        id: 4,
        point_color: '#cc0033',
        point_text: 'За картой',
        xy: { latitude: 55.7, longitude: 38 },
      },
      {
        id: 5,
        point_color: '#42627d',
        point_text: 'Там же',
        xy: { latitude: 55.700004, longitude: 38.000004 },
      },
    ];

    render(<OrdersMapScreen />);

    fireEvent.click(screen.getByRole('button', { name: /Показать 2 заказа/ }));

    expect(mocks.setCenter).toHaveBeenCalledWith([55.7, 38]);
  });

  it('hides map edge hints when the courier disables them', () => {
    mocks.settingsState.settings.map_hints = 0;
    mocks.orderState.orders = [
      {
        id: 4,
        point_color: '#cc0033',
        point_text: 'За картой',
        xy: { latitude: 55.7, longitude: 38 },
      },
    ];

    render(<OrdersMapScreen />);

    expect(screen.queryByRole('button', { name: /Показать 1 заказ/ })).not.toBeInTheDocument();
  });

  it('shows AI recommendations only after the courier enables them', () => {
    const { rerender } = render(<OrdersMapScreen />);

    expect(screen.queryByTestId('order-recommendation-control')).not.toBeInTheDocument();

    mocks.settingsState.settings.ai_recommend = 1;
    rerender(<OrdersMapScreen />);

    expect(screen.getByTestId('order-recommendation-control')).toBeInTheDocument();
  });

  it('opens cached order cards from the saved offline map', () => {
    mocks.isOnline = false;
    mocks.orderState.orders = [
      {
        id: 7,
        addr: 'Ленина, 5',
        status: 'Собран',
        point_color: '#cc0033',
        xy: { latitude: 55.7, longitude: 37.6 },
      },
      {
        id: 8,
        addr: 'Ленина, 5',
        status: 'Готовится',
        point_color: '#42627d',
        xy: { latitude: 55.700004, longitude: 37.600004 },
      },
    ];

    render(<OrdersMapScreen />);

    expect(screen.queryByTestId('map')).not.toBeInTheDocument();
    expect(screen.getByTestId('offline-map')).toBeInTheDocument();

    expect(mocks.loadOfflineMapRuntime).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('Открыть сохранённый заказ'));

    expect(mocks.orderState.showOrdersMap).toHaveBeenCalledWith(7);
  });

  it('uses the saved map offline even when the online maps api was loaded before', () => {
    mocks.isOnline = false;
    (window as { ymaps?: unknown }).ymaps = {};

    render(<OrdersMapScreen />);

    expect(screen.queryByTestId('map')).not.toBeInTheDocument();
    expect(screen.getByTestId('offline-map')).toBeInTheDocument();
  });

  it('switches from the cached map back to the online map without a page reload', () => {
    mocks.isOnline = false;
    const { rerender } = render(<OrdersMapScreen />);
    expect(screen.getByTestId('offline-map')).toBeInTheDocument();

    mocks.isOnline = true;
    rerender(<OrdersMapScreen />);

    expect(screen.queryByTestId('offline-map')).not.toBeInTheDocument();
    expect(screen.getByTestId('map')).toBeInTheDocument();
  });

  it('keeps bottom controls inside the fixed map stage and fits Yandex map on viewport resize', () => {
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback: FrameRequestCallback) => {
        callback(0);
        return 1;
      });
    mocks.mapInstance.container.fitToViewport.mockClear();

    const { container, rerender, unmount } = render(<OrdersMapScreen />);

    expect(document.documentElement.dataset.mapFullscreen).toBe('true');
    expect(screen.getByTestId('map')).toHaveAttribute('data-auto-fit-to-viewport', 'always');

    const onlineStage = container.querySelector('.orders-map-stage');
    expect(onlineStage?.querySelector('.orders-map-type-controls')).not.toBeNull();
    expect(onlineStage?.querySelector('.orders-map-limit-controls')).not.toBeNull();

    const callsBeforeResize = mocks.mapInstance.container.fitToViewport.mock.calls.length;
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(mocks.mapInstance.container.fitToViewport.mock.calls.length).toBeGreaterThan(
      callsBeforeResize
    );

    mocks.isOnline = false;
    rerender(<OrdersMapScreen />);
    const offlineStage = screen.getByTestId('offline-map');
    expect(offlineStage.querySelector('.orders-map-type-controls--offline')).not.toBeNull();
    expect(offlineStage.querySelector('.orders-map-limit-controls')).not.toBeNull();

    unmount();
    expect(document.documentElement.dataset.mapFullscreen).toBeUndefined();
    rafSpy.mockRestore();
  });

  it('scopes full-size map canvas sizing to the map container without stretching sibling zoom controls', async () => {
    const path = await import('node:path');
    const sass = await import('sass');
    const compiledCss = sass.compile(path.resolve(process.cwd(), 'styles/map.scss')).css;

    expect(compiledCss).not.toMatch(/\.orders-map-stage__online-map\s*>\s*div\b/);
    expect(compiledCss).toMatch(/\.orders-map-stage__canvas\s*\{[^}]*width:\s*100%/);
    expect(compiledCss).toMatch(/\.orders-map-zoom\s*\{[^}]*right:\s*16px;[^}]*width:\s*44px;/);
    expect(compiledCss).not.toMatch(/\.orders-map-stage\s*\{[^}]*height:\s*100%;/);
    expect(compiledCss).toMatch(
      /\.orders-map-stage\s*\{[^}]*height:\s*max\(100dvh,\s*var\(--map-viewport-height,\s*0px\)\)/
    );

    const { container } = render(<OrdersMapScreen />);
    const mapCanvas = screen.getByTestId('map');
    const zoomControl = container.querySelector('.orders-map-zoom');

    expect(mapCanvas).toHaveClass('orders-map-stage__canvas');
    expect(zoomControl).not.toBeNull();
    expect(zoomControl?.parentElement).toBe(mapCanvas.parentElement);
    expect(zoomControl).not.toHaveClass('orders-map-stage__canvas');
  });

  it('tracks live visualViewport height after collapsed-toolbar navigation and cleans up root vars', () => {
    const listeners = new Map<string, Set<() => void>>();
    const mockVisualViewport = {
      height: 748,
      width: 393,
      offsetTop: 0,
      scale: 1,
      addEventListener: vi.fn((type: string, cb: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)?.add(cb);
      }),
      removeEventListener: vi.fn((type: string, cb: () => void) => {
        listeners.get(type)?.delete(cb);
      }),
    };
    const originalVisualViewport = window.visualViewport;
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: mockVisualViewport,
    });
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback: FrameRequestCallback) => {
        callback(0);
        return 1;
      });

    try {
      const { unmount } = render(<OrdersMapScreen />);
      expect(document.documentElement.style.getPropertyValue('--map-viewport-height')).toBe(
        '748px'
      );
      expect(document.documentElement.style.getPropertyValue('--map-viewport-offset-top')).toBe(
        '0px'
      );

      mockVisualViewport.height = 661;
      act(() => {
        listeners.get('resize')?.forEach((cb) => cb());
      });
      expect(document.documentElement.style.getPropertyValue('--map-viewport-height')).toBe(
        '661px'
      );

      unmount();
      expect(document.documentElement.style.getPropertyValue('--map-viewport-height')).toBe('');
      expect(document.documentElement.style.getPropertyValue('--map-viewport-offset-top')).toBe('');
    } finally {
      rafSpy.mockRestore();
      Object.defineProperty(window, 'visualViewport', {
        configurable: true,
        value: originalVisualViewport,
      });
    }
  });
});
