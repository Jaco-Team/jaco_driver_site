import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OrdersOfflineMap } from './OrdersOfflineMap';
import { OFFLINE_MAP_RUNTIME_VERSION } from '@/shared/lib/offline/offlineMapRuntime';
import { groupOrdersByMapLocation } from '@/entities/order/model/orderMapGroups';
import type { Order } from '@/entities/order/model/order.types';

vi.mock('./OrdersMapOfflineList', () => ({
  OrdersMapOfflineList: ({
    onOpenOrders,
    mapError,
  }: {
    onOpenOrders: (id: number) => void;
    mapError?: string;
  }) => (
    <>
      <div>{mapError}</div>
      <button type="button" onClick={() => onOpenOrders(7)}>
        Открыть заказ из списка
      </button>
    </>
  ),
}));

const props = {
  pointId: 12,
  groups: [],
  home: null,
  dark: false,
  theme: 'white',
  mapScale: '1',
  showZoomControls: true,
  typeText: 'Активные',
  globalFontSize: 16,
  onOpenOrders: vi.fn(),
  onHomeClick: vi.fn(),
  showCompass: false,
};

function createHandle() {
  return {
    destroy: vi.fn(),
    updateGroups: vi.fn(),
    centerOnCoordinate: vi.fn(),
  };
}

