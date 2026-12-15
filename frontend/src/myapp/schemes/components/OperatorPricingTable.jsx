import { Info } from "lucide-react";
import { newRule } from "../utils/pricingWorkspace.js";

const hasLegacyCashback = ({ pricing }) =>
  Boolean(pricing?.cashback && pricing.cashback.type !== "disabled");

function PricingFields({
  operator,
  rule,
  setRule,
  disabled,
  advanced,
  fixed = false,
}) {
  // Previously saved caps still affect the server calculation. Show them only
  // when present; this UI cleanup must not silently change existing rates.
  const savedCaps =
    rule.type && rule.type !== "disabled"
      ? [
          rule.minimum != null && rule.minimum !== ""
            ? `Min ₹${rule.minimum}`
            : null,
          rule.maximum != null && rule.maximum !== ""
            ? `Max ₹${rule.maximum}`
            : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : "";
  return (
    <>
      <td>
        <select
          aria-label={`${operator} Service Charge Type`}
          value={rule.type}
          disabled={disabled}
          onChange={(event) => setRule(newRule(event.target.value))}
        >
          <option value="" disabled>
            Not set
          </option>
          <option value="disabled">No charge</option>
          <option value="flat">Flat</option>
          {!fixed && (
            <>
              <option value="percentage">Percentage</option>
              <option value="slab">Slab</option>
            </>
          )}
        </select>
      </td>
      <td>
        <div className="scheme-charge-cell">
          {rule.type === "slab" ? (
            <button
              type="button"
              className="scheme-button scheme-button--secondary scheme-range-button"
              aria-label={`Edit service charge ranges for ${operator}`}
              disabled={disabled}
              onClick={advanced}
            >
              Edit ranges ({rule.slabs.length})
            </button>
          ) : ["flat", "percentage"].includes(rule.type) ? (
            <input
              aria-label={`${operator} Service Charge (${rule.type === "flat" ? "INR" : "%"})`}
              inputMode="decimal"
              value={rule.value}
              disabled={disabled}
              onChange={(event) =>
                setRule({ ...rule, value: event.target.value })
              }
            />
          ) : (
            <input
              aria-label={`${operator} Service Charge`}
              disabled
              value={rule.type === "disabled" ? "0" : ""}
              placeholder="Not set"
            />
          )}
          {savedCaps && (
            <small className="scheme-manager__muted scheme-saved-caps">
              {savedCaps}
            </small>
          )}
        </div>
      </td>
    </>
  );
}

function InstantChargeFields({
  operator,
  rule,
  setRule,
  disabled,
  fixed = false,
}) {
  const valueDisabled = disabled || rule.type === "disabled";
  return (
    <>
      <td>
        <select
          aria-label={`${operator} Instant Charge Type`}
          value={rule.type}
          disabled={disabled}
          onChange={(event) => setRule(newRule(event.target.value))}
        >
          <option value="disabled">No Charge</option>
          <option value="flat">Flat</option>
          {!fixed && <option value="percentage">Percentage</option>}
        </select>
      </td>
      <td>
        <input
          aria-label={`${operator} Instant Charge`}
          inputMode="decimal"
          value={rule.type === "disabled" ? "0" : rule.value}
          disabled={valueDisabled}
          placeholder={rule.type === "percentage" ? "%" : "INR"}
          onChange={(event) => setRule({ ...rule, value: event.target.value })}
        />
      </td>
    </>
  );
}

function CoinsField({ operator, value, onChange, disabled }) {
  return (
    <td>
      <input
        aria-label={`${operator} Coins value`}
        inputMode="decimal"
        value={value}
        disabled={disabled}
        aria-describedby="scheme-coins-help"
        onChange={(event) => onChange(event.target.value)}
      />
    </td>
  );
}

const COINS_HELP =
  "Coins are calculated by multiplying the payment amount by the Coins value configured for the user's scheme. For example, a Coins value of 0.5 awards 500 coins on a ₹1,000 payment.";

export default function OperatorPricingTable({
  operators,
  dmt,
  editable,
  standardPayin,
  disabled,
  editing,
  chargeFor,
  instantChargeFor,
  coinsMultiplierFor,
  change,
  save,
  onAdvanced,
}) {
  return (
    <div
      className="scheme-manager__surface scheme-table-wrap scheme-pricing-scroll"
      role="region"
      aria-label="Operator pricing"
      tabIndex={0}
    >
      <table className="scheme-table scheme-pricing-table">
        <thead>
          <tr>
            <th scope="col">Operator</th>
            <th scope="col">Service Charge Type</th>
            <th scope="col">Service Charge</th>
            <th scope="col">Instant Charge Type</th>
            <th scope="col">Instant Charge</th>
            {!dmt && (
              <th scope="col">
                Coins{" "}
                <details className="scheme-coins-help">
                  <summary aria-label="Coins information" title={COINS_HELP}>
                    <Info size={14} aria-hidden="true" />
                  </summary>
                  <span id="scheme-coins-help" role="tooltip">
                    {COINS_HELP}
                  </span>
                </details>
              </th>
            )}
            <th scope="col">Action</th>
          </tr>
        </thead>
        <tbody>
          {operators.map((operator) => {
            const charge = chargeFor(operator);
            const instantCharge = instantChargeFor(operator);
            const canEdit =
              editable && operator.configurable && !hasLegacyCashback(operator);
            return (
              <tr key={operator.id} id={`operator-${operator.id}`}>
                <th scope="row">
                  {operator.name}
                  {operator.pricingBasis && (
                    <small className="scheme-manager__muted block">
                      {operator.pricingBasis}
                    </small>
                  )}
                  {!operator.approved && !standardPayin && (
                    <small className="scheme-manager__muted block">
                      Unavailable to customers
                    </small>
                  )}
                </th>
                <PricingFields
                  operator={operator.name}
                  rule={charge}
                  fixed={dmt}
                  setRule={(rule) => change(operator, "charge", rule)}
                  disabled={!canEdit || disabled}
                  advanced={() => onAdvanced(operator.id)}
                />
                {operator.code === "DMT_ACCOUNT_VERIFY" ? (
                  <td colSpan={2}>Not applicable</td>
                ) : (
                  <InstantChargeFields
                    operator={operator.name}
                    rule={instantCharge}
                    fixed={dmt}
                    setRule={(rule) => change(operator, "instantCharge", rule)}
                    disabled={!canEdit || disabled}
                  />
                )}
                {!dmt && (
                  <CoinsField
                    operator={operator.name}
                    value={coinsMultiplierFor(operator)}
                    disabled={!canEdit || disabled}
                    onChange={(value) =>
                      change(operator, "coinsMultiplier", value)
                    }
                  />
                )}
                <td>
                  {editable && (
                    <button
                      type="button"
                      className="scheme-button scheme-button--primary"
                      aria-label={`Submit ${operator.name}`}
                      disabled={
                        !canEdit || disabled || !editing?.rows[operator.id]
                      }
                      onClick={() => save({ operatorId: operator.id })}
                    >
                      Submit
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!operators.length && (
        <p className="scheme-empty" role="status">
          This service has no linked operators.
        </p>
      )}
    </div>
  );
}
