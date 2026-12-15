import { useReadApi } from "../../../hooks/useReadApi.js";
import { Wallet, RefreshCw } from "lucide-react";
import { fetchInstantFunding } from "../services/adminApi";

export default function AdminWalletManagement() {
  const funding = useReadApi({
    key: ["legacy-funding"],
    load: ({ signal }) => fetchInstantFunding(signal),
  });
  const available = funding.failed ? null : funding.data?.available;
  return (
    <div className="space-y-4" aria-busy={funding.fetching}>
      <header>
        <h1 className="text-xl font-semibold">Wallet Management</h1>
        <p className="text-sm opacity-80">
          Silver PG5 · Historical prefunding records
        </p>
      </header>
      <section className="gw-panel space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 font-semibold">
            <Wallet size={20} aria-hidden="true" /> Legacy funding balance
          </h2>
          <button
            type="button"
            className="gw-chip"
            disabled={funding.fetching}
            onClick={() => funding.refresh()}
          >
            <RefreshCw size={16} aria-hidden="true" /> Refresh
          </button>
        </div>
        <p className="text-3xl font-semibold tabular-nums" aria-live="polite">
          {available == null ? "—" : "₹" + available}
        </p>
        {funding.loading ? (
          <p role="status">Loading historical balance…</p>
        ) : funding.failed ? (
          <p role="alert">Historical balance unavailable. Refresh to retry.</p>
        ) : null}
        <p className="text-sm">
          This historical balance is retained for reconciliation only. New
          Instant payments do not require company prefunding. New T+1 payments
          are released automatically after the holding period.
        </p>
      </section>
    </div>
  );
}
