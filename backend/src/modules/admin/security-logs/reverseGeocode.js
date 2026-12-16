import cities from "./indiaCities.json" with { type: "json" };

// Keys use the same two decimal places as login_logs. Only a unique municipal
// boundary match is indexed. Never infer a nearest city or use a KYC address.
const places = new Map();
for (const [city, state, points] of cities) {
  const place = { city, state, country: "India" };
  for (const point of points) places.set(point, place);
}

export function lookupCity({ latitude, longitude }) {
  // mysql2 can return DECIMAL columns as strings.
  if (latitude == null || longitude == null) return null;
  const lat = Number(latitude);
  const lon = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return places.get(`${lat.toFixed(2)},${lon.toFixed(2)}`) ?? null;
}

// Optional private, Nominatim-compatible reverse API. No public service is
// configured by default; explicit company approval is required before use.
export async function resolveLocationNames(location, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  if (env.PAYTEAM_GEOCODER_APPROVED !== "true" || !env.PAYTEAM_GEOCODER_URL ||
      !Number.isFinite(location?.latitude) || !Number.isFinite(location?.longitude)) return {};
  try {
    const url = new URL(env.PAYTEAM_GEOCODER_URL);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
        !url.pathname.endsWith("/reverse") || url.hostname.toLowerCase().replace(/\.$/, "") === "nominatim.openstreetmap.org") return {};
    url.search = new URLSearchParams({ format: "jsonv2", lat: location.latitude.toFixed(2),
      lon: location.longitude.toFixed(2), zoom: "10", addressdetails: "1", "accept-language": "en" });
    const response = await fetchImpl(url, { headers: { Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(1500) });
    if (!response.ok) return {};
    const address = (await response.json())?.address;
    if (!address || typeof address !== "object") return {};
    const text = value => typeof value === "string" && value.trim() ? value.trim().slice(0, 100) : null;
    return { city: text(address.city || address.town || address.village || address.municipality),
      state: text(address.state), country: text(address.country) };
  } catch { return {}; }
}
