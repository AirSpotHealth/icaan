import type {
  ExpressionSpecification,
  Map,
  SymbolLayerSpecification,
} from "mapbox-gl";

// Reduce overlapping circle fragments at street zoom on touch displays.
export function venuePointRadius(
  coarsePointer: boolean,
): ExpressionSpecification {
  const groups: ExpressionSpecification = [
    "interpolate",
    ["linear"],
    ["get", "count"],
    2,
    12,
    100,
    18,
    10000,
    30,
  ];
  const normal: ExpressionSpecification = [
    "step",
    ["get", "count"],
    6,
    2,
    groups,
  ];
  return coarsePointer
    ? [
        "step",
        ["zoom"],
        normal,
        14,
        [
          "case",
          [
            "all",
            ["==", ["get", "count"], 1],
            ["==", ["get", "label_candidate"], false],
          ],
          3,
          normal,
        ],
        17,
        normal,
      ]
    : normal;
}

// Keep the colourful geography, but let air readings lead at city scale.
// Runs once on the loaded style; no extra sources, requests or camera listeners.
export function refineBasemap(
  map: Pick<Map, "getStyle" | "setLayerZoomRange" | "setPaintProperty">,
) {
  for (const layer of map.getStyle().layers) {
    if (layer.type === "background") {
      map.setPaintProperty(layer.id, "background-color", "#f4f6f4");
    } else if (layer.type === "fill" && layer["source-layer"] === "water") {
      map.setPaintProperty(layer.id, "fill-color", "#cce5f4");
    } else if (layer.type === "fill" && layer.id === "landuse_park") {
      map.setPaintProperty(layer.id, "fill-color", "#dcecd8");
    }
    if (layer.type !== "symbol" || layer["source-layer"] !== "poi_label")
      continue;
    const maxzoom = layer.maxzoom ?? 24;
    map.setLayerZoomRange(
      layer.id,
      Math.min(Math.max(layer.minzoom ?? 0, 14), maxzoom),
      maxzoom,
    );
    map.setPaintProperty(layer.id, "text-color", "#64748b");
    map.setPaintProperty(layer.id, "text-halo-color", "#ffffff");
    map.setPaintProperty(layer.id, "text-halo-width", 1.5);
    map.setPaintProperty(layer.id, "icon-opacity", 0.5);
  }
}

// Exact location counts, not averaged readings. Uses the existing tile source.
export const aggregateLabels: SymbolLayerSpecification = {
  id: "location-counts",
  type: "symbol",
  source: "venues",
  "source-layer": "venues",
  filter: [">", ["get", "count"], 1],
  layout: {
    "text-field": ["to-string", ["get", "count"]],
    "text-font": ["DIN Pro Medium", "Arial Unicode MS Regular"],
    "text-size": 11,
    "text-allow-overlap": true,
    "text-ignore-placement": true,
  },
  paint: { "text-color": "#ffffff" },
};
