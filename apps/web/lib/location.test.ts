import { expect, it, vi } from "vitest";
import { locationController } from "./location";
function setup(selected = false) {
  let success: PositionCallback = () => {};
  let fail: PositionErrorCallback = () => {};
  const geo = {
    getCurrentPosition: vi.fn(
      (s: PositionCallback, e?: PositionErrorCallback | null) => {
        success = s;
        fail = e ?? (() => {});
      },
    ),
  };
  const apply = vi.fn(),
    notice = vi.fn();
  const controller = locationController(geo, apply, notice, () => selected);
  return {
    geo,
    apply,
    notice,
    controller,
    success: () =>
      success({
        coords: { longitude: 151.2, latitude: -33.88 },
      } as GeolocationPosition),
    deny: () => fail({ code: 1 } as GeolocationPositionError),
  };
}
it("centres once on an allowed location without storing or tracking it", () => {
  const s = setup();
  s.controller.locate(true);
  s.success();
  expect(s.apply).toHaveBeenCalledWith(151.2, -33.88);
  expect(s.geo.getCurrentPosition).toHaveBeenCalledTimes(1);
});
it("never overrides an explicitly selected location", () => {
  const s = setup(true);
  s.controller.locate(true);
  expect(s.geo.getCurrentPosition).not.toHaveBeenCalled();
});
it("a late response cannot override user panning or an unmounted map", () => {
  const s = setup();
  s.controller.locate(true);
  s.controller.cancel();
  s.success();
  expect(s.apply).not.toHaveBeenCalled();
  s.controller.locate();
  s.controller.dispose();
  s.success();
  expect(s.apply).not.toHaveBeenCalled();
});
it("quietly falls back on startup denial but explains manual denial", () => {
  const s = setup();
  s.controller.locate(true);
  s.deny();
  expect(s.notice).not.toHaveBeenCalled();
  s.controller.locate();
  s.deny();
  expect(s.notice).toHaveBeenLastCalledWith(expect.stringContaining("blocked"));
  expect(s.apply).not.toHaveBeenCalled();
});
