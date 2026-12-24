import { readFileSync } from "node:fs";
import ApiError from "../../../../utils/ApiError.js";
import { invalid } from "../../payment.errors.js";

const usableIfsc = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const validId = /^[A-Za-z0-9._-]{1,64}$/;
export const cataloguePath = new URL(
  "../../../../../database/reference/dmt-banks.v1.json",
  import.meta.url,
);

function sourceId(id) {
  if (
    (typeof id !== "string" && !(Number.isSafeInteger(id) && id >= 0)) ||
    !validId.test(String(id))
  ) {
    throw new Error("Invalid bank source ID");
  }
  return String(id);
}

function sourceStatus(value) {
  const status = typeof value === "string" ? value.trim().toLowerCase() : value;
  if ([1, "1", true, "active"].includes(status)) return true;
  if ([0, "0", false, "inactive"].includes(status)) return false;
  throw new Error("Invalid bank source status");
}

export function importBankCatalogue(source) {
  if (!Array.isArray(source) || !source.length)
    throw new Error("Expected a nonempty array of bank records");
  const ids = new Set();
  const counts = {
    source: source.length,
    selectable: 0,
    inactive: 0,
    unusableIfsc: 0,
  };
  const banks = [];
  for (const row of source) {
    const id = sourceId(row?.id);
    if (ids.has(id)) throw new Error(`Duplicate bank source ID ${id}`);
    ids.add(id);
    const name =
      typeof row.name === "string" ? row.name.normalize("NFKC").trim() : "";
    if (
      !name ||
      name.length > 160 ||
      /\p{C}/u.test(name) ||
      typeof row.ifsc !== "string"
    ) {
      throw new Error(`Invalid bank name or IFSC field for source ID ${id}`);
    }
    const ifsc = row.ifsc.trim().toUpperCase();
    if (!sourceStatus(row.status)) counts.inactive++;
    else if (!usableIfsc.test(ifsc)) counts.unusableIfsc++;
    else banks.push({ id, name, ifsc });
  }
  banks.sort(
    (a, b) =>
      a.name.localeCompare(b.name, "en-IN") || a.id.localeCompare(b.id, "en"),
  );
  counts.selectable = banks.length;
  return { schemaVersion: 1, counts, banks };
}

function boundedInteger(value, fallback, min, max) {
  if (value === undefined) return fallback;
  if (
    typeof value !== "string" ||
    !/^\d{1,6}$/.test(value) ||
    Number(value) < min ||
    Number(value) > max
  ) {
    throw invalid("Invalid bank catalogue pagination");
  }
  return Number(value);
}

export function createBankCatalogue(snapshot) {
  if (snapshot?.schemaVersion !== 1 || !Array.isArray(snapshot.banks))
    throw new Error("Invalid bank catalogue snapshot");
  const banks = snapshot.banks.length
    ? importBankCatalogue(
        snapshot.banks.map((bank) => ({ ...bank, status: 1 })),
      ).banks
    : [];
  if (banks.length !== snapshot.banks.length)
    throw new Error("Snapshot contains an unusable bank");
  const byId = new Map(banks.map((bank) => [bank.id, bank]));
  return {
    list(query) {
      const q = query.q ?? "";
      if (
        Object.keys(query).some(
          (key) => !["q", "limit", "offset"].includes(key),
        ) ||
        typeof q !== "string" ||
        q.length > 80
      ) {
        throw invalid("Invalid bank catalogue search");
      }
      const term = q.normalize("NFKC").trim().toLowerCase();
      const limit = boundedInteger(query.limit, 20, 1, 50);
      const offset = boundedInteger(query.offset, 0, 0, 100000);
      const matches = banks.filter(
        (bank) =>
          bank.name.toLowerCase().includes(term) ||
          bank.ifsc.toLowerCase().includes(term),
      );
      return {
        items: matches.slice(offset, offset + limit),
        limit,
        offset,
        total: matches.length,
      };
    },
    requireBank(id) {
      const bank = typeof id === "string" && byId.get(id);
      if (!bank)
        throw new ApiError(
          400,
          "Choose an available bank",
          [],
          "DMT_BANK_UNAVAILABLE",
        );
      return bank;
    },
  };
}

let loadedCatalogue;
export function getBankCatalogue() {
  if (!loadedCatalogue) {
    try {
      loadedCatalogue = createBankCatalogue(
        JSON.parse(readFileSync(cataloguePath, "utf8")),
      );
    } catch {
      throw new ApiError(
        503,
        "Bank catalogue is unavailable",
        [],
        "DMT_BANK_CATALOGUE_UNAVAILABLE",
      );
    }
  }
  return loadedCatalogue;
}
