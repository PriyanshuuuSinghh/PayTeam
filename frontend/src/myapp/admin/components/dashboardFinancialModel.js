import { count, formatMoney } from "../../../components/workspace/format.js";

const serviceNames = ["Add Money", "BBPS", "DMT Payouts"];
const integerText = /^\d+$/;
const decimalText = /^-?\d+\.\d{2}$/;
const isCount = (n) => Number.isSafeInteger(n) && n >= 0;
const isPaise = (s) => typeof s === "string" && integerText.test(s);
const isMoney = (s) => typeof s === "string" && decimalText.test(s);
const isRate = (n) => n === null || (Number.isFinite(n) && n >= 0 && n <= 100);
const fieldsAre = (object, keys, check) =>
  Boolean(object) && keys.every((key) => check(object[key]));
const sum = (numbers) => numbers.reduce((a, b) => a + BigInt(b), 0n);

// Fail closed on the old/incomplete financial contract. Never synthesize zero
// values for missing data or silently display an inconsistent pie chart.
export function validateDashboardSummary(data) {
  const t = data?.transactions;
  const w = data?.wallet;
  const window = data?.window;
  const invalid = () => {
    throw new Error("Invalid dashboard summary response");
  };
  if (
    !window ||
    window.timezone !== "Asia/Kolkata" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(window.date) ||
    !Number.isFinite(Date.parse(window.date + "T00:00:00Z")) ||
    !Number.isSafeInteger(window.start) ||
    !Number.isSafeInteger(window.end) ||
    window.end - window.start !== 86400 ||
    !fieldsAre(data.customers, ["total", "active"], isCount) ||
    data.customers.active > data.customers.total ||
    !fieldsAre(
      t,
      [
        "total",
        "successful",
        "failedPayments",
        "reversed",
        "refunded",
        "cancelled",
        "reconciliationRequired",
        "unresolved",
      ],
      isCount,
    ) ||
    t.currency !== "INR" ||
    !isPaise(t.volumePaise) ||
    !isRate(t.successRate) ||
    t.refunded > t.failedPayments ||
    t.reconciliationRequired > t.unresolved ||
    sum([
      t.successful,
      t.failedPayments,
      t.reversed,
      t.cancelled,
      t.unresolved,
    ]) !== BigInt(t.total) ||
    !fieldsAre(data.kyc, ["pending", "underReview"], isCount) ||
    !w ||
    w.currency !== "INR" ||
    !isCount(w.missingWalletCount) ||
    (w.totalBalance !== null && !isMoney(w.totalBalance)) ||
    w.missingWalletCount > 0 !== (w.totalBalance === null) ||
    !fieldsAre(
      w.balances,
      ["main", "pg", "qr", "settlement", "locked"],
      isMoney,
    ) ||
    !fieldsAre(w.today, ["credits", "debits", "adjustments"], isMoney) ||
    w.today.currency !== "INR" ||
    w.today.walletBalanceType !== "MAIN" ||
    !Array.isArray(t.services) ||
    t.services.length !== serviceNames.length
  )
    invalid();

  const services = serviceNames.map((name) =>
    t.services.find((service) => service?.service === name),
  );
  if (
    !services.every(
      (service) =>
        fieldsAre(
          service,
          ["total", "successful", "failed", "unresolved"],
          isCount,
        ) &&
        isPaise(service.volumePaise) &&
        isRate(service.successRate),
    )
  )
    invalid();
  const [add, bbps, dmt] = services;
  if (
    !fieldsAre(add, ["reversed", "reconciliationRequired"], isCount) ||
    !fieldsAre(bbps, ["refunded"], isCount) ||
    !fieldsAre(dmt, ["cancelled", "reconciliationRequired"], isCount) ||
    add.reconciliationRequired > add.unresolved ||
    dmt.reconciliationRequired > dmt.unresolved ||
    sum([add.successful, add.failed, add.reversed, add.unresolved]) !==
      BigInt(add.total) ||
    sum([bbps.successful, bbps.failed, bbps.refunded, bbps.unresolved]) !==
      BigInt(bbps.total) ||
    sum([dmt.successful, dmt.failed, dmt.cancelled, dmt.unresolved]) !==
      BigInt(dmt.total) ||
    sum(services.map((s) => s.total)) !== BigInt(t.total) ||
    sum(services.map((s) => s.successful)) !== BigInt(t.successful) ||
    sum(services.map((s) => s.unresolved)) !== BigInt(t.unresolved) ||
    sum([add.failed, bbps.failed, bbps.refunded, dmt.failed]) !==
      BigInt(t.failedPayments) ||
    sum([add.reconciliationRequired, dmt.reconciliationRequired]) !==
      BigInt(t.reconciliationRequired) ||
    add.reversed !== t.reversed ||
    bbps.refunded !== t.refunded ||
    dmt.cancelled !== t.cancelled ||
    sum(services.map((s) => s.volumePaise)) !== BigInt(t.volumePaise)
  )
    invalid();
  const expectedRate = (successful, unsuccessful) => {
    const resolved = successful + unsuccessful;
    return resolved > 0
      ? Number(((successful / resolved) * 100).toFixed(2))
      : null;
  };
  if (
    t.successRate !==
      expectedRate(t.successful, t.failedPayments + t.reversed) ||
    add.successRate !==
      expectedRate(add.successful, add.failed + add.reversed) ||
    bbps.successRate !==
      expectedRate(bbps.successful, bbps.failed + bbps.refunded) ||
    dmt.successRate !== expectedRate(dmt.successful, dmt.failed) ||
    w.missingWalletCount > data.customers.total ||
    (w.totalBalance !== null &&
      sum(
        ["main", "pg", "qr", "settlement"].map((key) =>
          w.balances[key].replace(".", ""),
        ),
      ) !== BigInt(w.totalBalance.replace(".", "")))
  )
    invalid();
  return { ...data, transactions: { ...t, services } };
}

