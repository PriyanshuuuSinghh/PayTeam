import {
  gatewayCodes,
  getPayinGateway,
} from "../payments/payin/payinGateways.js";
import { getServiceDefinition } from "../schemes/serviceCatalogue.js";
import { BBPS_SERVICE_CODE } from "../payments/credit-card-bill-2/bbpsPricing.js";
import { DMT } from "./transferPricing.js";

export const directServices = Object.freeze([DMT, BBPS_SERVICE_CODE]);
export const payinProfiles = Object.freeze(
  gatewayCodes.map((code) => {
    const profile = getPayinGateway(code);
    if (getServiceDefinition(profile.service)?.gateway !== code)
      throw new Error("Pay-in service registry mismatch for " + code);
    return profile;
  }),
);

export function verifiedGatewayCode(serviceCode) {
  return (
    payinProfiles.find((profile) => profile.service === serviceCode)?.code ??
    null
  );
}

// Run under the migration lock. Never change an existing switch, price or
// endpoint. Existing scheme workflows own operator preparation and activation.
export async function registerServices(connection) {
  await connection.beginTransaction();
  try {
    for (const code of [
      ...directServices,
      ...payinProfiles.map((p) => p.service),
    ]) {
      await connection.execute(
        `INSERT INTO services (code, name, status)
         SELECT ?, ?, 0 WHERE NOT EXISTS (SELECT 1 FROM services WHERE code = ?)`,
        [code, code, code],
      );
    }
    for (const { code, endpoint } of payinProfiles) {
      const [[row]] = await connection.execute(
        "SELECT endpoint_suffix AS endpoint FROM payment_gateway_configs WHERE gateway_code = ? FOR UPDATE",
        [code],
      );
      if (row) {
        if (row.endpoint !== endpoint)
          throw new Error("Gateway endpoint mismatch for " + code);
        continue;
      }
      const classification = code.split("_")[0];
      const token =
        code === "PREMIUM_PG_3"
          ? "NIXASOFT_PREMIUM_PG3_API_TOKEN"
          : "NIXASOFT_" + code + "_API_TOKEN";
      await connection.execute(
        `INSERT INTO payment_gateway_configs
         (gateway_code, classification, endpoint_suffix, credential_env_key, enabled, callback_auth_confirmed)
         VALUES (?, ?, ?, ?, 0, 0)`,
        [code, classification, endpoint, token],
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  }
}
