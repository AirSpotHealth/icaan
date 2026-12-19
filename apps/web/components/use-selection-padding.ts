"use client";
import { useEffect, useState, type RefObject } from "react";
export type MapPadding = {
  top: number;
  bottom: number;
  left: number;
  right: number;
};
export const noMapPadding: MapPadding = {
  top: 0,
  bottom: 0,
  left: 0,
  right: 0,
};
// Measure actual UI obstruction instead of assuming a fixed sheet height.
// ResizeObserver runs on layout changes, never on pointer/camera movement.
export function useSelectionPadding(
  stageRef: RefObject<HTMLElement | null>,
  selectionKey: string | undefined,
) {
  const [padding, setPadding] = useState(noMapPadding);
  useEffect(() => {
    const stage = stageRef.current;
    const panel = stage?.querySelector<HTMLElement>(".location-details");
    const search = stage?.querySelector<HTMLElement>(".map-search");
    if (!selectionKey || !stage || !panel || !search) {
      setPadding(noMapPadding);
      return;
    }
    let frame = 0;
    function measure() {
      const view = stage!.getBoundingClientRect();
      const sheet = panel!.getBoundingClientRect();
      const field = search!.getBoundingClientRect();
      const next = { ...noMapPadding };
      if (window.innerWidth < 768) {
        next.top = Math.max(0, Math.ceil(field.bottom - view.top + 12));
        next.bottom = Math.max(
          0,
          Math.min(
            Math.ceil(view.bottom - sheet.top + 12),
            view.height - next.top - 72,
          ),
        );
      } else
        next.left = Math.max(
          0,
          Math.min(Math.ceil(sheet.right - view.left + 20), view.width - 96),
        );
      setPadding((old) =>
        Object.keys(next).every(
          (key) =>
            next[key as keyof MapPadding] === old[key as keyof MapPadding],
        )
          ? old
          : next,
      );
    }
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(stage);
    observer.observe(panel);
    observer.observe(search);
    measure();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [stageRef, selectionKey]);
  return padding;
}