describe('OrdersOfflineMap runtime', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete window.JacoOfflineOrdersMap;
    document.getElementById('jaco-offline-orders-map-runtime')?.remove();
  });

  afterEach(() => {
    delete window.JacoOfflineOrdersMap;
    document.getElementById('jaco-offline-orders-map-runtime')?.remove();
  });

  it('opens the saved map again and releases the old instance on close', async () => {
    const firstHandle = createHandle();
    const secondHandle = createHandle();
    const mount = vi
      .fn<NonNullable<Window['JacoOfflineOrdersMap']>['mount']>()
      .mockImplementationOnce(async (options) => {
        options.onReady();
        return firstHandle;
      })
      .mockImplementationOnce(async (options) => {
        options.onReady();
        return secondHandle;
      });
    window.JacoOfflineOrdersMap = { version: OFFLINE_MAP_RUNTIME_VERSION, mount };

    const first = render(<OrdersOfflineMap {...props} />);
    await waitFor(() => expect(firstHandle.updateGroups).toHaveBeenCalledWith([]));
    expect(screen.queryByText('Открываем сохранённую карту…')).not.toBeInTheDocument();

    mount.mock.calls[0][0].onOrderClick([7]);
    expect(props.onOpenOrders).toHaveBeenCalledWith([7]);

    first.unmount();
    expect(firstHandle.destroy).toHaveBeenCalledTimes(1);

    const second = render(<OrdersOfflineMap {...props} />);
    await waitFor(() => expect(secondHandle.updateGroups).toHaveBeenCalledWith([]));
    expect(mount).toHaveBeenCalledTimes(2);
    second.unmount();
    expect(secondHandle.destroy).toHaveBeenCalledTimes(1);
  });

  it('retries a failed runtime script and keeps the saved order list available', async () => {
    const first = render(<OrdersOfflineMap {...props} />);
    const failedScript = document.getElementById('jaco-offline-orders-map-runtime');
    expect(failedScript).toBeInstanceOf(HTMLScriptElement);

    fireEvent.error(failedScript!);
    await screen.findByText(/Не удалось загрузить модуль офлайн-карты/);
    fireEvent.click(screen.getByText('Открыть заказ из списка'));
    expect(props.onOpenOrders).toHaveBeenCalledWith(7);
    first.unmount();

    const handle = createHandle();
    const mount = vi.fn<NonNullable<Window['JacoOfflineOrdersMap']>['mount']>(async (options) => {
      options.onReady();
      return handle;
    });
    const second = render(<OrdersOfflineMap {...props} />);
    const retryScript = document.getElementById('jaco-offline-orders-map-runtime');
    expect(retryScript).toBeInstanceOf(HTMLScriptElement);
    expect(retryScript).not.toBe(failedScript);

    window.JacoOfflineOrdersMap = { version: OFFLINE_MAP_RUNTIME_VERSION, mount };
    fireEvent.load(retryScript!);

    await waitFor(() => expect(handle.updateGroups).toHaveBeenCalledWith([]));
    expect(screen.queryByText(/Не удалось загрузить модуль офлайн-карты/)).not.toBeInTheDocument();
    second.unmount();
    expect(handle.destroy).toHaveBeenCalledTimes(1);
  });

  it('opens the automatic cafe region without a settings filter', async () => {
    const handle = createHandle();
    const mount = vi.fn(async () => handle);
    window.JacoOfflineOrdersMap = { version: OFFLINE_MAP_RUNTIME_VERSION, mount };

    const view = render(
      <OrdersOfflineMap
        {...props}
        pointId={null}
        home={{ center: [53.51, 49.42], zoom: 12, controls: [] }}
      />
    );
    await waitFor(() =>
      expect(mount).toHaveBeenCalledWith(
        expect.objectContaining({ pointId: 'home:53.510000:49.420000' })
      )
    );
    view.unmount();
  });

  it('splits saved entrances and regroups them on zoom without reloading the offline map', async () => {
    const handle = createHandle();
    const mount = vi.fn<NonNullable<Window['JacoOfflineOrdersMap']>['mount']>(async () => handle);
    window.JacoOfflineOrdersMap = { version: OFFLINE_MAP_RUNTIME_VERSION, mount };
    const groups = groupOrdersByMapLocation([
      {
        id: 1,
        pd: '7',
        addr: 'улица Ленина, 1',
        house_group_key: 'house-1',
        point_color: '#CC0033',
        point_text: '12:10',
        to_time_sec: 600,
        xy: { latitude: 53.52, longitude: 49.42 },
      } as Order,
      {
        id: 2,
        pd: '6',
        addr: 'улица Ленина, 1',
        house_group_key: 'house-1',
        point_color: '#42627D',
        point_text: '12:05',
        to_time_sec: 300,
        xy: { latitude: 53.52006, longitude: 49.42006 },
      } as Order,
    ]);
    const view = render(<OrdersOfflineMap {...props} groups={groups} />);

    await waitFor(() =>
      expect(handle.updateGroups).toHaveBeenCalledWith([
        expect.objectContaining({
          count: 2,
          orderId: 2,
          orderIds: [1, 2],
          times: [
            { label: '12:05 · пд. 6', color: '#42627D' },
            { label: '12:10 · пд. 7', color: '#CC0033' },
          ],
          coordinate: [53.52006, 49.42006],
        }),
      ])
    );
    const { onOrderClick, onViewportChange } = mount.mock.calls[0][0];
    onOrderClick([1, 2]);
    expect(props.onOpenOrders).toHaveBeenLastCalledWith([1, 2]);
    const zoomTo = (zoom: number) => {
      act(() =>
        onViewportChange({
          bounds: [
            [53.5, 49.4],
            [53.53, 49.43],
          ],
          center: [53.52, 49.42],
          zoom,
        })
      );
    };
    act(() =>
      onViewportChange({
        bounds: [
          [53.518, 49.418],
          [53.522, 49.422],
        ],
        center: [53.52, 49.42],
        zoom: 17,
      })
    );
    expect(handle.updateGroups).toHaveBeenLastCalledWith([
      expect.objectContaining({ labelPosition: undefined, count: 2 }),
    ]);
    act(() =>
      onViewportChange({
        bounds: [
          [53.518, 49.4168],
          [53.522, 49.4208],
        ],
        center: [53.52, 49.4188],
        zoom: 17,
      })
    );
    expect(handle.updateGroups).toHaveBeenLastCalledWith([
      expect.objectContaining({ labelPosition: 'left', count: 2 }),
    ]);
    zoomTo(18);
    expect(handle.updateGroups).toHaveBeenLastCalledWith([
      expect.objectContaining({
        count: 1,
        orderIds: [1],
        label: '12:10',
        times: [],
        labelPosition: 'left',
        coordinate: [53.52, 49.42],
      }),
      expect.objectContaining({
        count: 1,
        orderIds: [2],
        label: '12:05',
        coordinate: [53.52006, 49.42006],
      }),
    ]);
    onOrderClick(handle.updateGroups.mock.lastCall![0][1].orderIds);
    expect(props.onOpenOrders).toHaveBeenLastCalledWith([2]);
    handle.updateGroups.mockClear();
    zoomTo(18.5);
    expect(handle.updateGroups).not.toHaveBeenCalled();
    zoomTo(17.9);
    expect(handle.updateGroups).toHaveBeenCalledWith([
      expect.objectContaining({
        count: 2,
        orderIds: [1, 2],
        times: expect.arrayContaining([expect.objectContaining({ label: '12:10 · пд. 7' })]),
      }),
    ]);
    expect(mount).toHaveBeenCalledOnce();
    expect(handle.destroy).not.toHaveBeenCalled();
    view.unmount();
  });

  it('shows the missing-region reason in the list without a stack trace overlay', async () => {
    const error = new Error('Карта этого кафе ещё не сохранена.');
    error.stack = 'Error\n at readOfflineMap (offline-orders-map.mjs:56:20)';
    const mount = vi.fn().mockRejectedValue(error);
    window.JacoOfflineOrdersMap = { version: OFFLINE_MAP_RUNTIME_VERSION, mount };

    const view = render(<OrdersOfflineMap {...props} />);
    await screen.findByText(error.message);
    expect(screen.queryByText(/mjs:56:20/)).not.toBeInTheDocument();
    expect(document.querySelector('.orders-offline-map-error')).toBeNull();
    view.unmount();
  });
});
