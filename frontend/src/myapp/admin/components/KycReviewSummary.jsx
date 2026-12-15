import { useId, useState } from "react";
import { Card, CardContent } from "../../../components/ui/card";
import { Skeleton } from "../../../components/ui/skeleton";
import { kycReviewCards } from "./kycReviewViews";
import "./kycReviewSummary.css";

const number = new Intl.NumberFormat("en-IN");
export default function KycReviewSummary({
  data,
  loading,
  failed,
  activeView,
  onSelect,
}) {
  const [animateFirstLoad] = useState(() => !data);
  const [hasLoaded, setHasLoaded] = useState(() => Boolean(data));
  const summaryId = useId();
  // A new reporting day can load a fresh query without replaying the entrance.
  if (data && !hasLoaded) setHasLoaded(true);

  return (
    <section aria-label="KYC review summary" className="space-y-2">
      {failed && (
        <p
          role="status"
          className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950"
        >
          {data
            ? "KYC summary refresh failed. Showing the last successful values."
            : "KYC summary is unavailable."}
        </p>
      )}
      <div
        aria-busy={loading}
        data-animate={animateFirstLoad}
        data-loaded={hasLoaded}
        className="kyc-summary-grid grid grid-cols-1 items-stretch gap-3 sm:grid-cols-2 xl:grid-cols-4"
      >
        {kycReviewCards.map(({ view, key, title, Icon, color }) => {
          const reviewed = key === "reviewedToday";
          const total = reviewed ? data?.reviewedToday.total : data?.[key];
          const titleId = `${summaryId}-${key}-title`;
          const totalId = `${summaryId}-${key}-total`;
          const breakdownId = `${summaryId}-${key}-breakdown`;
          return (
            <Card
              key={key}
              className="admin-glass-card relative h-full min-w-0 gap-0 rounded-xl border py-0 ring-0"
            >
              <button
                type="button"
                className="kyc-summary-button absolute inset-0 z-10 cursor-pointer rounded-[inherit]"
                aria-labelledby={titleId}
                aria-describedby={
                  loading
                    ? undefined
                    : reviewed && data
                      ? `${totalId} ${breakdownId}`
                      : totalId
                }
                aria-pressed={activeView === view}
                onClick={() => onSelect(view)}
              />
              <CardContent className="flex h-full flex-col p-3">
                <div className="flex min-h-8 items-start justify-between gap-2">
                  <h3
                    id={titleId}
                    className="pt-0.5 text-sm font-semibold leading-[1.2] text-slate-950"
                  >
                    {title}
                  </h3>
                  <span
                    className={`admin-glass-icon grid size-8 shrink-0 place-items-center rounded-[10px] ${color}`}
                  >
                    <Icon aria-hidden="true" className="size-4" />
                  </span>
                </div>
                <div id={totalId} className="mt-1 flex min-h-7 items-center">
                  {loading ? (
                    <Skeleton
                      aria-hidden="true"
                      className="h-6 w-14 motion-reduce:animate-none"
                    />
                  ) : total == null ? (
                    <span className="text-sm font-semibold text-slate-600">
                      Unavailable
                    </span>
                  ) : (
                    <span className="kyc-summary-value break-all text-2xl leading-7 font-bold tabular-nums tracking-tight text-slate-950">
                      {number.format(total)}
                    </span>
                  )}
                </div>
                <div
                  id={breakdownId}
                  className="mt-1 min-h-4 text-xs leading-4 font-semibold tabular-nums"
                >
                  {reviewed &&
                    (loading ? (
                      <Skeleton
                        aria-hidden="true"
                        className="h-4 w-36 max-w-full motion-reduce:animate-none"
                      />
                    ) : (
                      data && (
                        <div className="kyc-summary-value flex flex-wrap gap-x-3">
                          <span className="text-emerald-700">
                            Approved{" "}
                            {number.format(data.reviewedToday.approved)}
                          </span>
                          <span className="text-rose-700">
                            Rejected{" "}
                            {number.format(data.reviewedToday.rejected)}
                          </span>
                        </div>
                      )
                    ))}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </section>
  );
}
