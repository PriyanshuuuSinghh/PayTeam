import { readFileSync, writeFileSync } from "node:fs";
import {
  cataloguePath,
  importBankCatalogue,
} from "../src/modules/payments/payout/beneficiaries/bankCatalogue.js";

const sourcePath = new URL(
  "./reference/dmt-banks.source.json",
  import.meta.url,
);
try {
  const source = JSON.parse(
    readFileSync(sourcePath, "utf8").replace(/^\uFEFF/, ""),
  );
  const snapshot = importBankCatalogue(source);
  if (!snapshot.counts.selectable)
    throw new Error("The source has no selectable bank records");
  writeFileSync(cataloguePath, JSON.stringify(snapshot, null, 2) + "\n");
  console.log(JSON.stringify(snapshot.counts));
} catch (error) {
  console.error(
    error.code === "ENOENT"
      ? "Place the source JSON at backend/database/reference/dmt-banks.source.json"
      : error.message,
  );
  process.exitCode = 1;
}
