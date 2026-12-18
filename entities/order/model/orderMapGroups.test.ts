import { describe, expect, it } from 'vitest';
import type { Order } from './order.types';
import {
  getGroupedMarkerTimes,
  getOrderMarkerColor,
  groupOrdersByMapLocation,
  splitGroupsByEntrance,
} from './orderMapGroups';

const order = {
  id: 1,
  point_color: '#b5e737',
  color: '#a9203e',
  xy: { latitude: 53.2, longitude: 50.1 },
} as Order;

describe('order map entrances', () => {
  const first = { ...order, house_group_key: 'house-1', pd: '7', to_time_sec: 500 };
  const second = { ...first, id: 2, pd: '6', xy: { latitude: 53.2001, longitude: 50.101 } };

  it('keeps orders of the same entrance together with its own urgent point and colors', () => {
    const urgent = {
      ...second,
      id: 3,
      pd: ' 06 ',
      to_time_sec: 60,
      color: '#42627d',
      xy: { latitude: 53.2002, longitude: 50.101 },
    };
    const houses = groupOrdersByMapLocation([first, second, urgent], true);
    const markers = splitGroupsByEntrance(houses);

    expect(markers.map((group) => group.count)).toEqual([1, 2]);
    expect(markers[0].coordinate).toEqual([53.2, 50.1]);
    expect(markers[1]).toMatchObject({
      coordinate: [53.2002, 50.101],
      representative: urgent,
      orders: [second, urgent],
      statusColors: ['#a9203e', '#42627d'],
    });
    expect(houses).toHaveLength(1);
    expect(houses[0].count).toBe(3);
    expect(houses[0].offsetY).toBeUndefined();
  });

  it('groups unknown entrances by coordinates without assigning a known number', () => {
    const houses = groupOrdersByMapLocation([
      first,
      { ...first, id: 2, pd: '' },
      { ...first, id: 3, pd: '0' },
      { ...second, id: 4, pd: ' ' },
    ]);
    expect(splitGroupsByEntrance(houses).map((group) => group.orders.map(({ id }) => id))).toEqual([
      [1],
      [2, 3],
      [4],
    ]);
  });

  it.each(['house-1', null])('separates co-located pins without moving orders (%s)', (key) => {
    const orders = [
      { ...first, house_group_key: key },
      { ...second, house_group_key: key, xy: first.xy },
    ];
    const houses = groupOrdersByMapLocation(orders);
    const markers = splitGroupsByEntrance(houses);
    const reversed = splitGroupsByEntrance(groupOrdersByMapLocation([...orders].reverse()));
    expect(houses).toHaveLength(1);
    expect(markers).toHaveLength(2);
    expect(markers[0].offsetY).toBeGreaterThan(0);
    expect(markers[1].offsetY).toBeLessThan(0);
    expect(markers[0].offsetY).toBe(reversed[1].offsetY);
    expect(markers.map((group) => group.coordinate)).toEqual([
      [53.2, 50.1],
      [53.2, 50.1],
    ]);
  });

  it('places captions around adjacent entrances in geographic order without moving pins', () => {
    const east = { ...second, xy: { latitude: 53.2, longitude: 50.1008 } };
    const middle = { ...first, id: 3, pd: '5', xy: { latitude: 53.2, longitude: 50.1004 } };
    const groups = splitGroupsByEntrance(groupOrdersByMapLocation([east, first, middle]));
    expect(groups.map((group) => group.labelPosition)).toEqual([undefined, 'left', 'above']);
    expect(groups.every((group) => group.offsetY === undefined)).toBe(true);
    expect(groups[1].coordinate).toEqual([53.2, 50.1]);
  });

  it('keeps matching entrance numbers of different localities separate', () => {
    const houses = groupOrdersByMapLocation([first, { ...first, id: 2, house_group_key: 'other' }]);
    expect(splitGroupsByEntrance(houses)).toHaveLength(2);
  });
});

describe('grouped marker times', () => {
  it('keeps times and driver colors together, including overdue and repeated values', () => {
    const orders = [
      { ...order, pd: '7', point_text: '20:18 (74 мин.)', to_time_sec: 4440 },
      { ...order, id: 2, pd: '06', color: 'blue', point_text: '-3 мин.', to_time_sec: -180 },
      { ...order, id: 3, pd: '6', color: 'green', point_text: '-3 мин.', to_time_sec: -180 },
      { ...order, id: 4, pd: '', point_text: '80 мин.', to_time_sec: 4800 },
    ];
    const [house] = groupOrdersByMapLocation(orders, true);
    expect(getGroupedMarkerTimes(house)).toEqual([
      { label: '-3 мин. · пд. 6', color: 'blue' },
      { label: '-3 мин. · пд. 6', color: 'green' },
      { label: '20:18 (74 мин.) · пд. 7', color: order.color },
    ]);
    expect(house.orders).toEqual(orders);
    const entrances = splitGroupsByEntrance([house]);
    expect(getGroupedMarkerTimes(entrances[0])).toEqual([]);
    expect(getGroupedMarkerTimes(entrances[1]).map((row) => row.label)).toEqual([
      '-3 мин.',
      '-3 мин.',
    ]);
  });

  it('uses the saved time or order number when the map text is missing', () => {
    const [house] = groupOrdersByMapLocation([
      { ...order, point_text: ' ', to_time: '00:12' },
      { ...order, id: 2 },
    ]);
    expect(getGroupedMarkerTimes(house).map((row) => row.label)).toEqual(['00:12', '#2']);
  });

  it('moves a grouped time caption away from an adjacent entrance', () => {
    const house = { ...order, house_group_key: 'h', pd: '6' };
    const nearby = { ...house, id: 3, pd: '7', xy: { latitude: 53.2, longitude: 50.1005 } };
    const markers = splitGroupsByEntrance(
      groupOrdersByMapLocation([house, { ...house, id: 2 }, nearby])
    );
    expect(markers[0]).toMatchObject({ count: 2, labelPosition: 'left' });
  });
});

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
