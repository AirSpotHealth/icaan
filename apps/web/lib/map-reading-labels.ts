import type {
  ExpressionSpecification,
  FilterSpecification,
  Map as GLMap,
  SymbolLayerSpecification,
} from "mapbox-gl";

export const readingLayerIds = [
  "reading-values",
  "live-reading-values",
] as const;
export const pinLayerIds = ["venue-pins", "live-pins"] as const;
export const readingLabelMinZoom = 14;
export const venuePinMinZoom = 0;

export const PIN_SPRITE_COLORS = {
  "pin-good": "#10b981",
  "pin-moderate": "#f59e0b",
  "pin-elevated": "#ef4444",
  "pin-neutral": "#334155",
} as const;

// AirSpot-inspired lollipop pin sprite, drawn locally once per band onto GPU.
// 64x92 px @ pixelRatio 2 = 32x46 CSS px (colored head, white ring, white stem).
export function venuePinImage(fillColor: string): ImageData | undefined {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 92;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  // Ground anchor shadow
  ctx.beginPath();
  ctx.ellipse(32, 86, 8, 3, 0, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(15, 23, 42, 0.22)";
  ctx.fill();

  // White lollipop stem with subtle outline for light-mode contrast
  ctx.save();
  ctx.shadowColor = "rgba(15, 23, 42, 0.2)";
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1;
  ctx.beginPath();
  ctx.roundRect(28, 54, 8, 32, 4);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.restore();
  ctx.beginPath();
  ctx.roundRect(28, 54, 8, 32, 4);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(15, 23, 42, 0.16)";
  ctx.stroke();

  // Colored circle head with drop shadow and crisp white border
  ctx.save();
  ctx.shadowColor = "rgba(15, 23, 42, 0.26)";
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 3;
  ctx.beginPath();
  ctx.arc(32, 32, 24, 0, Math.PI * 2);
  ctx.fillStyle = fillColor;
  ctx.fill();
  ctx.restore();

  ctx.beginPath();
  ctx.arc(32, 32, 24, 0, Math.PI * 2);
  ctx.lineWidth = 4;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();

  // Clean white map-pin glyph inside the head
  ctx.save();
  ctx.strokeStyle = "#ffffff";
  ctx.fillStyle = "#ffffff";
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.arc(32, 29, 7, Math.PI * 0.85, Math.PI * 2.15, false);
  ctx.lineTo(32, 42);
  ctx.closePath();
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(32, 29, 2.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  return ctx.getImageData(0, 0, 64, 92);
}

export function pinImageExpression(
  metric = "co2",
): string | ExpressionSpecification {
  if (metric === "co2") {
    return [
      "case",
      ["has", "co2"],
      [
        "step",
        ["number", ["get", "co2"]],
        "pin-good",
        801,
        "pin-moderate",
        1001,
        "pin-elevated",
      ],
      "pin-neutral",
    ];
  }
  if (metric === "pm25") {
    return [
      "step",
      ["coalesce", ["get", "value"], 0],
      "pin-good",
      12.1,
      "pin-moderate",
      35.1,
      "pin-elevated",
    ];
  }
  return "pin-neutral";
}

export function venuePinLayers(metric = "co2"): SymbolLayerSpecification[] {
  const layout: SymbolLayerSpecification["layout"] = {
    "icon-image": pinImageExpression(metric),
    "icon-anchor": "bottom",
    "icon-size": [
      "interpolate",
      ["linear"],
      ["zoom"],
      2,
      0.62,
      8,
      0.78,
      13,
      0.9,
      16,
      1,
    ],
    "icon-allow-overlap": true,
    "icon-ignore-placement": true,
  };
  return [
    {
      id: "venue-pins",
      type: "symbol",
      source: "venues",
      "source-layer": "venues",
      minzoom: venuePinMinZoom,
      filter: ["==", ["get", "count"], 1],
      layout,
    },
    {
      id: "live-pins",
      type: "symbol",
      source: "live",
      minzoom: 13,
      layout,
    },
  ];
}

// One shared GPU pill texture, drawn locally once per map. No per-location DOM or image request.
export function readingBadgeImage(): ImageData | undefined {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 64;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.save();
  context.shadowColor = "rgba(15, 23, 42, 0.18)";
  context.shadowBlur = 6;
  context.shadowOffsetY = 2;
  context.beginPath();
  context.roundRect(4, 3, 120, 54, 27);
  context.fillStyle = "#ffffff";
  context.fill();
  context.restore();
  context.beginPath();
  context.roundRect(4, 3, 120, 54, 27);
  context.lineWidth = 1.5;
  context.strokeStyle = "rgba(15, 23, 42, 0.1)";
  context.stroke();
  return context.getImageData(0, 0, 128, 64);
}

export function readingLabelLayers(
  metric = "co2",
  unit = "ppm",
  digits = 0,
  now = Math.floor(Date.now() / 1000),
): SymbolLayerSpecification[] {
  const layout: SymbolLayerSpecification["layout"] = {
    "icon-image": "reading-badge",
    "icon-text-fit": "both",
    "icon-text-fit-padding": [6, 9, 6, 9],
    "icon-padding": 4,
    "text-field": [
      "format",
      [
        "number-format",
        ["get", metric === "co2" ? "co2" : "value"],
        { locale: "en", "max-fraction-digits": digits },
      ],
      {},
      ` ${unit}`,
      { "font-scale": 0.78, "text-color": "#475569" },
      [
        "case",
        ["has", "observed_epoch"],
        [
          "let",
          "minutes",
          [
            "max",
            0,
            [
              "floor",
              ["/", ["-", now, ["number", ["get", "observed_epoch"]]], 60],
            ],
          ],
          [
            "concat",
            "\n",
            [
              "step",
              ["var", "minutes"],
              "Just now",
              1,
              ["concat", ["to-string", ["var", "minutes"]], " min ago"],
              60,
              [
                "concat",
                ["to-string", ["floor", ["/", ["var", "minutes"], 60]]],
                " hr ago",
              ],
              1440,
              "1 day ago",
              2880,
              [
                "concat",
                ["to-string", ["floor", ["/", ["var", "minutes"], 1440]]],
                " days ago",
              ],
            ],
          ],
        ],
        "",
      ],
      { "font-scale": 0.78, "text-color": "#64748b" },
    ],
    "text-anchor": "bottom",
    "text-offset": [0, -3.7],
    "text-justify": "center",
    "text-font": ["DIN Pro Bold", "DIN Pro Medium", "Arial Unicode MS Regular"],
    "text-size": 12.5,
    "text-padding": 4,
    "text-max-width": 10,
    "text-allow-overlap": false,
    "icon-allow-overlap": false,
    "text-optional": false,
    "icon-optional": false,
  };
  const textColor: SymbolLayerSpecification["paint"] = {
    "text-color":
      metric === "co2"
        ? [
            "step",
            ["coalesce", ["get", "co2"], 0],
            "#059669",
            801,
            "#d97706",
            1001,
            "#dc2626",
          ]
        : metric === "pm25"
          ? [
              "step",
              ["coalesce", ["get", "value"], 0],
              "#059669",
              12.1,
              "#d97706",
              35.1,
              "#dc2626",
            ]
          : "#0f172a",
  };
  return [
    {
      id: "reading-values",
      type: "symbol",
      source: "venues",
      "source-layer": "venues",
      minzoom: readingLabelMinZoom,
      filter: [
        "all",
        ["==", ["get", "count"], 1],
        ["has", metric === "co2" ? "co2" : "value"],
        ["==", ["get", "label_candidate"], true],
      ],
      layout,
      paint: textColor,
    },
    {
      id: "live-reading-values",
      type: "symbol",
      source: "live",
      minzoom: readingLabelMinZoom,
      filter: [
        "all",
        ["has", metric === "co2" ? "co2" : "value"],
        ["==", ["get", "label_candidate"], true],
      ],
      layout,
      paint: textColor,
    },
  ];
}

// An overlay value must suppress both the earlier tile marker AND its label.
// Otherwise a stale value can remain visible when a refreshed tile arrives late.
export function setTiledReadingVisibility(
  map: Pick<GLMap, "getLayer" | "setFilter" | "getZoom">,
  overlayIds: string[],
  metric = "co2",
) {
  const measurement: FilterSpecification = [
    "==",
    ["coalesce", ["get", "metric"], "co2"],
    metric,
  ];
  if (map.getLayer("location-counts"))
    map.setFilter("location-counts", [
      "all",
      measurement,
      [">", ["get", "count"], 1],
    ]);
  const notOverlaid: FilterSpecification = [
    "!",
    ["in", ["get", "id"], ["literal", overlayIds]],
  ];
  if (map.getLayer("points"))
    map.setFilter("points", [
      "all",
      measurement,
      ...(map.getZoom() < 13
        ? []
        : [
            [
              "any",
              [">", ["get", "count"], 1],
              notOverlaid,
            ] as FilterSpecification,
          ]),
    ]);
  if (map.getLayer("venue-pins"))
    map.setFilter("venue-pins", [
      "all",
      measurement,
      ["==", ["get", "count"], 1],
      notOverlaid,
    ]);
  if (map.getLayer("reading-values"))
    map.setFilter("reading-values", [
      "all",
      measurement,
      ["==", ["get", "count"], 1],
      ["has", metric === "co2" ? "co2" : "value"],
      ["==", ["get", "label_candidate"], true],
      notOverlaid,
    ]);
}

// Match eight cells per canonical 512px tile (64 CSS pixels at integer zoom).
// Pick one stable ID per cell before GL placement; all point markers remain.
// A millionth-cell tolerance agrees with PostGIS at projection/grid boundaries.
export function readingLabelCandidates(
  points: readonly { id: string; latitude: number; longitude: number }[],
  zoom: number,
): Set<string> {
  const scale = 2 ** Math.min(20, Math.max(0, Math.floor(zoom))) * 8;
  const cells = new Map<string, string>();
  for (const point of points) {
    const latitude =
      (Math.max(-85.05112878, Math.min(85.05112878, point.latitude)) *
        Math.PI) /
      180;
    const x = Math.floor((point.longitude / 360) * scale + 1e-6);
    const y = Math.floor(
      (Math.log(Math.tan(Math.PI / 4 + latitude / 2)) / (2 * Math.PI)) * scale +
        1e-6,
    );
    const key = `${x}:${y}`;
    const previous = cells.get(key);
    if (previous === undefined || point.id < previous) cells.set(key, point.id);
  }
  return new Set(cells.values());
}
