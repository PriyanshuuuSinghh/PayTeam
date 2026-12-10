import { lazy } from "react";
import { Navigate, useLocation, useSearchParams } from "react-router-dom";
import { ADD_MONEY_HISTORY_PATH, ADD_MONEY_INVOICE_PATH } from "../../features/payments/paymentPaths";

const AddMoneyWorkflow = lazy(() => import("../../features/payments/add-money/AddMoneyWorkflow"));

export default function AddMoneyPage({ invoiceRoute = false }) {
  const { pathname, search, hash } = useLocation();
  const [params] = useSearchParams();

  if (!params.get("requestId") && params.get("history") === "1") {
    return <Navigate to={ADD_MONEY_HISTORY_PATH} replace />;
  }

  if (invoiceRoute && pathname !== ADD_MONEY_INVOICE_PATH) {
    return <Navigate to={{ pathname: ADD_MONEY_INVOICE_PATH, search, hash }} replace />;
  }

  return <AddMoneyWorkflow invoiceRoute={invoiceRoute} />;
}
