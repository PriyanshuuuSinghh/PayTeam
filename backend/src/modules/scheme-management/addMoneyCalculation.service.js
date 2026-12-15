import ApiError from "../../utils/ApiError.js";
import { calculateAddMoney } from "./addMoneyCalculation.js";
import { parseId } from "./schemeManagement.validator.js";

function createAddMoneyCalculationService({
  repository,
  now = () => new Date(),
}) {
  async function calculate({
    customerId,
    serviceCode,
    requestedAmount,
    context = {},
  }) {
    const id = parseId(String(customerId), "customer");
    if (
      typeof serviceCode !== "string" ||
      !/^[A-Za-z][A-Za-z0-9 _-]{0,39}$/.test(serviceCode) ||
      serviceCode.trim() !== serviceCode
    ) {
      throw new ApiError(
        400,
        "Invalid Add Money service identifier",
        [],
        "SERVICE_INVALID",
      );
    }
    if (
      !context ||
      typeof context !== "object" ||
      Array.isArray(context) ||
      Object.keys(context).some((key) => key !== "gatewayCode") ||
      (context.gatewayCode !== undefined &&
        (typeof context.gatewayCode !== "string" ||
          !/^[A-Z]+_PG_[1-9]\d?$/.test(context.gatewayCode)))
    ) {
      throw new ApiError(
        400,
        "Invalid payment context",
        [],
        "PAYMENT_CONTEXT_INVALID",
      );
    }
    const calculatedAt = now();
    let configuration;
    try {
      configuration = await repository.resolveApplicableConfiguration({
        customerId: id,
        serviceCode,
        at: calculatedAt,
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(
        503,
        "Add Money pricing is temporarily unavailable",
        [],
        "ADD_MONEY_CONFIGURATION_UNAVAILABLE",
      );
    }
    return calculateAddMoney({
      configuration,
      requestedAmount,
      context,
      calculatedAt,
    });
  }
  return Object.freeze({ calculate });
}

export { createAddMoneyCalculationService };
