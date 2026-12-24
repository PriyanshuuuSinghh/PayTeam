import { invalid } from "../../payment.errors.js";

export function requestBody(req, keys) {
  const value = req.body;
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(value, key))
  ) {
    throw invalid("Unexpected DMT request fields");
  }
  return value;
}
