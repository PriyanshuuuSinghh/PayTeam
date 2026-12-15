import { applicableDisplayModes } from "./publishedRates.js";

function formatRate(rule) {
  if (!rule || rule.type === "disabled") return "None";
  const rate = (value) =>
    String(value)
      .replace(/(\.\d*?[1-9])0+$/, "$1")
      .replace(/\.0+$/, "");
  const amount = (item) =>
    item.type === "percentage" ? rate(item.value) + "%" : "₹" + item.value;
  const base =
    rule.type === "slab"
      ? rule.slabs
          .map(
            (item) =>
              (item.upTo == null ? "Above last slab" : "Up to ₹" + item.upTo) +
              ": " +
              amount(item),
          )
          .join("; ")
      : amount(rule);
  return (
    base +
    (rule.minimum != null ? " · min ₹" + rule.minimum : "") +
    (rule.maximum != null ? " · max ₹" + rule.maximum : "")
  );
}
// Decorative placeholders only: no names, rates or actionable payment controls.
export function GatewaySkeletonCards() {
  return (
    <>
      <span className="ptg-sr" role="status">
        Checking payment gateway availability and published charges.
      </span>
      <div className="pt-pay-card-grid pt-pay-skeleton-grid" aria-hidden="true">
        {Array.from({ length: 3 }, (_, index) => (
          <article
            key={index}
            className="pt-pay-gateway-card pt-pay-skeleton-card"
          >
            <div className="pt-pay-gateway-select">
              <span className="pt-pay-placeholder pt-pay-skeleton-icon" />
              <span className="pt-pay-card-name">
                <span className="pt-pay-placeholder pt-pay-skeleton-title" />
                <span className="pt-pay-skeleton-chips">
                  <span className="pt-pay-placeholder" />
                  <span className="pt-pay-placeholder" />
                </span>
              </span>
            </div>
            <div className="pt-pay-card-rates">
              <span className="pt-pay-placeholder pt-pay-skeleton-subtitle" />
              <div className="pt-pay-operator-table">
                <table>
                  <thead>
                    <tr>
                      {Array.from({ length: 4 }, (_, cell) => (
                        <th key={cell}>
                          <span className="pt-pay-placeholder" />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {Array.from({ length: 5 }, (_, row) => (
                      <tr key={row}>
                        {Array.from({ length: 4 }, (_, cell) => (
                          <td key={cell}>
                            <span className="pt-pay-placeholder" />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="pt-pay-placeholder pt-pay-skeleton-cta" />
          </article>
        ))}
      </div>
    </>
  );
}

export function GatewayRates({ gateway }) {
  const modes = applicableDisplayModes(gateway);
  if (!modes.length)
    return (
      <p className="pt-pay-muted">
        Applicable charges are shown in the payment review.
      </p>
    );
  const t1 = modes.find((mode) => mode.settlementType === "T_PLUS_1");
  const instant = modes.find((mode) => mode.settlementType === "INSTANT");
  const operators = new Map();
  for (const mode of modes) {
    for (const method of mode.methods)
      operators.set(method.operator.code, method.operator);
  }
  const find = (mode, code) =>
    mode?.methods.find((method) => method.operator.code === code);
  const coins = (method) =>
    method?.coinsMultiplier == null
      ? "—"
      : `${String(method.coinsMultiplier)
          .replace(/(\.\d*?[1-9])0+$/, "$1")
          .replace(/\.0+$/, "")}×`;
  const combined = (first, second) =>
    first === second ? first : `T+1: ${first} / Instant: ${second}`;
  return (
    <div className="pt-pay-operator-table">
      <table aria-label={`${gateway.name} published charges`}>
        <thead>
          <tr>
            <th scope="col">Operator</th>
            <th scope="col">Service charge</th>
            <th scope="col">Instant charge</th>
            <th scope="col">Coins</th>
          </tr>
        </thead>
        <tbody>
          {[...operators.values()].map((operator) => {
            const standard = find(t1, operator.code);
            const fast = find(instant, operator.code);
            return (
              <tr key={operator.code}>
                <th scope="row">{operator.name}</th>
                <td>
                  {combined(
                    standard ? formatRate(standard.charge) : "—",
                    fast ? formatRate(fast.charge) : "—",
                  )}
                </td>
                <td>{fast ? formatRate(fast.instantCharge) : "—"}</td>
                <td>{combined(coins(standard), coins(fast))}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
