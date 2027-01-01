import service from "./get-user.service.js";
import { attachDirectorySelfies } from "../../admin/kyc/adminKyc.service.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import ApiError from "../../../utils/ApiError.js";
import httpStatus from "../../../utils/httpStatus.js";

function getActorId(req) {
  const actorId = req.user?.id;

  if (!actorId) {
    throw new ApiError(
      httpStatus.UNAUTHORIZED,
      "Authentication required",
      [],
      "UNAUTHORIZED",
    );
  }

  return Number(actorId);
}



const getUsers = asyncHandler(async (req, res) => {
  const actorId = getActorId(req);
  const { kyc_status, kycStatus, search, roleId, limit, page, pageSize, status, customers, from, to, includeSelfies } = req.query || {};

  const result = await service.getUsers(actorId, {
    kycStatus: kyc_status || kycStatus,
    search,
    roleId,
    limit,
    page,
    pageSize,
    status,
    customers,
    from,
    to,
  });

  // getUsers has already checked active administrator access for this mode.
  // Sign after the cache read, so temporary private URLs never enter Redis.
  const includePhotos = customers === "directory" && includeSelfies === "1" &&
    !Array.isArray(result) && result.pagination;
  if (includePhotos) res.set("Cache-Control", "no-store");
  const data = includePhotos ? await attachDirectorySelfies(result) : result;
  const items = Array.isArray(data) ? data : data.items;
  const message = items.length ? "Users fetched successfully" : "No users found";

  return res.status(httpStatus.OK).json(
    new ApiResponse(httpStatus.OK, data, message),
  );
});



const getUserById = asyncHandler(async (req, res) => {
  const user = await service.getUserById(req.params.id);

  return res.status(httpStatus.OK).json(
    new ApiResponse(httpStatus.OK, user, "User details fetched successfully")
  );
});

export { getUsers, getUserById };
export default { getUsers, getUserById };
