import { memo } from "react";
import { Link } from "react-router-dom";
import { motion, useReducedMotion } from "motion/react";
import Odometer from "../../components/common/Odometer.jsx";
import { formatMoney } from "../../components/workspace/format.js";
import WalletRibbon from "../dashboard/WalletRibbon.jsx";
import { customerPanelMotion, walletActionMotion } from "../dashboard/customerPageMotion.js";
import { paymentServices } from "../services/customerServiceCatalog.js";

function BalanceValue({ value }) {
  if (value == null) return "—";
  const formatted = formatMoney(value);
  return formatted == null ? "—" : <Odometer value={formatted} rollOnChange />;
}

// The dashboard and Wallet page render the same card and ribbon. Payment
// links remain gated by the same authoritative service eligibility flags.
export default memo(function CustomerWalletCard({ balance, settlementBalance, available, approved, loading = false }) {
  const reduced = useReducedMotion();
  const balanceReady = approved && formatMoney(balance) != null;
  // Reserve the controls before the availability response arrives. Unknown
  // eligibility must never be treated as permission to enter a payment flow.
  const actions = approved ? paymentServices.filter(({ key }) =>
    key !== "bbps" && (available?.[key] === true || available?.[key] === undefined)
  ) : [];
  return (
    <motion.section
      {...customerPanelMotion(reduced, 1)}
      className="ptg-panel ptg-wallet ptg-dashboard-wallet"
      id="wallet"
      tabIndex={-1}
      aria-busy={loading}
    >
      <WalletRibbon />
      <div className="ptg-wallet-balances">
        <div className="ptg-wallet-balance ptg-wallet-main">
          <div className="ptg-metric-label"><h2>Main Wallet Balance</h2></div>
          <strong className="ptg-wallet-value"><BalanceValue value={approved ? balance : null} /></strong>
          {(!approved || balance == null) && <p className="ptg-wallet-caption">{loading ? "Loading balance…" : "Balance unavailable"}</p>}
          {actions.length > 0 && (
            <div className="ptg-wallet-actions">
              {actions.map(({ key, icon: Icon, to }, index) => {
                const className = `ptg-add-money ptg-wallet-action-${key}`;
                const content = <><Icon aria-hidden="true" /> {key === "addMoney" ? "Add Money" : "Payout"}</>;
                // The keyed motion wrapper survives the disabled-to-link
                // change, so confirming availability does not replay entry.
                return (
                  <motion.span key={key} className="ptg-wallet-action-slot"
                    {...walletActionMotion(reduced, balanceReady, index)}>
                    {available?.[key] === true
                      ? <Link to={to} className={className}>{content}</Link>
                      : <button type="button" disabled className={className}
                          title="Service availability not yet confirmed">{content}</button>}
                  </motion.span>
                );
              })}
            </div>
          )}
        </div>
        <div className="ptg-wallet-balance ptg-wallet-settlement">
          <div className="ptg-metric-label"><h2>Settlement Wallet</h2></div>
          <strong className="ptg-wallet-value"><BalanceValue value={approved ? settlementBalance : null} /></strong>
          <p className="ptg-wallet-caption">
            {!approved || settlementBalance == null
              ? loading ? "Loading balance…" : "Balance unavailable"
              : "Pending T+1 settlement · not yet spendable"}
          </p>
        </div>
      </div>
    </motion.section>
  );
});
