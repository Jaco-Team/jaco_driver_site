import { describe, expect, it } from 'vitest';
import type { Order } from './order.types';
import { getOrderMarkerColor, groupOrdersByMapLocation } from './orderMapGroups';

const order = {
  id: 1,
  point_color: '#b5e737',
  color: '#a9203e',
  xy: { latitude: 53.2, longitude: 50.1 },
} as Order;

describe('order map colors', () => {
  it('groups one house with different entrance coordinates and keeps each order time', () => {
    const later = {
      ...order,
      addr: 'улица Ленина, 1',
      house_group_key: 'samara:lenina:1',
      pd: '',
      to_time_sec: 600,
      point_text: '12:10',
    };
    const urgent = {
      ...later,
      id: 2,
      pd: '1',
      xy: { latitude: 53.20006, longitude: 50.10006 },
      to_time_sec: 300,
      point_text: '12:05',
    };

    const groups = groupOrdersByMapLocation([later, urgent]);

    expect(groups).toHaveLength(1);
    expect(groups[0].count).toBe(2);
    expect(groups[0].orders.map((item) => item.point_text)).toEqual(['12:10', '12:05']);
    expect(groups[0].representative.id).toBe(2);
    expect(groups[0].coordinate).toEqual([53.20006, 50.10006]);
  });

  it.each([
    'улица Ленина, 2',
    'улица Ленина, 1А',
    'улица Ленина, 1 корпус 2',
    'Самара, улица Ленина, 1',
  ])('keeps a different complete address separate at identical coordinates: %s', (address) => {
    expect(
      groupOrdersByMapLocation([
        { ...order, addr: 'улица Ленина, 1', house_group_key: 'house-1' },
        { ...order, id: 2, addr: address, house_group_key: 'another-house' },
      ])
    ).toHaveLength(2);
  });

  it('keeps the backend house key after caching regardless of the displayed address', () => {
    const cached = JSON.parse(
      JSON.stringify([
        { ...order, addr: ' УЛИЦА  Ленина ,1 ', house_group_key: 'house-1' },
        {
          ...order,
          id: 2,
          addr: 'улица Ленина, 1',
          house_group_key: 'house-1',
          xy: { latitude: 53.20006, longitude: 50.10006 },
        },
      ])
    );

    expect(groupOrdersByMapLocation(cached)).toHaveLength(1);
  });

  it.each(['Адрес не указан', 'улица Ленина, 1'])(
    'keeps unverified addresses at different coordinates separate: %s',
    (addr) => {
      expect(
        groupOrdersByMapLocation([
          { ...order, addr },
          {
            ...order,
            id: 2,
            addr,
            xy: { latitude: 53.20006, longitude: 50.10006 },
          },
        ])
      ).toHaveLength(2);
    }
  );

  it('does not merge identical labels from different settlements, even at the same coordinate', () => {
    expect(
      groupOrdersByMapLocation([
        { ...order, addr: 'улица Ленина, 1', house_group_key: 'samara:lenina:1' },
        { ...order, id: 2, addr: 'улица Ленина, 1', house_group_key: 'socgorod:lenina:1' },
      ])
    ).toHaveLength(2);
  });

  it('retains coordinate grouping for old data without a valid backend key', () => {
    expect(
      groupOrdersByMapLocation([
        { ...order, addr: 'улица Ленина, 1' },
        { ...order, id: 2, addr: 'Другая строка', house_group_key: '  ' },
      ])[0].count
    ).toBe(2);
  });

  it('does not add an order without valid coordinates to an address group', () => {
    expect(
      groupOrdersByMapLocation([
        { ...order, addr: 'улица Ленина, 1' },
        { ...order, id: 2, addr: 'улица Ленина, 1', xy: { latitude: Number.NaN, longitude: 50.1 } },
      ])[0].count
    ).toBe(1);
  });

  it('uses status color in ordinary order categories', () => {
    expect(getOrderMarkerColor(order)).toBe('#b5e737');
    expect(groupOrdersByMapLocation([order])[0].statusColors).toEqual(['#b5e737']);
  });

  it('uses the courier color in the other-couriers category', () => {
    expect(getOrderMarkerColor(order, true)).toBe('#a9203e');
    expect(groupOrdersByMapLocation([order], true)[0].statusColors).toEqual(['#a9203e']);
  });

  it('uses the most urgent order as the group representative', () => {
    const later = { ...order, id: 1, to_time_sec_min: 45 };
    const urgent = { ...order, id: 2, to_time_sec_min: 20 };

    expect(groupOrdersByMapLocation([later, urgent])[0].representative.id).toBe(2);
  });

  it('keeps one marker color for every order, including repeated colors', () => {
    const second = { ...order, id: 2 };
    const third = { ...order, id: 3, point_color: '#42627d' };

    expect(groupOrdersByMapLocation([order, second, third])[0].statusColors).toEqual([
      '#b5e737',
      '#b5e737',
      '#42627d',
    ]);
  });
});
