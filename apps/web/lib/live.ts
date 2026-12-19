import type { LiveMessage } from "./api";

/** Global revisions can advance without changing this viewport. A resync is
 * never skipped: it may remove withdrawn/private records from the projection. */
export function affectsViewport(message: LiveMessage, previousCount?: number) {
  return (
    message.type === "snapshot" ||
    message.resync ||
    message.points.length > 0 ||
    (message.count !== undefined && message.count !== previousCount)
  );
}
