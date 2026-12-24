import { Router } from "express";
import pool from "../../config/db.js";
import { requireCurrentUser } from "../../middlewares/auth.middleware.js";
import ApiError from "../../utils/ApiError.js";
import asyncHandler from "../../utils/asyncHandler.js";
import { getClientIp } from "../../utils/clientIp.js";
import { deviceDetails } from "../admin/security-logs/securityLogs.utils.js";

const pageSize = 10;
const scope = "user_id = ? AND event_type = 'login' AND event_stage = 'outcome'";

export function readPage(query) {
  const page = query.page ?? "1";
  if (Object.keys(query).some(key => key !== "page") ||
      typeof page !== "string" || !/^[1-9]\d{0,5}$/.test(page)) {
    throw new ApiError(400, "Invalid login history pagination");
  }
  return Number(page);
}

export async function listOwnLoginHistory(userId, page, db = pool) {
  const [[{ total }]] = await db.execute(
    `SELECT COUNT(*) AS total FROM login_logs WHERE ${scope}`, [userId],
  );
  const count = Number(total);
  const pageCount = Math.max(1, Math.ceil(count / pageSize));
  const currentPage = Math.min(page, pageCount);
  const [rows] = await db.execute(
    `SELECT CAST(id AS CHAR) AS id, DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS createdAt,
       device_type AS deviceType, browser, operating_system AS operatingSystem, ip_address AS ipAddress, status
     FROM login_logs WHERE ${scope}
     ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    [userId, pageSize, (currentPage - 1) * pageSize],
  );
  return { rows, total: count, page: currentPage, pageCount, pageSize };
}

export function officialLegalUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

const router = Router();

// The verified account, never the query string, owns each read.
router.use(requireCurrentUser, (req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (Number(req.currentUserProfile?.role_id) !== 2) {
    return next(new ApiError(403, "Customer access required"));
  }
  next();
});

router.get("/login-history", asyncHandler(async (req, res) => {
  const data = await listOwnLoginHistory(req.user.id, readPage(req.query));
  res.json({ success: true, data });
}));

router.get("/current-session", (req, res) => {
  res.json({
    success: true,
    data: { ...deviceDetails(req.get("user-agent")), ipAddress: getClientIp(req) },
  });
});

router.get("/legal", (req, res) => {
  res.json({
    success: true,
    data: {
      privacyUrl: officialLegalUrl(process.env.PAYTEAM_PRIVACY_POLICY_URL),
      termsUrl: officialLegalUrl(process.env.PAYTEAM_TERMS_URL),
    },
  });
});

export default router;
