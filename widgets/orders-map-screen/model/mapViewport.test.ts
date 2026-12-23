import { describe, expect, it } from 'vitest';

import { groupOrdersByMapLocation } from '@/entities/order/model/orderMapGroups';
import type { Order } from '@/entities/order/model/order.types';
import { positionGroupedTimes, type MapViewport } from './mapViewport';

function makeOrder(id: number, lon: number, pointText: string, pd?: string): Order {
  return {
    id,
    house_group_key: 'house-1',
    point_color: '#16a34a',
    point_text: pointText,
    ...(pd ? { pd } : {}),
    xy: { latitude: 53.22, longitude: lon },
  } as Order;
}

describe('positionGroupedTimes', () => {
  // ~390px wide mobile screen at zoom 15 (390 / ((256 * 2^15) / 360) ≈ 0.01674 deg)
  const mobileViewport: MapViewport = {
    bounds: [
      [53.21, 50.2],
      [53.23, 50.21674],
    ],
    center: [53.22, 50.20837],
    zoom: 15,
  };

  it('keeps grouped times on the right in the center of a mobile screen', () => {
    const groups = groupOrdersByMapLocation([
      makeOrder(1, 50.20837, '19:58 (54 мин.)'),
      makeOrder(2, 50.20837, '20:07 (63 мин.)'),
    ]);

    const positioned = positionGroupedTimes(groups, mobileViewport);
    expect(positioned[0].labelPosition).toBeUndefined();
  });

  it('keeps long preorder + entrance labels on the right near the center of a mobile screen', () => {
    const groups = groupOrdersByMapLocation([
      makeOrder(1, 50.208, '18:45 - 19:10 (51 мин.)', '1'),
      makeOrder(2, 50.208, '18:50 - 19:15 (56 мин.)', '3'),
    ]);

    const positioned = positionGroupedTimes(groups, mobileViewport);
    expect(positioned[0].labelPosition).toBeUndefined();
  });

  it('flips grouped times to the left near the right edge and zoom slider', () => {
    const groups = groupOrdersByMapLocation([
      makeOrder(1, 50.2145, '19:58 (54 мин.)'),
      makeOrder(2, 50.2145, '20:07 (63 мин.)'),
    ]);

    const positioned = positionGroupedTimes(groups, mobileViewport);
    expect(positioned[0].labelPosition).toBe('left');
  });

  it('falls back to above/below only on ultra-narrow viewports where neither side fits', () => {
    const narrowViewport: MapViewport = {
      bounds: [
        [53.21, 50.2],
        [53.23, 50.208],
      ],
      center: [53.22, 50.204],
      zoom: 15,
    };
    const groups = groupOrdersByMapLocation([
      makeOrder(1, 50.204, '19:58 (54 мин.)'),
      makeOrder(2, 50.204, '20:07 (63 мин.)'),
    ]);

    const positioned = positionGroupedTimes(groups, narrowViewport);
    expect(positioned[0].labelPosition).toBe('above');
  });
});
