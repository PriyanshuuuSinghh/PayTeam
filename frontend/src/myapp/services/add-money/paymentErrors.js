export function blocksAutomaticPaymentRetry(error) {
  return [401, 403].includes(error?.response?.status) ||
    ["FINANCIAL_KYC_CONFIG_INVALID", "FINANCIAL_KYC_REQUIRED", "PG5_RECOVERY_REVIEW",
      "PG5_CONFIGURATION_REQUIRED", "PG5_POLICY_UNAVAILABLE"].includes(error?.response?.data?.code);
}

export function gatewayErrorMessage(error) {
  const status = error?.response?.status;
  const code = error?.response?.data?.code;
  if (status === 401) return "Your session has expired. Sign in again.";
  if (status === 403 || status === 503 || status === 429 ||
      ["FINANCIAL_KYC_REQUIRED", "FINANCIAL_KYC_CONFIG_INVALID", "PG5_POLICY_UNAVAILABLE",
       "PG5_CUSTOMER_INELIGIBLE", "PG5_CONFIGURATION_REQUIRED"].includes(code))
    return paymentErrorMessage(error);
  return "Could not refresh published charges. Refresh charges to try again.";
}

export function paymentErrorMessage(error) {
  const code = error?.response?.data?.code;
  if (code === "FINANCIAL_KYC_CONFIG_INVALID")
    return "Financial KYC checks are unavailable. Contact support before retrying.";
  if (code === "FINANCIAL_KYC_REQUIRED") {
    switch (error.response.data.errors?.[0]?.reason) {
      case "REVERIFICATION_REQUIRED":
        return "Your identity needs to be verified again before making a payment. Contact support.";
      case "BANK_VERIFICATION_REQUIRED":
        return "Your KYC bank account needs verification before you can transact.";
      case "AGREEMENT_REQUIRED":
        return "Your customer agreement needs review. Contact support to complete KYC.";
      default:
        return "Financial transactions require verified and approved KYC. Check your KYC status or contact support.";
    }
  }
  if (code === "PG5_CUSTOMER_INELIGIBLE")
    return "Add Money requires an active customer account, approved KYC, a wallet and an assigned scheme.";
  if (code === "PG5_RECOVERY_REVIEW")
    return "This existing payment needs a support review. Keep the payment reference and avoid paying again.";
  if (code === "PG5_POLICY_UNAVAILABLE" || code === "PG5_CONFIGURATION_REQUIRED")
    return "Payment configuration is temporarily unavailable.";
  if (code === "PG5_AMOUNT_LIMIT")
    return "Choose an amount within the permitted transaction limits.";
  if (code === "PG5_INSTANT_FUNDING_UNAVAILABLE")
    return "Instant loading is currently unavailable. Choose T+1 instead.";
  if (
    code === "PG5_METHOD_PRICING_INCOMPLETE" ||
    code === "PG5_UNIFORM_PRICING_MISMATCH"
  )
    return "Payment method pricing is temporarily unavailable.";
  if (code === "PG5_NON_ROUND_AMOUNT_REQUIRED")
    return "Choose one of the nearby payment amounts first.";
  if (code === "PG5_PREVIEW_STALE" || code === "PG5_PRICING_CHANGED")
    return "Pricing or eligibility changed. Review a fresh preview before paying.";
  if (code === "PG5_RECONCILIATION_REQUIRED") {
    const messages = {
      IP_RESTRICTION:
        "The payment gateway rejected the server IP. Contact support to check its IP allowlist.",
      AUTH_REJECTED:
        "The gateway rejected its API authentication. Contact support.",
      RETURN_URL_REJECTED:
        "The gateway rejected the configured return URL. Contact support.",
      AMOUNT_REJECTED:
        "The gateway rejected this amount. Check the allowed limits.",
      SERVICE_REJECTED: "The payment gateway rejected the service request.",
      MOBILE_REJECTED: "The gateway rejected the registered mobile number.",
      EMAIL_REJECTED: "The gateway rejected the registered email address.",
      CERT_HAS_EXPIRED:
        "The gateway has an expired TLS certificate. Contact support.",
      UNABLE_TO_VERIFY_LEAF_SIGNATURE:
        "The gateway TLS certificate could not be verified.",
      SELF_SIGNED_CERT_IN_CHAIN:
        "The gateway TLS certificate could not be verified.",
      REFERENCE_REJECTED: "The gateway rejected the payment reference.",
      TIMEOUT: "The gateway did not respond in time.",
      ETIMEDOUT: "The gateway connection timed out.",
      UND_ERR_CONNECT_TIMEOUT: "The gateway connection timed out.",
      ECONNREFUSED: "The gateway refused the network connection.",
      ECONNRESET: "The gateway connection was interrupted.",
      ENOTFOUND: "The gateway hostname could not be resolved.",
      EAI_AGAIN: "The gateway hostname could not be resolved.",
      UND_ERR_SOCKET: "The gateway connection was interrupted.",
      NON_JSON_RESPONSE: "The gateway returned an unreadable response.",
      NETWORK_OR_REDIRECT: "The gateway network connection failed.",
    };
    const reason = error.response?.data?.reason;
    const message = Object.hasOwn(messages, reason)
      ? messages[reason]
      : "The gateway could not confirm checkout creation.";
    return (
      message + " Your reference is saved. Check its status before retrying."
    );
  }
  if (code === "PG5_INITIATION_IN_PROGRESS")
    return "The provider may still be processing this request. Verify again shortly.";
  if (error?.response?.status === 429)
    return "Please wait before checking again.";
  if (error?.response?.status === 404 || error?.response?.status === 503)
    return "Payment service is currently unavailable or the order could not be confirmed.";
  if (error?.response?.status === 403)
    return "An eligible account with approved KYC is required.";
  if (error?.code === "ECONNABORTED" || error?.code === "ETIMEDOUT")
    return "The API request timed out. If a payment reference is not confirmed, recover the same attempt before paying again.";
  if (error?.code === "ERR_NETWORK")
    return "The payment API could not be reached. Check your connection and recover any saved attempt before retrying.";
  return "The request could not be confirmed. Retry the same payment attempt if one exists.";
}
