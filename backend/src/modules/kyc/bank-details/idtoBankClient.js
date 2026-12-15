// Shared IDTO transport. The caller applies the evidence rules for its journey.
export const hasIdtoBankSuccessEnvelope = (response) =>
  response.ok && response.result?.status === "success";

export async function requestIdtoBankVerification(
  { accountNumber, ifscCode, requestId },
  { fetchImpl = globalThis.fetch, config = process.env } = {},
) {
  const {
    IDTO_CLIENT_ID: clientId,
    IDTO_API_KEY: apiKey,
    IDTO_BASE_URL: baseUrl,
  } = config;
  if (!clientId || !apiKey || !baseUrl)
    throw new Error("IDTO bank verification is not configured");
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/v2/verify/bank_verification`;
  const response = await fetchImpl(endpoint, {
    method: "POST",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      "X-Client-ID": clientId,
      "X-API-KEY": apiKey,
      ...(requestId ? { "Idempotency-Key": requestId } : {}),
    },
    body: JSON.stringify({
      account_number: accountNumber,
      ifsc_code: ifscCode,
      ...(requestId ? { reference_id: requestId } : {}),
    }),
    signal: AbortSignal.timeout(15000),
  });
  return {
    ok: response.ok,
    status: response.status,
    result: await response.json(),
  };
}
