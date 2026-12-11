import { TransactionPanel } from "../../../components/workspace/DashboardPanels";
import { AccountSummary, DashboardOverview } from "./DashboardOverview";
import { OperationsOverview } from "./OperationsOverview";

export default function AdminOverviewPage({ reports = false }) {
  if (reports)
    return (
      <div className="gw-reports space-y-4">
        <h1>Business reports</h1>
        <DashboardOverview />
        <AccountSummary />
        <TransactionPanel admin />
      </div>
    );
  return <OperationsOverview />;
}
