import { describe, it, expect } from "vitest";
import { sameOrigin, smallJSON } from "./request";
describe("account request boundary", () => {
  it("rejects absent and foreign origins", () => {
    expect(sameOrigin(new Request("http://localhost:3000/api/account"))).toBe(
      false,
    );
    expect(
      sameOrigin(
        new Request("http://localhost:3000/api/account", {
          headers: { origin: "https://attacker.example" },
        }),
      ),
    ).toBe(false);
  });
  it("bounds streamed JSON bodies", async () => {
    const request = new Request("http://localhost", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "x".repeat(9000) }),
    });
    await expect(smallJSON(request)).rejects.toThrow("Body too large");
  });
  it("rejects arrays and accepts objects", async () => {
    const req = (body: string) =>
      new Request("http://localhost", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
    await expect(smallJSON(req("[]"))).rejects.toThrow("Object required");
    await expect(smallJSON(req('{"action":"signin"}'))).resolves.toEqual({
      action: "signin",
    });
  });
});
