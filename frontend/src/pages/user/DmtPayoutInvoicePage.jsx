import { useSearchParams } from "react-router-dom";
import DmtPayoutInvoice from "../../features/payments/payout/DmtPayoutInvoice";

export default function DmtPayoutInvoicePage() {
  const [params] = useSearchParams();
  const payoutId = params.get("payoutId");
  const developmentUnfunded = params.get("source") === "development";

  return <DmtPayoutInvoice
    key={JSON.stringify([payoutId, developmentUnfunded])}
    payoutId={payoutId}
    developmentUnfunded={developmentUnfunded}
  />;
}
