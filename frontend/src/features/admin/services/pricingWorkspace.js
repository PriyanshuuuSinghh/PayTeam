export const emptySlab = () => ({ upTo: "", type: "flat", value: "" });

export function newRule(type) {
  if (type === "slab") return { type, slabs: [emptySlab(), emptySlab()] };
  return type === "flat" || type === "percentage" ? { type, value: "" } : { type };
}

export function pricingPayload(rule) {
  const { minimum, maximum, ...fields } = rule;
  return { ...fields, ...(minimum ? { minimum } : {}), ...(maximum ? { maximum } : {}),
    ...(rule.type === "slab" ? { slabs: rule.slabs.map((slab, index) => ({
      ...slab, upTo: index === rule.slabs.length - 1 ? null : slab.upTo,
    })) } : {}) };
}

const rate = ({ type, value }) => type === "flat" ? `₹${value}` : `${value}%`;

export function describePricing(rule) {
  if (!rule?.type) return "Not configured";
  if (rule.type === "disabled") return "None";
  const terms = rule.type === "slab" ? rule.slabs.map((slab, index) => {
    const lower = index ? `above ₹${rule.slabs[index - 1].upTo}` : "from ₹0";
    const upper = slab.upTo === null ? "" : ` to ₹${slab.upTo}`;
    return `${lower}${upper}: ${rate(slab)}`;
  }).join(" · ") : rate(rule);
  return [terms, rule.minimum && `Min ₹${rule.minimum}`, rule.maximum && `Max ₹${rule.maximum}`].filter(Boolean).join(" · ");
}
