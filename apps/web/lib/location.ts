// A one-shot location request. Never tracks or persists precise coordinates.
export function locationController(
  geo: Pick<Geolocation, "getCurrentPosition"> | undefined,
  apply: (longitude: number, latitude: number) => void,
  notice: (message: string) => void,
  hasSelection: () => boolean,
) {
  let stopped = false,
    revision = 0;
  return {
    cancel() {
      revision++;
    },
    dispose() {
      stopped = true;
      revision++;
    },
    locate(automatic = false) {
      if (stopped || (automatic && hasSelection())) return;
      const request = ++revision;
      if (!geo) {
        if (!automatic)
          notice("Location is unavailable. Search for a place instead.");
        return;
      }
      if (!automatic) notice("Finding your location…");
      geo.getCurrentPosition(
        (position) => {
          if (stopped || request !== revision || hasSelection()) return;
          const { longitude, latitude } = position.coords;
          if (
            !Number.isFinite(longitude) ||
            !Number.isFinite(latitude) ||
            Math.abs(longitude) > 180 ||
            Math.abs(latitude) > 90
          ) {
            if (!automatic)
              notice(
                "Could not determine your location. Search for a place instead.",
              );
            return;
          }
          notice("");
          apply(longitude, latitude);
        },
        (error) => {
          if (stopped || request !== revision) return;
          if (!automatic)
            notice(
              error.code === 1
                ? "Location access is blocked. Enable it in your browser or search for a place."
                : "Could not find your location. Please try again or search for a place.",
            );
        },
        { enableHighAccuracy: false, maximumAge: 60000, timeout: 8000 },
      );
    },
  };
}
