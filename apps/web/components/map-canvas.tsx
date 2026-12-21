"use client";
import { useEffect, useRef, useState } from "react";
import * as mapboxgl from "mapbox-gl";
import type { GeoJSONSource, VectorTileSource } from "mapbox-gl";
import "mapbox-gl/dist/mapbox-gl.css";
import {
  api,
  apiURL,
  normalLongitude,
  queryBounds,
  validLive,
  type Bounds,
  type Point,
} from "@/lib/api";
import { noMapPadding, type MapPadding } from "./use-selection-padding";
import type { SelectedPlace } from "@/lib/contribution";
import { locationController } from "@/lib/location";
import { filterQuery, type MapFilters } from "@/lib/map-filters";
import { affectsViewport } from "@/lib/live";
import {
  PIN_SPRITE_COLORS,
  pinImageExpression,
  pinLayerIds,
  readingBadgeImage,
  readingLabelCandidates,
  readingLabelLayers,
  readingLabelMinZoom,
  readingLayerIds,
  setTiledReadingVisibility,
  venuePinImage,
  venuePinLayers,
} from "@/lib/map-reading-labels";
import { historyMetrics, type HistoryMetric } from "@/lib/history-metrics";
import {
  aggregateLabels,
  refineBasemap,
  venuePointRadius,
} from "@/lib/map-presentation";
import { metricPointColor } from "@/lib/air-quality";
import type { MapCamera } from "@/lib/map-view-link";
type Props = {
  initialCamera?: MapCamera;
  onCamera: (camera: MapCamera) => void;
  cameraPadding: MapPadding;
  onRevision: (revision: number) => void;
  onSelectionRevision: (revision: number) => void;
  filters: MapFilters;
  selection: SelectedPlace | null;
  onBounds: (b: Bounds) => void;
  onStatus: (s: string) => void;
  onCount: (n: number) => void;
  onSelect: (p: SelectedPlace) => void;
  onUserLocation?: (longitude: number, latitude: number) => void;
};
export default function MapCanvas(props: Props) {
  const container = useRef<HTMLDivElement>(null);
  const resync = useRef<(() => void) | null>(null);
  const [locationNotice, setLocationNotice] = useState("");
  const locate = useRef<ReturnType<typeof locationController> | null>(null);
  const mapRef = useRef<mapboxgl.Map | null>(null);
  const pinRef = useRef<mapboxgl.Marker | null>(null);
  const callbacks = useRef(props);
  callbacks.current = props;
  useEffect(() => {
    if (!container.current) return;
    const key = process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN;
    const localPreview =
      process.env.NEXT_PUBLIC_ICAAN_LOCAL_PREVIEW === "1" &&
      window.location.hostname === "127.0.0.1" &&
      new URL(apiURL).hostname === "127.0.0.1";
    if (!key && !localPreview) {
      callbacks.current.onStatus("Map configuration required");
      return;
    }
    const coarsePointer = window.matchMedia("(pointer: coarse)").matches;
    const map = new mapboxgl.Map({
      container: container.current,
      accessToken: key,
      style: localPreview
        ? {
            version: 8,
            sources: {},
            layers: [
              {
                id: "local-background",
                type: "background",
                paint: { "background-color": "#e6eef0" },
              },
            ],
          }
        : "mapbox://styles/mapbox/streets-v12",
      projection: "mercator",
      center: props.selection
        ? [props.selection.longitude, props.selection.latitude]
        : props.initialCamera
          ? [props.initialCamera.longitude, props.initialCamera.latitude]
          : [0, 20],
      zoom: props.selection ? 15 : (props.initialCamera?.zoom ?? 2),
      bearing: props.initialCamera?.bearing ?? 0,
      pitch: props.initialCamera?.pitch ?? 0,
      attributionControl: false,
    });
    mapRef.current = map;
    // Compiled out of ordinary builds. The local profiler observes the actual renderer.
    if (process.env.NEXT_PUBLIC_ICAAN_RENDER_BENCH === "1")
      window.dispatchEvent(
        new CustomEvent("icaan:benchmark-map", { detail: map }),
      );
    let userPos: [number, number] | null = null;
    const paintUserLocation = () => {
      const source = map.getSource("user-location") as
        | GeoJSONSource
        | undefined;
      if (!source) return;
      source.setData({
        type: "FeatureCollection",
        features: userPos
          ? [
              {
                type: "Feature",
                geometry: { type: "Point", coordinates: userPos },
                properties: {},
              },
            ]
          : [],
      });
    };
    const positioning = locationController(
      navigator.geolocation,
      (longitude, latitude) => {
        userPos = [longitude, latitude];
        paintUserLocation();
        callbacks.current.onUserLocation?.(longitude, latitude);
        map.easeTo({
          center: [longitude, latitude],
          zoom: 13,
          duration: window.matchMedia("(prefers-reduced-motion: reduce)")
            .matches
            ? 0
            : 500,
        });
      },
      setLocationNotice,
      () => !!callbacks.current.selection,
    );
    locate.current = positioning;
    const cancelPositioning = (event: { originalEvent?: unknown }) => {
      if (event.originalEvent) {
        positioning.cancel();
        setLocationNotice("");
      }
    };
    map.on("movestart", cancelPositioning);

    map.addControl(new mapboxgl.AttributionControl({ compact: true }));
    map.addControl(
      new mapboxgl.NavigationControl({ showCompass: false }),
      "top-right",
    );
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let epoch = 0;
    let controller: AbortController | null = null;
    let latest = -1;
    let viewportCount: number | undefined;
    const overlay = new Map<string, Point>();
    const paintOverlay = () => {
      const labelCandidates = readingLabelCandidates(
        [...overlay.values()].filter(
          (p) => p.co2 !== undefined || p.value !== undefined,
        ),
        map.getZoom(),
      );
      (map.getSource("live") as GeoJSONSource | undefined)?.setData({
        type: "FeatureCollection",
        features: [...overlay.values()].map((p) => ({
          type: "Feature",
          id: p.id,
          properties: {
            ...p,
            ...(p.observedAt && Number.isFinite(Date.parse(p.observedAt))
              ? { observed_epoch: Math.floor(Date.parse(p.observedAt) / 1000) }
              : {}),
            label_candidate: labelCandidates.has(p.id),
          },
          geometry: { type: "Point", coordinates: [p.longitude, p.latitude] },
        })),
      });
      setTiledReadingVisibility(
        map,
        [...overlay.keys()],
        callbacks.current.filters.metric ?? "co2",
      );
    };
    let tileRevision = 0;
    const tileTemplate = (revision: number) =>
      `${apiURL}/api/v1/map/tiles/{z}/{x}/{y}?revision=${revision}&${filterQuery(callbacks.current.filters)}`;
    let appliedTemplate = "";
    const refreshTiles = (revision: number) => {
      const template = tileTemplate(revision);
      const source = map.getSource("venues") as VectorTileSource | undefined;
      if (!source || template === appliedTemplate) return;
      source.setTiles([template]);
      appliedTemplate = template;
      tileRevision = revision;
    };
    const labelInterval = 60_000;
    let labelClock: ReturnType<typeof setTimeout> | undefined;
    let labelLayout: { metric: HistoryMetric; at: number } | undefined;
    const makeReadingLayers = (metric: HistoryMetric, at: number) => {
      labelLayout = { metric, at };
      const { unit, digits } = historyMetrics[metric];
      return readingLabelLayers(metric, unit, digits, Math.floor(at / 1000));
    };
    const refreshLabelTime = () => {
      clearTimeout(labelClock);
      if (!labelLayout) return;
      const metric = callbacks.current.filters.metric ?? "co2";
      const now = Date.now();
      const elapsed = now - labelLayout.at;
      const visible = !document.hidden && map.getZoom() >= readingLabelMinZoom;
      if (
        metric !== labelLayout.metric ||
        (visible && (elapsed < 0 || elapsed >= labelInterval))
      ) {
        const pinExpr = pinImageExpression(metric);
        for (const pinId of pinLayerIds) {
          if (map.getLayer(pinId))
            map.setLayoutProperty(pinId, "icon-image", pinExpr);
        }
        for (const layer of makeReadingLayers(metric, now)) {
          map.setLayoutProperty(
            layer.id,
            "text-field",
            layer.layout!["text-field"],
          );
          if (layer.paint?.["text-color"])
            map.setPaintProperty(
              layer.id,
              "text-color",
              layer.paint["text-color"],
            );
        }
      }
      if (visible)
        labelClock = setTimeout(
          refreshLabelTime,
          Math.max(0, labelLayout.at + labelInterval - Date.now()),
        );
    };
    document.addEventListener("visibilitychange", refreshLabelTime);
    const sync = () => {
      const current = ++epoch;
      clearTimeout(retry);
      ws?.close();
      controller?.abort();
      controller = new AbortController();
      latest = -1;
      viewportCount = undefined;
      overlay.clear();
      const activeMetric = callbacks.current.filters.metric ?? "co2";
      const pointColor = metricPointColor(activeMetric);
      if (map.getLayer("points"))
        map.setPaintProperty("points", "circle-color", pointColor);
      if (map.getLayer("live-points"))
        map.setPaintProperty("live-points", "circle-color", pointColor);
      refreshLabelTime();
      paintOverlay();
      const box = map.getBounds();
      if (!box) return;
      const width = box.getEast() - box.getWest();
      const bounds: Bounds = {
        west: width >= 360 ? -180 : normalLongitude(box.getWest()),
        east: width >= 360 ? 180 : normalLongitude(box.getEast()),
        south: Math.max(-90, box.getSouth()),
        north: Math.min(90, box.getNorth()),
      };
      callbacks.current.onBounds(bounds);
      const center = map.getCenter();
      callbacks.current.onCamera({
        longitude: normalLongitude(center.lng),
        latitude: center.lat,
        zoom: map.getZoom(),
        bearing: map.getBearing(),
        pitch: map.getPitch(),
      });
      api
        .GET("/api/v1/map/snapshot", {
          params: { query: { ...bounds, ...callbacks.current.filters } },
          signal: controller.signal,
        })
        .then(({ data, error }) => {
          if (stopped || current !== epoch) return;
          if (error || !data) throw Error();
          callbacks.current.onCount(data.points.length);
          performance.clearMarks("icaan:snapshot-received");
          performance.mark("icaan:snapshot-received");
        })
        .catch(() => {
          if (!stopped && current === epoch)
            callbacks.current.onStatus("Data unavailable — retrying");
        });
      const connect = () => {
        if (stopped || current !== epoch) return;
        callbacks.current.onStatus("Connecting");
        const url = new URL("/api/v1/live", apiURL);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        url.search =
          queryBounds(bounds) + "&" + filterQuery(callbacks.current.filters);
        ws = new WebSocket(url);
        ws.onmessage = (e) => {
          const receivedAt =
            process.env.NEXT_PUBLIC_ICAAN_RENDER_BENCH === "1"
              ? performance.now()
              : 0;
          if (current !== epoch || stopped) return;
          let message: unknown;
          try {
            message = JSON.parse(e.data);
          } catch {
            return;
          }
          if (!validLive(message) || message.revision < latest) return;
          if (process.env.NEXT_PUBLIC_ICAAN_RENDER_BENCH === "1") {
            performance.clearMarks("icaan:benchmark-live-received");
            performance.mark("icaan:benchmark-live-received", {
              startTime: receivedAt,
              detail: message.revision,
            });
          }
          const changed = affectsViewport(message, viewportCount);
          latest = message.revision;
          if (message.count !== undefined) {
            viewportCount = message.count;
            callbacks.current.onCount(message.count);
          }
          callbacks.current.onStatus("Live · connected");
          const selectedId = callbacks.current.selection?.id;
          if (
            selectedId &&
            (message.type === "snapshot" ||
              message.resync ||
              message.points.some((point) => point.id === selectedId))
          )
            callbacks.current.onSelectionRevision(message.revision);
          if (!changed) return;
          callbacks.current.onRevision(message.revision);
          if (message.type === "snapshot" || message.resync) {
            overlay.clear();
          } else {
            for (const p of message.points) {
              const old = overlay.get(p.id);
              if (!old || p.revision >= old.revision) overlay.set(p.id, p);
            }
          }
          paintOverlay();
          refreshTiles(latest);
          map.once("idle", () => {
            if (latest !== message.revision) return;
            performance.clearMarks("icaan:live-rendered");
            performance.mark("icaan:live-rendered", {
              detail: { revision: message.revision },
            });
          });
        };
        ws.onclose = () => {
          if (current !== epoch || stopped) return;
          callbacks.current.onStatus("Reconnecting · readings may be stale");
          retry = setTimeout(connect, 2000);
        };
        ws.onerror = () => {
          if (current === epoch && !stopped)
            callbacks.current.onStatus("Connection interrupted");
        };
      };
      refreshTiles(tileRevision);
      connect();
    };
    map.on("load", () => {
      refineBasemap(map);
      appliedTemplate = tileTemplate(tileRevision);
      map.addSource("venues", {
        type: "vector",
        tiles: [appliedTemplate],
        maxzoom: 20,
      });
      const initialPointColor = metricPointColor(
        callbacks.current.filters.metric ?? "co2",
      );
      map.addLayer({
        id: "points",
        type: "circle",
        source: "venues",
        "source-layer": "venues",
        paint: {
          "circle-color": initialPointColor,
          "circle-opacity": ["case", ["==", ["get", "count"], 1], 0, 0.94],
          "circle-radius": venuePointRadius(coarsePointer),
          "circle-stroke-color": "#ffffff",
          "circle-stroke-opacity": ["case", ["==", ["get", "count"], 1], 0, 1],
          "circle-stroke-width": 2.25,
        },
      });
      map.addSource("live", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "live-points",
        type: "circle",
        source: "live",
        minzoom: 13,
        paint: {
          "circle-color": initialPointColor,
          "circle-opacity": 0,
          "circle-radius": 7.5,
          "circle-stroke-color": "#ffffff",
          "circle-stroke-opacity": 0,
          "circle-stroke-width": 2.25,
        },
      });
      map.addSource("user-location", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "user-location-halo",
        type: "circle",
        source: "user-location",
        paint: {
          "circle-color": "#2563eb",
          "circle-opacity": 0.22,
          "circle-radius": 16,
        },
      });
      map.addLayer({
        id: "user-location-dot",
        type: "circle",
        source: "user-location",
        paint: {
          "circle-color": "#2563eb",
          "circle-radius": 6.5,
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 2.5,
        },
      });
      paintUserLocation();
      // A glyph-free style (for example the isolated browser fixture) can still
      // render and select points without labels or an external font request.
      const selectableLayers = ["points", "live-points"];
      for (const [id, color] of Object.entries(PIN_SPRITE_COLORS)) {
        const sprite = venuePinImage(color);
        if (sprite && !map.hasImage(id))
          map.addImage(id, sprite, { pixelRatio: 2 });
      }
      for (const layer of venuePinLayers(
        callbacks.current.filters.metric ?? "co2",
      )) {
        map.addLayer(layer);
      }
      selectableLayers.push(...pinLayerIds);
      if (map.getStyle().glyphs) {
        map.addLayer(aggregateLabels);
        const badge = readingBadgeImage();
        if (badge) {
          map.addImage("reading-badge", badge, {
            pixelRatio: 2,
            stretchX: [[24, 104]],
            stretchY: [[24, 40]],
          });
          for (const layer of makeReadingLayers(
            callbacks.current.filters.metric ?? "co2",
            Date.now(),
          ))
            map.addLayer(layer);
          selectableLayers.push(...readingLayerIds);
        }
      }
      map.on("click", async (e) => {
        const hits = map.queryRenderedFeatures(e.point);
        // A badge and its underlying circle can both be hit. Handle one feature
        // once, rather than issuing a detail request for each rendered layer.
        let feature = hits.find((f) =>
          selectableLayers.includes(f.layer?.id ?? ""),
        );
        if (
          !feature &&
          coarsePointer &&
          map.getZoom() >= 14 &&
          map.getZoom() < 17
        ) {
          // Preserve the former edge of a single venue's touch target.
          const { x, y } = e.point;
          feature = map
            .queryRenderedFeatures(
              [
                [x - 3, y - 3],
                [x + 3, y + 3],
              ],
              {
                layers: ["points"],
              },
            )
            .find(
              (hit) =>
                hit.properties?.count === 1 &&
                hit.properties?.label_candidate === false,
            );
        }
        if (feature) {
          if (Number(feature.properties?.count ?? 1) > 1) {
            map.easeTo({
              center: e.lngLat,
              zoom: Math.min(map.getZoom() + 2, 15),
            });
            return;
          }
          const id = feature.properties?.id;
          if (typeof id !== "string") return;
          try {
            const { data } = await api.GET("/api/v1/venues/{id}", {
              params: { path: { id } },
            });
            if (data && !stopped) callbacks.current.onSelect(data);
          } catch {
            if (!stopped)
              callbacks.current.onStatus("Location details could not load");
          }
          return;
        }
        const named = hits.find(
          (f) =>
            f.geometry.type === "Point" &&
            typeof f.properties?.name === "string",
        );
        callbacks.current.onSelect({
          latitude: e.lngLat.lat,
          longitude: normalLongitude(e.lngLat.lng),
          name: named?.properties?.name ?? "",
        });
      });
      for (const layer of selectableLayers) {
        map.on("mouseenter", layer, () => {
          map.getCanvas().style.cursor = "pointer";
        });
        map.on("mouseleave", layer, () => {
          map.getCanvas().style.cursor = "";
        });
      }
      resync.current = sync;
      map.on("moveend", sync);
      sync();
      if (!props.initialCamera) positioning.locate(true);
      map.once("idle", () => performance.mark("icaan:map-ready"));
    });
    map.on("error", () => {
      if (!stopped) callbacks.current.onStatus("Some map data could not load");
    });
    return () => {
      clearTimeout(labelClock);
      document.removeEventListener("visibilitychange", refreshLabelTime);
      stopped = true;
      resync.current = null;
      positioning.dispose();
      locate.current = null;
      ++epoch;
      clearTimeout(retry);
      controller?.abort();
      ws?.close();
      pinRef.current?.remove();
      pinRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, []);
  useEffect(() => {
    resync.current?.();
  }, [props.filters]);
  useEffect(() => {
    const map = mapRef.current;
    if (!props.selection) {
      pinRef.current?.remove();
      pinRef.current = null;
      if (map && Object.values(map.getPadding()).some((value) => value !== 0))
        map.setPadding(noMapPadding);
      return;
    }
    if (map) {
      if (!pinRef.current) {
        const element = document.createElement("div");
        element.className = "selected-map-ring";
        pinRef.current = new mapboxgl.Marker({ element });
      }
      pinRef.current
        .setLngLat([props.selection.longitude, props.selection.latitude])
        .addTo(map);
    }
    if (props.selection)
      map?.flyTo({
        center: [props.selection.longitude, props.selection.latitude],
        zoom: 15,
        padding: props.cameraPadding,
        duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? 0
          : 500,
      });
  }, [props.selection, props.cameraPadding]);
  return (
    <>
      <div ref={container} className="map-canvas" />
      <button
        className="locate-control"
        type="button"
        aria-label="Locate me"
        title="Locate me"
        onClick={() => locate.current?.locate()}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="6" />
          <circle cx="12" cy="12" r="2" />
          <path d="M12 2v4m0 12v4M2 12h4m12 0h4" />
        </svg>
      </button>
      {locationNotice && (
        <p className="location-notice" role="status">
          {locationNotice}
        </p>
      )}
      {!process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN && (
        <p
          className="basemap-notice"
          data-local={process.env.NEXT_PUBLIC_ICAAN_LOCAL_PREVIEW}
          role="status"
        >
          {process.env.NEXT_PUBLIC_ICAAN_LOCAL_PREVIEW === "1"
            ? "Local preview · Street basemap unavailable"
            : "Map preview requires a restricted Mapbox public token. Venue search remains available."}
        </p>
      )}
    </>
  );
}
