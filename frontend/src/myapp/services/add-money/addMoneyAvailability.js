/**
 * Add Money remains fail-closed in the browser.
 *
 * Verified backend state (2026-11-30):
 * - `backend/src/app.js` does not register the customer payment router.
 * - `GET /api/payments/:requestId` and `POST /api/payments/add-money` are not reachable.
 * - All nine gateways are seeded disabled with unconfirmed callback authentication.
 *
 * This helper only interprets the mounted KYC status endpoint. It never marks a
 * payment as available, pending, or successful.
 */

const unavailable = (reason, title, message, showKycLink = false) =>
  Object.freeze({ available: false, reason, title, message, showKycLink });

export const ADD_MONEY_CAPABILITY_UNAVAILABLE = Object.freeze({
  available: false,
  reason: "CAPABILITY_DISABLED",
});

/**
 * Resolve the customer-facing Add Money state from a confirmed KYC status.
 * Every result is unavailable because no customer payment endpoint is mounted.
 */
export function resolveAddMoneyAvailability(kycStatus) {
  switch (kycStatus) {
    case "approved":
      return unavailable(
        "CAPABILITY_DISABLED",
        "Add Money is not enabled yet.",
        "Your identity is verified, but PayTeam has not enabled customer payments. No money will be moved.",
      );
    case "loading":
    case "error":
      return unavailable(
        "VERIFICATION_UNCONFIRMED",
        "Verification status unconfirmed.",
        "Payments remain unavailable until your verification status can be confirmed. Please retry or check your connection.",
      );
    case "submitted":
    case "under_review":
      return unavailable(
        "KYC_UNDER_REVIEW",
        "Verification is under review.",
        "Payment services require an approved verification and an enabled payment capability.",
        true,
      );
    case "rejected":
      return unavailable(
        "KYC_REJECTED",
        "Verification needs attention.",
        "Review your verification application before payment services can be considered.",
        true,
      );
    default:
      return unavailable(
        "KYC_INCOMPLETE",
        "Verification required.",
        "Complete identity verification before payment services can be considered.",
        true,
      );
  }
}
