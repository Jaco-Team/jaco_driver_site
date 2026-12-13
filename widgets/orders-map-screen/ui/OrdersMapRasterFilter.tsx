export function OrdersMapRasterFilter() {
  return (
    <svg
      width="0"
      height="0"
      className="orders-map-raster-filter"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <filter
          id="orders-map-dark-palette"
          x="0"
          y="0"
          width="100%"
          height="100%"
          colorInterpolationFilters="sRGB"
        >
          {/* Daytime water, parks, roads and land map to the MapKit night palette. */}
          <feColorMatrix
            in="SourceGraphic"
            type="matrix"
            values="1.21268 -1.47839 -0.08889 0 0.53069
                    0.65354 -0.50131 -0.57951 0 0.63734
                    1.07785 -3.26263 -0.03295 0 2.44829
                    0 0 0 1 0"
            result="palette"
          />
          {/* Lift neutral labels and antialiased edges, excluding water, parks and roads. */}
          <feColorMatrix
            in="palette"
            type="matrix"
            values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  7.58699 -9.51065 2.57892 -0.00653 0"
            result="label-mask"
          />
          <feFlood floodColor="#c1cfe0" result="label-color" />
          <feComposite in="label-color" in2="label-mask" operator="in" result="labels" />
          <feComposite in="labels" in2="palette" operator="over" />
        </filter>
      </defs>
    </svg>
  );
}
