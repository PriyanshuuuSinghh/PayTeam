import { csvCell } from "../../../utils/csv.js";

const keys = [
  "id",
  "name",
  "email",
  "mobile",
  "role_name",
  "shopname",
  "city",
  "state",
  "status",
];
const headers = [
  "ID",
  "Name",
  "Email",
  "Mobile",
  "Role",
  "Shop Name",
  "City",
  "State",
  "Status",
];

export function customerDirectoryCsv(rows) {
  return "\uFEFF" + [headers.join(","), ...rows.map((row) => keys.map((key) => csvCell(row[key])).join(","))].join("\r\n");
}
