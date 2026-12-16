// Optional maintenance script. Reads the SBM urban boundaries file described in
// docs/SECURITY_LOGS.md. No API calls, user records or database connection.
import { readFileSync, writeFileSync } from "node:fs";

const states = {
  1: "Jammu and Kashmir", 2: "Himachal Pradesh", 3: "Punjab", 4: "Chandigarh", 5: "Uttarakhand",
  6: "Haryana", 7: "Delhi", 8: "Rajasthan", 9: "Uttar Pradesh", 10: "Bihar", 11: "Sikkim",
  12: "Arunachal Pradesh", 13: "Nagaland", 18: "Assam", 20: "Jharkhand", 21: "Odisha",
  22: "Chhattisgarh", 23: "Madhya Pradesh", 24: "Gujarat", 27: "Maharashtra", 28: "Andhra Pradesh",
  29: "Karnataka", 30: "Goa", 32: "Kerala", 33: "Tamil Nadu", 34: "Puducherry", 36: "Telangana", 38: "Ladakh",
};

// Some municipal labels are empty or name the governing body instead of the city.
const municipalNames = { 802814: "Pune", 802479: "Gandhinagar", 800429: "Gurugram", 900488: "Delhi" };
const aliases = {
  "BRUHAT BENGALURU MAHANAGARA PALIKE": "Bengaluru", "GREATER HYDERABAD": "Hyderabad",
  "GREATER MUMBAI": "Mumbai", "NAGAR NIGAM GREATEER JAIPUR": "Jaipur", "GVMC": "Visakhapatnam",
  "KOTA SOUTH": "Kota", "KOTA NORTH": "Kota", "JODHPUR NORTH": "Jodhpur", "JODHPUR SOUTH": "Jodhpur",
  "MUNICIPALCOMMIITTEEBEERWAH": "Beerwah", "MUNICIPALCOUNCILRAMTEK": "Ramtek",
  "NANDED WAGHALA CITY MUNICIPAL CORPORATION, NANDED": "Nanded", "NAGAR PANCHAYATASHTI": "Ashti",
  "NPPDIDIHAT": "Didihat", "NPPRUDRAPRAYAG": "Rudraprayag", "NPRUDRAPUR": "Rudrapur",
  "MCDARYAPUR": "Daryapur", "MCPULWAMA": "Pulwama", "OULGARET -OZHUKARAI": "Oulgaret",
  "NAGARPANCHAYATWADWANI": "Wadwani", "WADA NAGARPANCHAYT": "Wada",
  "VASAIVIRAR": "Vasai-Virar", "LEH LADAKH": "Leh", "GUNRUE": "Guntur", "ULB HARYANA": "",
};

function cityName({ ulbnm, ulbcode }) {
  if (municipalNames[ulbcode]) return municipalNames[ulbcode];
  const name = (ulbnm || "").toUpperCase().replace(/\s+/g, " ").trim()
    .replace(/\s*[(].*$|_[A-Z]+$/, "")
    .replace(/^(?:CITY )?MUNI?CIPAL (?:CORPORATION OF |COUNCIL |COMMITTEE )?/, "")
    .replace(/^(?:CITY CORPORATION|NAGAR (?:PALIKA PARISHAD|PANCHAYAT|PANCHYAT|PANCHAT|NIGAM|PALIKA)|NPP|NP|MC|NAC) /, "")
    .replace(/ (?:MUNI?CIPAL |MUNICIPLE )?(?:CORPORATIONL?|CORPORTION|CORORATION|CORP\.|COUNCIL|COUCIL|COUNCLI|BOARD)$/, "")
    .replace(/ (?:MUNI?CIPAL|MUNICIPALITY|NAGARPALIKA|NAG[AE]RA?PANCHA?YAT|NAGAR (?:PARISHAD|PANCHAYAT|PALIKA|NIGAM))$/, "")
    .replace(/ (?:M\.CORP|N\.A\.C|N\.P\.|NAC|TP|NP|NPP|MC|MB|TOWN|[A-Z])$/, "")
    .trim();
  return aliases[name] ?? name.toLowerCase().replace(/\b[a-z]/g, letter => letter.toUpperCase());
}

// The app stores hundredths of a degree. Intersect each latitude in that
// grid with every ring, then fill alternating spans, skipping polygon holes.
function gridPoints(rings, visit) {
  const lines = new Map();
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const [x1, y1] = ring[i - 1];
      const [x2, y2] = ring[i];
      for (let y = Math.ceil(Math.min(y1, y2) * 100); y < Math.max(y1, y2) * 100; y++) {
        const longitude = x1 + (x2 - x1) * (y / 100 - y1) / (y2 - y1);
        if (!lines.has(y)) lines.set(y, []);
        lines.get(y).push(longitude * 100);
      }
    }
  }
  for (const [y, crossings] of lines) {
    crossings.sort((a, b) => a - b);
    if (crossings.length % 2) throw new Error("Invalid polygon");
    for (let i = 0; i < crossings.length; i += 2) {
      for (let x = Math.ceil(crossings[i]); x < crossings[i + 1]; x++) {
        visit((y / 100).toFixed(2) + "," + (x / 100).toFixed(2));
      }
    }
  }
}

const { features } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const points = new Map();
for (const { geometry, properties } of features) {
  const city = cityName(properties);
  const state = states[properties.stcode];
  const label = city && state ? [city, state].join("|") : null;
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  for (const polygon of polygons) {
    gridPoints(polygon, key => {
      // Omit overlapping places instead of choosing one arbitrarily.
      points.set(key, points.has(key) && points.get(key) !== label ? null : label);
    });
  }
}

const cities = new Map();
for (const [key, label] of points) {
  if (!label) continue;
  if (!cities.has(label)) cities.set(label, []);
  cities.get(label).push(key);
}
const lines = [...cities.keys()].sort().map(label => JSON.stringify([...label.split("|"), cities.get(label).sort()]));
if (!lines.length) throw new Error("No matching municipal boundaries");
writeFileSync(new URL("../src/modules/admin/security-logs/indiaCities.json", import.meta.url), "[\n" + lines.join(",\n") + "\n]\n");
