import ApiError from "../../utils/ApiError.js";
import httpStatus from "../../utils/httpStatus.js";

export function serviceUnavailable() {
  return new ApiError(
    httpStatus.SERVICE_UNAVAILABLE,
    "KYC service is temporarily unavailable",
    [],
    "SERVICE_UNAVAILABLE",
  );
}
