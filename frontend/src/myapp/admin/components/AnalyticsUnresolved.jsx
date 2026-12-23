import { useMemo, useState } from "react";
import { useReadApi } from "../../../hooks/useReadApi.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "../../../components/ui/dialog";
import { fetchAnalyticsUnresolved } from "../services/adminApi";
import {
  analyticsToday,
  formatAnalyticsPeriod,
  formatAnalyticsTime,
  unresolvedFilters,
} from "./analyticsDateRange";

const pageSize = 20;
const statusLabel = { INITIATED: "Initiated", PENDING: "Pending" };

function loadUnresolved(signal, params) {
  if (!params) return null;
  return fetchAnalyticsUnresolved(signal, params);
}

export function AnalyticsUnresolved({ figures, sample }) {
  const [snapshot, setSnapshot] = useState(null);
  const [page, setPage] = useState(1);
  const params = useMemo(
    () => (snapshot && !sample ? unresolvedFilters(snapshot, page) : null),
    [snapshot, page, sample],
  );
  const query = useReadApi({
    key: ["unresolved-requests", params],
    enabled: Boolean(params),
    load: ({ signal }) => loadUnresolved(signal, params),
  });
  const result =
    sample && snapshot
      ? {
          requests: snapshot.sampleRequests.slice(
            (page - 1) * pageSize,
            page * pageSize,
          ),
          hasMore: snapshot.sampleRequests.length > page * pageSize,
        }
      : query.data;

  return (
    <Dialog
      open={Boolean(snapshot)}
      onOpenChange={(open) => {
        setSnapshot(open ? figures : null);
        setPage(1);
      }}
    >
      <DialogTrigger
        className="analytics-review"
        disabled={!figures.totals.unresolvedRequests}
      >
        Review unresolved →
      </DialogTrigger>
      {snapshot && (
        <DialogContent className="analytics-review-dialog sm:max-w-xl">
          <DialogTitle>Unresolved requests</DialogTitle>
          <DialogDescription>
            Silver PG 5 · {formatAnalyticsPeriod(snapshot.window)} · IST
            {sample ? " · Sample data" : " · Latest status"}
          </DialogDescription>
          {!sample && query.failed ? (
            <p role="alert">
              Unable to load unresolved requests.{" "}
              <button
                type="button"
                className="analytics-review"
                onClick={() => query.refresh()}
              >
                Retry
              </button>
            </p>
          ) : !result ? (
            <p role="status">Loading unresolved requests…</p>
          ) : result.requests.length === 0 ? (
            <p>No unresolved requests on this page.</p>
          ) : (
            <div
              className="analytics-review-scroll"
              tabIndex={0}
              role="region"
              aria-label="Unresolved request results"
            >
              <table
                className="analytics-gateway-table"
                aria-label="Unresolved requests by initiation time"
              >
                <thead>
                  <tr>
                    <th scope="col">Request</th>
                    <th scope="col">Initiated (IST)</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {result.requests.map((item) => (
                    <tr key={item.requestId}>
                      <th scope="row">{item.requestId}</th>
                      <td>
                        <time dateTime={item.initiatedAt}>
                          {analyticsToday(new Date(item.initiatedAt))} ·{" "}
                          {formatAnalyticsTime(item.initiatedAt)}
                        </time>
                      </td>
                      <td>{item.reconciliationRequired ? "Reconciliation required" : statusLabel[item.status] ?? item.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex items-center justify-between gap-3">
            <button
              className="analytics-action"
              type="button"
              disabled={page === 1 || query.fetching}
              onClick={() => setPage(page - 1)}
            >
              Previous
            </button>
            <span>Page {page}</span>
            <button
              className="analytics-action"
              type="button"
              disabled={!result?.hasMore || query.fetching || query.failed}
              onClick={() => setPage(page + 1)}
            >
              Next
            </button>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}
