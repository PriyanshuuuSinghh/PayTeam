import ApiError from "../../utils/ApiError.js";

const MAX_ID = 18446744073709551615n;

function parseId(value, label) {
  if (
    typeof value !== "string" ||
    !/^[1-9]\d{0,19}$/.test(value) ||
    BigInt(value) > MAX_ID
  ) {
    throw new ApiError(400, `Invalid ${label} identifier`);
  }
  return value;
}

function parsePagination(query) {
  const { limit = "50", offset = "0" } = query;
  if (
    Object.keys(query).some((key) => !["limit", "offset"].includes(key)) ||
    typeof limit !== "string" ||
    !/^[1-9]\d{0,2}$/.test(limit) ||
    Number(limit) > 100 ||
    typeof offset !== "string" ||
    !/^(0|[1-9]\d{0,5})$/.test(offset) ||
    Number(offset) > 100000
  ) {
    throw new ApiError(400, "Invalid pagination parameters");
  }
  return { limit: Number(limit), offset: Number(offset) };
}

function parseSchemeListQuery(query) {
  const { search = "", status = "all", ...paginationQuery } = query;
  if (
    Object.keys(paginationQuery).some(
      (key) => !["limit", "offset"].includes(key),
    ) ||
    typeof search !== "string" ||
    [...search.trim()].length > 150 ||
    !["all", "active", "inactive"].includes(status)
  ) {
    throw new ApiError(400, "Invalid scheme filters");
  }
  return { ...parsePagination(paginationQuery), search: search.trim(), status };
}

function parseServiceOptions(query) {
  const { view, search = "", ...page } = query;
  if (
    (view !== undefined && view !== "catalogue") ||
    typeof search !== "string" ||
    [...search.trim()].length > 80
  ) {
    throw new ApiError(400, "Invalid service catalogue filters");
  }
  return {
    ...parsePagination(page),
    search: search.trim(),
    catalogue: view === "catalogue",
  };
}

function requireFields(body, allowed) {
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    !Object.keys(body).length ||
    Object.keys(body).some((key) => !allowed.includes(key))
  ) {
    throw new ApiError(400, "Invalid scheme fields");
  }
}

function parseMetadata(body) {
  const metadata = {};
  if (Object.hasOwn(body, "name")) {
    const name =
      typeof body.name === "string" ? body.name.trim().normalize("NFC") : "";
    if (
      !/[^\s\p{Cf}]/u.test(name) ||
      /[\p{Cc}\p{Cs}]/u.test(name) ||
      [...name].length > 150
    ) {
      throw metadataError(
        "name",
        "Enter a scheme name of 1 to 150 characters without control characters.",
      );
    }
    metadata.name = name;
  }
  if (Object.hasOwn(body, "description")) {
    if (
      body.description !== null &&
      (typeof body.description !== "string" ||
        /[\p{Cs}\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u.test(
          body.description,
        ) ||
        [...body.description.trim()].length > 500)
    ) {
      throw metadataError(
        "description",
        "Enter a description of up to 500 characters.",
      );
    }
    metadata.description = body.description?.trim() || null;
  }
  return metadata;
}

function metadataError(field, message) {
  return new ApiError(400, message, [{ field, message }]);
}

function parseCreate(body) {
  requireFields(body, ["code", "name", "description"]);
  if (
    Object.hasOwn(body, "code") &&
    (typeof body.code !== "string" ||
      !/^[A-Z][A-Z0-9_-]{0,39}$/.test(body.code) ||
      body.code.startsWith("LEGACY-"))
  ) {
    throw new ApiError(
      400,
      "Enter a valid uppercase scheme code outside the LEGACY- namespace",
    );
  }
  const metadata = parseMetadata(body);
  if (!metadata.name) throw metadataError("name", "Scheme name is required.");
  return {
    code: body.code,
    name: metadata.name,
    description: metadata.description ?? null,
  };
}

function parseUpdate(body) {
  requireFields(body, ["name", "description"]);
  return parseMetadata(body);
}

function parseConfiguration(body) {
  requireFields(body, ["status"]);
  if (body.status !== 0 && body.status !== 1)
    throw new ApiError(400, "Status must be 0 or 1");
  return body.status;
}

function validateEmptyAction(body) {
  if (
    body !== undefined &&
    (!body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).length)
  ) {
    throw new ApiError(400, "This action does not accept fields");
  }
}

function parseAssignment(body, customerId) {
  requireFields(
    body,
    customerId === undefined ? ["schemeId", "customerIds"] : ["schemeId"],
  );
  const schemeId = parseId(body.schemeId, "scheme");
  const rawIds = customerId === undefined ? body.customerIds : [customerId];
  if (!Array.isArray(rawIds) || rawIds.length < 1 || rawIds.length > 100) {
    throw new ApiError(400, "Select between 1 and 100 customers");
  }
  const customerIds = rawIds.map((id) => parseId(id, "customer"));
  if (new Set(customerIds).size !== customerIds.length)
    throw new ApiError(400, "Customer identifiers must be unique");
  return { schemeId, customerIds };
}

export {
  parseId,
  parsePagination,
  parseSchemeListQuery,
  parseServiceOptions,
  parseCreate,
  parseUpdate,
  parseConfiguration,
  validateEmptyAction,
  parseAssignment,
};
