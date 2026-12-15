const MAX_ID = "18446744073709551615";

export function schemeQueryId(value) {
  return typeof value === "string" &&
    /^[1-9]\d{0,19}$/.test(value) &&
    (value.length < MAX_ID.length || value <= MAX_ID)
    ? value
    : null;
}
