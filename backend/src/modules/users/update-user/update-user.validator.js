
import {
  normalizeString,
  normalizeMobile,
  isValidName,
  normalizeEmail,
  isValidEmail,
  isValidMobile,
  isValidShopname,
  isValidStateOrCity,
  isValidAddress,
  isValidPincode,
} from "../../../utils/validationHelper.js";
import ApiError from "../../../utils/ApiError.js";
import httpStatus from "../../../utils/httpStatus.js";

const ALLOWED_FIELDS = new Set([
  "name",
  "email",
  "mobile",
  "shopname",
  "address",
  "state",
  "city",
  "pincode",
]);

function validateUpdateUser(req, res, next) {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return next(new ApiError(400, "Request body must be a JSON object", [], "VALIDATION_ERROR"));
  }

  const errors = [];
  const fields = Object.keys(body);
  const validatedBody = {};
  const invalidFields = fields.filter(field => !ALLOWED_FIELDS.has(field));

  if (invalidFields.length) errors.push(`Fields cannot be updated: ${invalidFields.join(", ")}`);
  if (!fields.length) errors.push("At least one field must be provided");

  if (body.name !== undefined) {
    if (!isValidName(body.name)) errors.push("Name must contain 2 to 100 letters and spaces");
    else validatedBody.name = normalizeString(body.name);
  }

  if (body.email !== undefined) {
    if (typeof body.email !== "string" || !body.email.trim()) errors.push("Email cannot be empty");
    else if (body.email.trim().length > 254) errors.push("Email cannot exceed 254 characters");
    else if (!isValidEmail(body.email)) errors.push("Invalid email format");
    else validatedBody.email = normalizeEmail(body.email);
  }

  if (body.mobile !== undefined) {
    if (!["string", "number"].includes(typeof body.mobile) || !isValidMobile(body.mobile)) {
      errors.push("Invalid mobile number format");
    } else validatedBody.mobile = normalizeMobile(body.mobile);
  }

  if (body.shopname !== undefined) {
    if (!isValidShopname(body.shopname)) errors.push("Shop name must be a string of at most 150 characters");
    else validatedBody.shopname = normalizeString(body.shopname) || null;
  }

  if (body.address !== undefined) {
    if (!isValidAddress(body.address)) errors.push("Address must be a string of at most 255 characters");
    else validatedBody.address = normalizeString(body.address) || null;
  }

  for (const field of ["state", "city"]) {
    if (body[field] === undefined) continue;
    if (!isValidStateOrCity(body[field])) errors.push(`${field} must be a string of at most 100 characters`);
    else validatedBody[field] = normalizeString(body[field]) || null;
  }

  if (body.pincode !== undefined) {
    const pincode = body.pincode === null ? "" : String(body.pincode).trim();
    if ((body.pincode !== null && !["string", "number"].includes(typeof body.pincode)) ||
        (body.pincode !== null && body.pincode !== "" && !isValidPincode(pincode))) {
      errors.push("Pincode must be a valid 6-digit postal code");
    } else validatedBody.pincode = pincode || null;
  }

  if (errors.length) {
    return next(new ApiError(httpStatus.BAD_REQUEST, errors.join(", "), errors, "VALIDATION_ERROR"));
  }

  req.validatedBody = validatedBody;
  return next();
}

function validateAccountStatus(req, res, next) {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).length !== 1 || !["active", "inactive"].includes(body.status)) {
    return next(new ApiError(400, "Only status (active or inactive) is accepted", [], "VALIDATION_ERROR"));
  }
  req.validatedBody = { status: body.status };
  return next();
}

export { validateUpdateUser, validateAccountStatus };
export default { validateUpdateUser };
