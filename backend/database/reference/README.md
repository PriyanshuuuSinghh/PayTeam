# DMT bank catalogue

Place the supplied JSON array at `backend/database/reference/dmt-banks.source.json`. From `backend`, run `node database/importDmtBanks.js`. Review the reported counts and the generated `database/reference/dmt-banks.v1.json`, then version the reviewed snapshot with the application. Restart the API after publishing a new snapshot.

Each source row requires a unique `id`, a bank `name`, an `ifsc` string, and a `status`. IDs are preserved as strings, including leading zeros supplied in strings. Active statuses are `1`, `"1"`, `true`, and `"active"`. The corresponding inactive forms are `0`, `"0"`, `false`, and `"inactive"`. String comparisons ignore casing and surrounding whitespace.

The importer excludes inactive rows and active rows without a usable 11-character IFSC, including `NA`. Distinct source IDs can share a bank name or IFSC. The snapshot includes only the bank ID, name, and normalized IFSC for selectable rows, plus import counts. Source timestamps are excluded. A missing or invalid snapshot makes the API return catalogue unavailable. No external bank-list API is used.