export function formatDashboardPaise(value) {
  const amount = BigInt(value);
  return formatMoney(
    `${amount / 100n}.${String(amount % 100n).padStart(2, "0")}`,
  );
}

export function dashboardRatio(value, total) {
  const numerator = BigInt(value);
  const denominator = BigInt(total);
  if (denominator <= 0n || numerator < 0n) return 0;
  return Math.min(100, Number((numerator * 100000n) / denominator) / 1000);
}

export function dashboardOutcomes(t) {
  return [
    {
      key: "successful",
      label: "Successful",
      value: t.successful,
      color: "#0751b5",
    },
    {
      key: "unresolved",
      label: "Unresolved",
      value: t.unresolved,
      color: "#7dcdeb",
    },
    {
      key: "failed",
      label: "Failed payments",
      value: t.failedPayments,
      color: "#ce788d",
    },
    {
      key: "cancelled",
      label: "Cancelled",
      value: t.cancelled,
      color: "#879db4",
    },
    { key: "reversed", label: "Reversed", value: t.reversed, color: "#666cc1" },
    {
      key: "refunded",
      label: "Refunded*",
      value: t.refunded,
      color: "#b29ad8",
      subset: true,
    },
  ];
}

export function dashboardDonut(outcomes, total) {
  if (!total) return null;
  let offset = 0n;
  const items = outcomes.filter((item) => !item.subset && item.value > 0);
  return items
    .map((item, index) => {
      const start = dashboardRatio(offset, total);
      offset += BigInt(item.value);
      const end =
        index === items.length - 1 ? 100 : dashboardRatio(offset, total);
      return `${item.color}bb ${start}% ${end}%`;
    })
    .join(", ");
}

export function dashboardChart(services, mode) {
  const isVolume = mode === "volume";
  const values = services.map((s) =>
    BigInt(isVolume ? s.volumePaise : s.total),
  );
  const largest = values.reduce((a, b) => (a > b ? a : b), 0n);
  // Choose a 1/2/5 step, rounding upward; stay in integer paise throughout.
  const desired = (largest + 2n) / 3n || (isVolume ? 100n : 1n);
  const magnitude = 10n ** BigInt(desired.toString().length - 1);
  const step = [1n, 2n, 5n, 10n]
    .map((n) => n * magnitude)
    .find((n) => n >= desired);
  const maximum = !isVolume && largest <= 3n ? largest || 1n : step * 3n;
  const ticks =
    !isVolume && maximum <= 3n
      ? [maximum, 0n]
      : [maximum, (maximum * 2n) / 3n, maximum / 3n, 0n];
  const format = isVolume
    ? formatDashboardPaise
    : (value) => count.format(value);
  return {
    total: format(sum(values)),
    ticks: ticks.map((n) =>
      isVolume ? format(n).replace(/\.00$/, "") : format(n),
    ),
    bars: services.map((service, index) => ({
      name: service.service,
      percent: dashboardRatio(values[index], maximum),
      value: format(values[index]),
      empty: values[index] === 0n,
      attempts: service.total,
      unresolved: service.unresolved,
      rate: service.successRate,
    })),
  };
}

export function dashboardWalletDistribution(wallet) {
  if (wallet.totalBalance === null) return null;
  const amounts = ["main", "pg", "qr", "settlement"].map((key) =>
    BigInt(wallet.balances[key].replace(".", "")),
  );
  const total = sum(amounts);
  if (total <= 0n || amounts.some((n) => n < 0n)) return null;
  let offset = 0n;
  return amounts.map((amount, index) => {
    const start = dashboardRatio(offset, total);
    offset += amount;
    return {
      index,
      percent: dashboardRatio(amount, total),
      width: dashboardRatio(offset, total) - start,
    };
  });
}
