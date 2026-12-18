import type { Order } from './order.types';

const MAP_LOCATION_PRECISION = 5;
const MAX_MARKER_TIMES = 3;
const DEFAULT_MARKER_COLOR = 'blue';
export const ENTRANCE_ZOOM = 18;
// Leave room for multiline captions at coincident entrances.
const SHARED_POINT_SPACING = 56;

function getOrderCoordinate(order: Order): [number, number] | null {
  const latitude = Number(order.xy?.latitude);
  const longitude = Number(order.xy?.longitude);

  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180
  ) {
    return null;
  }

  return [latitude, longitude];
}

export function getOrderMarkerColor(order: Order, preferDriverColor = false): string {
  const color = preferDriverColor
    ? order.color || order.point_color
    : order.point_color || order.color;

  return typeof color === 'string' && color.trim() ? color.trim() : DEFAULT_MARKER_COLOR;
}

export interface OrderMapGroup {
  key: string;
  coordinate: [number, number];
  offsetY?: number;
  labelPosition?: 'left' | 'above' | 'below';
  representative: Order;
  orders: Order[];
  count: number;
  statusColors: string[];
}

export function getOrderUrgency(order: Order): number {
  const seconds = Number(order.to_time_sec);
  if (Number.isFinite(seconds)) return seconds;

  const minutes = Number(order.to_time_sec_min);
  return Number.isFinite(minutes) ? minutes * 60 : Number.POSITIVE_INFINITY;
}

function coordinateKey(coordinate: [number, number]): string {
  return coordinate.map((value) => value.toFixed(MAP_LOCATION_PRECISION)).join(':');
}

export function getOrderMapLocationKey(
  order: Order,
  coordinate = getOrderCoordinate(order)
): string | null {
  if (!coordinate) {
    return null;
  }

  const houseKey = typeof order.house_group_key === 'string' ? order.house_group_key.trim() : '';

  // Only the backend can confirm the locality and house behind an address label.
  if (houseKey) {
    return `house:${houseKey}`;
  }

  return coordinateKey(coordinate);
}

function collectGroups(
  orders: Order[],
  keyFor: (order: Order, coordinate: [number, number]) => string | null,
  colorFor: (order: Order, index: number) => string
): OrderMapGroup[] {
  const groups = new Map<string, OrderMapGroup>();

  for (const [index, order] of orders.entries()) {
    const coordinate = getOrderCoordinate(order);
    if (!coordinate) continue;

    const key = keyFor(order, coordinate);
    if (!key) continue;

    const color = colorFor(order, index);
    const existing = groups.get(key);

    if (existing) {
      existing.orders.push(order);
      existing.count += 1;

      if (getOrderUrgency(order) < getOrderUrgency(existing.representative)) {
        existing.representative = order;
        existing.coordinate = coordinate;
      }

      existing.statusColors.push(color);

      continue;
    }

    groups.set(key, {
      key,
      coordinate,
      representative: order,
      orders: [order],
      count: 1,
      statusColors: [color],
    });
  }

  return Array.from(groups.values());
}

export function groupOrdersByMapLocation(
  orders: Order[],
  preferDriverColor = false
): OrderMapGroup[] {
  return collectGroups(orders, getOrderMapLocationKey, (order) =>
    getOrderMarkerColor(order, preferDriverColor)
  );
}

function entranceNumber(order: Order): string {
  const entrance = String(order.pd ?? '')
    .trim()
    .toLowerCase()
    .replace(/^0+(?=\d)/, '');
  return entrance !== '0' && entrance !== '-' ? entrance : '';
}

function entranceKey(order: Order, coordinate: [number, number]): string {
  const entrance = entranceNumber(order);
  return entrance ? `pd:${entrance}` : `xy:${coordinateKey(coordinate)}`;
}

export function getGroupedMarkerTimes(group: OrderMapGroup) {
  if (group.count < 2) return [];

  // Use the drawer's order without changing the order IDs or detaching their colors.
  const entries = group.orders.map((order, index) => ({
    order,
    color: group.statusColors[index],
    entrance: entranceNumber(order),
  }));
  const showEntrance = entries.some(({ entrance }) => entrance !== entries[0].entrance);
  return entries
    .sort((a, b) => getOrderUrgency(a.order) - getOrderUrgency(b.order))
    .slice(0, MAX_MARKER_TIMES)
    .map(({ order, color, entrance }) => {
      const time = String(order.point_text ?? '').trim() || order.to_time || order.need_time;
      const label = time || order.id_text || `#${order.id}`;
      return { color, label: showEntrance && entrance ? `${label} · пд. ${entrance}` : label };
    });
}

// A time label extends to the right of its pin. At the first close zoom it
// can hide the next entrance entirely. Keep the pin at its actual point.
function placeEntranceLabels(entrances: OrderMapGroup[]) {
  const pixelsPerDegree = (256 * 2 ** ENTRANCE_ZOOM) / 360;
  const westToEast = [...entrances].sort((a, b) => a.coordinate[1] - b.coordinate[1]);
  westToEast.forEach((group, index) => {
    const [lat, lon] = group.coordinate;
    const latitudeScale = Math.cos((lat * Math.PI) / 180);
    const captionHeight = group.count > 1 ? 64 : 44;
    const captionWidth = group.count > 1 ? 260 : 200;
    const nearby = westToEast.filter(
      ({ coordinate: [otherLat, otherLon] }) =>
        Math.abs(otherLat - lat) * pixelsPerDegree < captionHeight * latitudeScale &&
        Math.abs(otherLon - lon) * pixelsPerDegree < captionWidth
    );
    if (!nearby.some(({ coordinate }) => coordinate[1] > lon)) return;
    group.labelPosition = nearby.some(({ coordinate }) => coordinate[1] < lon)
      ? index % 2
        ? 'above'
        : 'below'
      : 'left';
  });
}

export function splitGroupsByEntrance(houses: OrderMapGroup[]): OrderMapGroup[] {
  // Split inside each verified house (or the legacy coordinate bucket) only.
  const groups = houses.flatMap((house) => {
    if (house.count === 1) return [house];
    const entrances = collectGroups(
      house.orders,
      (order, coordinate) => `${house.key}:${entranceKey(order, coordinate)}`,
      (_, index) => house.statusColors[index]
    );
    if (entrances.length > 1) placeEntranceLabels(entrances);
    return entrances;
  });

  // Several entrances may have only the building's coordinates. Offset the
  // icons in pixels without changing coordinates used for routing or hints.
  const positions = new Map<string, number[]>();
  for (const [index, group] of groups.entries()) {
    const key = coordinateKey(group.coordinate);
    const neighbors = positions.get(key);
    if (neighbors) neighbors.push(index);
    else positions.set(key, [index]);
  }

  for (const neighbors of positions.values()) {
    if (neighbors.length < 2) continue;
    neighbors.sort((a, b) => groups[a].key.localeCompare(groups[b].key, 'ru', { numeric: true }));
    const spacing = neighbors.some((index) => groups[index].count >= 3) ? 76 : SHARED_POINT_SPACING;
    neighbors.forEach((index, row) => {
      const offsetY = (row - (neighbors.length - 1) / 2) * spacing;
      groups[index] = { ...groups[index], offsetY };
    });
  }
  return groups;
}
