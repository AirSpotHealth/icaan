"use client";
import { useEffect, useId, useRef, useState } from "react";
import { historySegments, nearestReading } from "@/lib/history";

import {
  historyMetrics,
  historyScale,
  formatMeasurement,
  type ChartReading,
  type HistoryMetric,
} from "@/lib/history-metrics";

export function HistoryChart({
  data,
  range,
  daily = false,
  metric,
}: {
  data: ChartReading[];
  metric: HistoryMetric;
  daily?: boolean;
  range: { start: number; end: number };
}) {
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(400);
  const [selected, setSelected] = useState<number | null>(null);
  const description = useId();
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0)
        setWidth(Math.round(entry.contentRect.width));
    });
    if (container.current) observer.observe(container.current);
    return () => observer.disconnect();
  }, []);
  const left = 48,
    right = width - 12,
    bottom = 164;
  const ticks = historyScale(data, metric);
  const [min, , max] = ticks;
  const { label, unit } = historyMetrics[metric];
  const x = (time: string) =>
    left +
    ((Date.parse(time) - range.start) / (range.end - range.start)) *
      (right - left);
  const y = (value: number) => bottom - ((value - min) / (max - min)) * 144;
  const index = Math.min(selected ?? data.length - 1, data.length - 1);
  const active = data[index];
  const segments = historySegments(data, daily ? 86400000 : 3600000);
  function inspect(event: React.PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(
      0,
      Math.min(1, (event.clientX - rect.left - left) / (right - left)),
    );
    setSelected(
      nearestReading(data, range.start + ratio * (range.end - range.start)),
    );
  }
  const dateLabel = (time: number) =>
    new Date(time).toLocaleString("en-GB", {
      timeZone: "UTC",
      ...(range.end - range.start <= 86400000
        ? ({ hour: "2-digit", minute: "2-digit" } as const)
        : ({ day: "numeric", month: "short" } as const)),
    });
  return (
    <>
      <div
        ref={container}
        className="history-plot"
        tabIndex={0}
        role="group"
        aria-label={`${label} history chart. Use left and right arrow keys to inspect ${daily ? "daily" : "hourly"} readings.`}
        aria-describedby={description}
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
            return;
          event.preventDefault();
          setSelected(
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? data.length - 1
                : Math.max(
                    0,
                    Math.min(
                      data.length - 1,
                      index + (event.key === "ArrowLeft" ? -1 : 1),
                    ),
                  ),
          );
        }}
      >
        <svg
          viewBox={`0 0 ${width} 204`}
          role="img"
          aria-label={`Hourly mean ${label} in ${unit}`}
          onPointerDown={inspect}
          onPointerMove={inspect}
        >
          <defs>
            <linearGradient
              id={`${description}-fill`}
              x1="0"
              y1="0"
              x2="0"
              y2="1"
            >
              <stop
                offset="0%"
                stopColor="var(--accent, #0f766e)"
                stopOpacity="0.18"
              />
              <stop
                offset="100%"
                stopColor="var(--accent, #0f766e)"
                stopOpacity="0.01"
              />
            </linearGradient>
          </defs>
          {ticks.map((value) => (
            <g key={value}>
              <line
                x1={left}
                x2={right}
                y1={y(value)}
                y2={y(value)}
                className="history-grid"
              />
              <text x={left - 8} y={y(value) + 4} textAnchor="end">
                {value.toLocaleString("en-GB")}
              </text>
            </g>
          ))}
          <text x={left} y={190} textAnchor="start">
            {dateLabel(range.start)}
          </text>
          <text x={right} y={190} textAnchor="end">
            {dateLabel(range.end)}
          </text>
          {segments.map((segment) =>
            segment.length > 1 ? (
              <g key={segment[0].time}>
                <polygon
                  fill={`url(#${description}-fill)`}
                  points={`${x(segment[0].time)},${bottom} ${segment
                    .map((p) => `${x(p.time)},${y(p.value)}`)
                    .join(
                      " ",
                    )} ${x(segment[segment.length - 1].time)},${bottom}`}
                />
                <polyline
                  className="history-line"
                  points={segment
                    .map((p) => `${x(p.time)},${y(p.value)}`)
                    .join(" ")}
                />
              </g>
            ) : (
              <circle
                key={segment[0].time}
                className="history-point"
                cx={x(segment[0].time)}
                cy={y(segment[0].value)}
                r={3.5}
              />
            ),
          )}
          {active && (
            <g>
              <line
                className="history-cursor"
                x1={x(active.time)}
                x2={x(active.time)}
                y1={16}
                y2={bottom}
              />
              <circle
                className="history-active"
                cx={x(active.time)}
                cy={y(active.value)}
                r={4}
              />
            </g>
          )}
        </svg>
      </div>
      <p id={description} className="history-inspection" role="status">
        {active && (
          <>
            <strong>
              {formatMeasurement(active.value, metric)} {unit}
            </strong>
            <span>
              {new Date(active.time).toLocaleString("en-GB", {
                timeZone: "UTC",
                day: "numeric",
                month: "short",
                hour: "2-digit",
                minute: "2-digit",
              })}{" "}
              UTC · {active.count.toLocaleString()}{" "}
              {active.count === 1 ? "sample" : "samples"}
            </span>
          </>
        )}
      </p>
    </>
  );
}
