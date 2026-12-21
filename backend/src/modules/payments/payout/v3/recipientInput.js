import ApiError from "../../../../utils/ApiError.js";

function invalid() {
  throw new ApiError(400, "Invalid recipient details", [], "INVALID_RECIPIENT");
}

export function recipientInput(body, registering = false) {
  const fields = registering ? ["recipientNumber", "fullName"] : ["recipientNumber"];
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some(key => !fields.includes(key))) invalid();

  const { recipientNumber, fullName } = body;
  if (typeof recipientNumber !== "string" || !/^[0-9]{10,15}$/.test(recipientNumber)) invalid();
  if (!registering) return { recipientNumber };
  if (typeof fullName !== "string" || !fullName.trim() ||
      /\p{Cc}/u.test(fullName) || Array.from(fullName.trim()).length > 255) invalid();
  return { recipientNumber, fullName: fullName.trim() };
}

export function recipientId(value) {
  if (typeof value !== "string" || !/^[1-9]\d{0,19}$/.test(value) ||
      BigInt(value) > 18446744073709551615n) invalid();
  return value;
}
