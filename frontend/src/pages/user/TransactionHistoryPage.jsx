import { Navigate, useLocation, useSearchParams } from "react-router-dom";
import CustomerFinancePage from "../../features/payments/transactions/CustomerFinancePage";
import { CUSTOMER_TRANSACTIONS_PATH } from "../../features/payments/paymentPaths";

export default function TransactionHistoryPage({ legacy = false }) {
  const { hash, search } = useLocation();
  const [params, setParams] = useSearchParams();
  const requestedType = params.get("type");
  const type = requestedType === "payin" || requestedType === "payout" ? requestedType : "all";

  if (legacy) return <Navigate to={{ pathname: CUSTOMER_TRANSACTIONS_PATH, search, hash }} replace />;

  function changeType(next) {
    if (next === type) return;
    const updated = new URLSearchParams(params);
    if (next === "all") updated.delete("type");
    else updated.set("type", next);
    setParams(updated);
  }

  return <CustomerFinancePage type={type} onTypeChange={changeType} />;
}
