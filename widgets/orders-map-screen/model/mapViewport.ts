import { getGroupedMarkerTimes, type OrderMapGroup } from '@/entities/order/model/orderMapGroups';

export type MapBounds = [[number, number], [number, number]];

export interface MapViewport {
  bounds: MapBounds;
  center: [number, number];
  /** Yandex zoom level, including when the viewport comes from MapLibre. */
  zoom: number;
}

const SCREEN_EDGE_MARGIN = 10;
const ZOOM_SLIDER_RIGHT_INSET = 36;
const MIN_HORIZONTAL_CAPTION_SPACE = 110;
const RIGHT_PREFERENCE_SLACK = 24;

function estimateGroupedTimesWidth(group: OrderMapGroup): number {
  const maxChars = getGroupedMarkerTimes(group).reduce(
    (max, item) => Math.max(max, item.label.length),
    0
  );
  return Math.min(220, Math.max(96, Math.round(40 + maxChars * 6.5)));
}

// Both renderers report Yandex zoom. Prefer placing grouped times to the right of the
// counter (like single-order pins), flipping left near the right edge / zoom slider.
export function positionGroupedTimes(groups: OrderMapGroup[], viewport: MapViewport | null) {
  if (!viewport || !groups.some((group) => group.count > 1)) return groups;
  const [[south, west], [north, east]] = viewport.bounds;
  const minLat = Math.min(south, north);
  const maxLat = Math.max(south, north);
  const minLon = Math.min(west, east);
  const maxLon = Math.max(west, east);
  const spanLat = maxLat - minLat;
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
    const neededWidth = estimateGroupedTimesWidth(group);
    const verticalRatio = spanLat > 0 ? (maxLat - lat) / spanLat : 0.5;
    const rightInset =
      verticalRatio >= 0.25 && verticalRatio <= 0.75 ? ZOOM_SLIDER_RIGHT_INSET : SCREEN_EDGE_MARGIN;
    const left = (lon - minLon) * pixelsPerDegree - SCREEN_EDGE_MARGIN;
    const right = (maxLon - lon) * pixelsPerDegree - rightInset;

    if (
      right >= neededWidth ||
      (right >= MIN_HORIZONTAL_CAPTION_SPACE && right + RIGHT_PREFERENCE_SLACK >= left)
    ) {
      return group;
    }
    if (left >= neededWidth || left >= MIN_HORIZONTAL_CAPTION_SPACE) {
      return { ...group, labelPosition: 'left' };
    }

    // Reserve above/below only for ultra-narrow viewports where neither side fits.
    const nearTop = verticalRatio < 0.2;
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
