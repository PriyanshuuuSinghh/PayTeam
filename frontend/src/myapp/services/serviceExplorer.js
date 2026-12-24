import { customerServiceCatalog, serviceTileId, directoryServiceStatus } from "./customerServiceCatalog.js";

export function serviceFromHash(hash) {
  try {
    const target = decodeURIComponent(hash.slice(1));
    return customerServiceCatalog.find(service => serviceTileId(service) === target) ?? null;
  } catch {
    return null;
  }
}

export function selectExplorerService(services, preferredKey, context) {
  return services.find(service => service.key === preferredKey)
    ?? services.find(service => directoryServiceStatus(service, context) === "available")
    ?? services.find(service => directoryServiceStatus(service, context) === "shortcut")
    ?? services[0]
    ?? null;
}

export const serviceDetails = {
  addMoney: {
    description: "Add funds to your PayTeam wallet.",
    action: "Add Money",
    heading: "Charges & limits",
    rows: [
      ["Service charges", "Based on your assigned scheme and selected payment method"],
      ["Rewards", "Shown in your payment review when applicable"],
      ["Payment methods", "Choose from the gateways and methods available to your account"],
    ],
    note: "Review the exact charges and wallet credit before confirming your payment.",
  },
  payout: {
    description: "Transfer funds to a bank account.",
    action: "Bank Transfer",
    heading: "Transfer requirements",
    rows: [
      ["Bank account", "Select or add a beneficiary and complete bank verification"],
      ["Transfer options", "Displayed for the selected beneficiary"],
      ["Charges & limits", "Review the amount, mode and applicable charges before paying"],
      ["Funding", "Available and eligible main-wallet funds"],
    ],
    note: "You will review the final transfer details before authorizing payment.",
  },
  bbps: {
    description: "Pay your credit card bill through BBPS.",
    action: "Pay Credit Card Bill",
    heading: "Payment requirements",
    rows: [
      ["Credit card issuer", "Select an issuer and fetch the bill"],
      ["Charges & limits", "Calculated for the fetched bill and selected payment amount"],
      ["Rewards", "Shown in your payment review when applicable"],
      ["Payment source", "Main wallet"],
    ],
    note: "Review the bill details and total payable before confirming payment.",
  },
  Wallet: {
    description: "Review your balances and recorded wallet movements.",
    action: "View Wallet",
    heading: "Wallet information",
    rows: [
      ["Main wallet", "Your available wallet balance"],
      ["Settlement wallet", "Funds awaiting verified release"],
      ["Wallet statement", "Posted credits, debits and balance movements"],
      ["Coins", "Lifetime coins credited"],
    ],
  },
};

export const unavailableDescriptions = {
  "Mobile recharge": "Recharge a mobile number.",
  DTH: "Recharge a DTH subscription.",
  Electricity: "Pay electricity bills.",
  Water: "Pay water bills.",
  Broadband: "Pay broadband bills.",
  FASTag: "Recharge a FASTag account.",
};

export const statusMessages = {
  unavailable: "This service is not available for your account at present.",
  checking: "Checking service availability.",
  error: "Service availability could not be confirmed. Try refreshing.",
  kyc: "Complete financial KYC to use this service.",
};
