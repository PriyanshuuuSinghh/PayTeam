import { Router } from "express";
import pool from "../../../config/db.js";
import { requireActiveAdmin } from "../../../middlewares/auth.middleware.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import ApiError from "../../../utils/ApiError.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import { createSilverPg5Repository } from "./silverPg5.repository.js";
const router = Router();
const repository = createSilverPg5Repository(pool);
router.use(requireActiveAdmin);
router.use((_req,res,next)=>{res.set("Cache-Control","no-store");next();});
function fundingBody(body) {
  if(!body || typeof body!=="object" || Array.isArray(body) || Object.keys(body).length!==3 || body.confirmed!==true || typeof body.amount!=="string" || typeof body.reference!=="string") {
    throw new ApiError(400,"Confirm actual cleared funding, amount and reference");
  }
  return {amount:body.amount,reference:body.reference};
}
router.get("/instant-funding",asyncHandler(async(_req,res)=>{
  res.json(new ApiResponse(200,await repository.getInstantFunding()));
}));
// Administrative recording of already confirmed company funds, NOT a deposit or transfer API.
router.post("/instant-funding",asyncHandler(async(req,res)=>{
  res.status(201).json(new ApiResponse(201,await repository.fundInstant({actorId:req.user.id,...fundingBody(req.body)})));
}));
router.post("/:requestId/release-t1",asyncHandler(async(req,res)=>{
  res.json(new ApiResponse(200,await repository.releaseT1({actorId:req.user.id,requestId:req.params.requestId,...fundingBody(req.body)})));
}));
export default router;
