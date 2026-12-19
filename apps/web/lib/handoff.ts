import type { components } from "./api.generated";

export type HandoffPrefill = {
  co2?: number;
  temperature?: number;
  humidity?: number;
  pm25?: number;
  instrument?: string;
  observedAt?: string;
  latitude?: number;
  longitude?: number;
  name?: string;
  address?: string;
  orgName?: string;
  verified?: boolean;
  handoffToken?: string;
};

export type EncryptedHandoffParams =
  components["schemas"]["HandoffDecryptRequest"];

export async function readDeviceLink(
  input: EncryptedHandoffParams,
  signal: AbortSignal,
): Promise<HandoffPrefill> {
  const response = await fetch("/api/handoff/ingest", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...input,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }),
    signal,
  });
  const payload = (await response.json()) as {
    ok?: boolean;
    data?: components["schemas"]["HandoffResult"];
  };
  if (!response.ok || !payload.ok || !payload.data) {
    throw new Error(
      response.status === 401
        ? "This device link could not be verified. Open a new link from your monitor."
        : "Couldn’t load this reading. Choose another sample or add it manually.",
    );
  }
  const d = payload.data;
  return {
    co2: d.co2,
    temperature: d.temperature,
    humidity: d.humidity,
    pm25: d.pm25,
    instrument: d.instrument,
    observedAt: d.timestamp,
    orgName: d.orgName,
    verified: Boolean(d.handoffToken),
    handoffToken: d.handoffToken,
  };
}

function parseFinite(
  raw: string | null,
  min: number,
  max: number,
): number | undefined {
  if (raw == null || raw.trim() === "") return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) return undefined;
  return n;
}

function parseIso(raw: string | null): string | undefined {
  if (!raw || !raw.trim()) return undefined;
  const d = new Date(raw.trim());
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

export function parseEncryptedHandoffHash(
  hash: string,
): EncryptedHandoffParams | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return null;
  const params = new URLSearchParams(raw);
  const kid = params.get("kid")?.trim();
  const deviceId = params.get("deviceId")?.trim();
  const co2 = params.get("co2")?.trim();
  const temperature =
    params.get("temperature")?.trim() || params.get("temp")?.trim();
  const humidity = params.get("humidity")?.trim();
  const pm25 = params.get("pm25")?.trim();
  if (!kid || !deviceId || (!co2 && !temperature && !humidity && !pm25))
    return null;
  return {
    kid,
    encryptedDeviceId: deviceId,
    ...(co2 ? { encryptedCo2: co2 } : {}),
    ...(temperature ? { encryptedTemperature: temperature } : {}),
    ...(humidity ? { encryptedHumidity: humidity } : {}),
    ...(pm25 ? { encryptedPm25: pm25 } : {}),
    ...(params.get("instrument")?.trim()
      ? { encryptedInstrument: params.get("instrument")!.trim() }
      : {}),
    ...(params.get("records")?.trim()
      ? { compressedRecords: params.get("records")!.trim() }
      : {}),
    ...(params.get("ts")?.trim()
      ? { timestamp: params.get("ts")!.trim() }
      : {}),
  };
}

export function parseOpenHandoffParams(
  searchOrHash: string,
): HandoffPrefill | null {
  const raw =
    searchOrHash.startsWith("#") || searchOrHash.startsWith("?")
      ? searchOrHash.slice(1)
      : searchOrHash;
  if (!raw) return null;
  const params = new URLSearchParams(raw);
  // Encrypted handoffs use kid + deviceId and must be decrypted server-side first.
  if (params.get("kid") && params.get("deviceId")) return null;

  const co2 = parseFinite(params.get("co2"), 0, 100000);
  const temperature = parseFinite(
    params.get("temperature") ?? params.get("temp"),
    -80,
    100,
  );
  const humidity = parseFinite(params.get("humidity"), 0, 100);
  const pm25 = parseFinite(params.get("pm25"), 0, 10000);
  if (
    co2 === undefined &&
    temperature === undefined &&
    humidity === undefined &&
    pm25 === undefined
  ) {
    return null;
  }

  const latitude = parseFinite(
    params.get("lat") ?? params.get("latitude"),
    -90,
    90,
  );
  const longitude = parseFinite(
    params.get("lng") ?? params.get("longitude"),
    -180,
    180,
  );
  const instrument =
    params.get("instrument")?.trim().slice(0, 160) || undefined;
  const name = params.get("name")?.trim().slice(0, 160) || undefined;
  const address = params.get("address")?.trim().slice(0, 300) || undefined;
  const observedAt = parseIso(params.get("observedAt") ?? params.get("ts"));

  return {
    ...(co2 !== undefined ? { co2 } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
    ...(humidity !== undefined ? { humidity } : {}),
    ...(pm25 !== undefined ? { pm25 } : {}),
    ...(instrument ? { instrument } : {}),
    ...(observedAt ? { observedAt } : {}),
    ...(latitude !== undefined && longitude !== undefined
      ? { latitude, longitude }
      : {}),
    ...(name ? { name } : {}),
    ...(address ? { address } : {}),
    verified: false,
  };
}
