import type { OrderMapGroup } from '@/entities/order/model/orderMapGroups';

export type MapBounds = [[number, number], [number, number]];

export interface MapViewport {
  bounds: MapBounds;
  center: [number, number];
  /** Yandex zoom level, including when the viewport comes from MapLibre. */
  zoom: number;
}

// Both renderers report Yandex zoom. Reserve space for the zoom slider on the right.
export function positionGroupedTimes(groups: OrderMapGroup[], viewport: MapViewport | null) {
  if (!viewport || !groups.some((group) => group.count > 1)) return groups;
  const [[south, west], [north, east]] = viewport.bounds;
  const pixelsPerDegree = (256 * 2 ** viewport.zoom) / 360;
  return groups.map((group): OrderMapGroup => {
    if (
      group.count < 2 ||
      group.labelPosition ||
      !isInsideBounds(group.coordinate, viewport.bounds)
    ) {
      return group;
    }
    const [lat, lon] = group.coordinate;
    const left = (lon - west) * pixelsPerDegree;
    const right = (east - lon) * pixelsPerDegree - 56;
    if (right >= 250 || left < 120) return group;
    if (left >= 250 || right < 100) return { ...group, labelPosition: 'left' };

    // On a narrow screen center the caption over the pin, or below it near the top.
    const nearTop = north - lat < (north - south) * 0.2;
    const below = group.offsetY ? group.offsetY > 0 : nearTop;
    return { ...group, labelPosition: below ? 'below' : 'above' };
  });
}

export interface MapEdgeIndicator {
  sector: number;
  angle: number;
  left: number;
  top: number;
  orderCount: number;
  statusColors: string[];
  target: OrderMapGroup;
}

function isInsideBounds(coordinate: [number, number], bounds: MapBounds): boolean {
  const minLatitude = Math.min(bounds[0][0], bounds[1][0]);
  const maxLatitude = Math.max(bounds[0][0], bounds[1][0]);
  const minLongitude = Math.min(bounds[0][1], bounds[1][1]);
  const maxLongitude = Math.max(bounds[0][1], bounds[1][1]);

  return (
    coordinate[0] >= minLatitude &&
    coordinate[0] <= maxLatitude &&
    coordinate[1] >= minLongitude &&
    coordinate[1] <= maxLongitude
  );
}

function getDirection(group: OrderMapGroup, center: [number, number]) {
  const latitudeDelta = group.coordinate[0] - center[0];
  const longitudeDelta = group.coordinate[1] - center[1];
  const angle = (Math.atan2(longitudeDelta, latitudeDelta) * 180) / Math.PI;
  const normalizedAngle = (angle + 360) % 360;
  const sector = Math.round(normalizedAngle / 45) % 8;
  const sectorAngle = sector * 45;
  const radians = (sectorAngle * Math.PI) / 180;

  return {
    sector,
    angle: sectorAngle,
    left: 50 + Math.sin(radians) * 43,
    top: 50 - Math.cos(radians) * 43,
  };
}

export function getMapEdgeIndicators(
  groups: OrderMapGroup[],
  viewport: MapViewport | null
): MapEdgeIndicator[] {
  if (!viewport) {
    return [];
  }

  const indicators = new Map<number, MapEdgeIndicator>();

  for (const group of groups) {
    if (isInsideBounds(group.coordinate, viewport.bounds)) {
      continue;
    }

    const direction = getDirection(group, viewport.center);
    const existing = indicators.get(direction.sector);

    if (existing) {
      existing.orderCount += group.count;

      existing.statusColors.push(...group.statusColors);

      continue;
    }

    indicators.set(direction.sector, {
      ...direction,
      orderCount: group.count,
      statusColors: [...group.statusColors],
      target: group,
    });
  }

  return Array.from(indicators.values()).sort((left, right) => left.sector - right.sector);
}
