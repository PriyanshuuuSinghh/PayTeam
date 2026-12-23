export function formatDmtPaise(value) {
  const paise = BigInt(value);
  return `₹${(paise / 100n).toLocaleString("en-IN")}.${String(paise % 100n).padStart(2, "0")}`;
}

export function dmtReviewCharges(review) {
  const charges = [
    {
      label: "Wallet debit (entered amount)",
      value: review.enteredAmountPaise,
    },
    { label: "DMT slab charge", value: review.slabChargePaise },
  ];
  if (review.instantChargePaise && BigInt(review.instantChargePaise) > 0n) {
    charges.push({ label: "Instant charge", value: review.instantChargePaise });
  }
  charges.push({ label: "Bank receives", value: review.transferAmountPaise });
  return charges.map(({ label, value }) => ({
    label,
    amount:
      typeof value === "string" && /^\d+$/.test(value)
        ? formatDmtPaise(value)
        : "Unavailable",
  }));
}
