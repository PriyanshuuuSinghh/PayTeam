import { useState } from "react";
import { CalendarDays, ChevronDown } from "lucide-react";
import { Popover } from "@base-ui/react/popover";
import { analyticsRangeError, analyticsToday } from "../analyticsDateRange.js";
export function DateRange({ today, applied, onApply }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(null);
  const [rangeError, setRangeError] = useState("");
  const dates = draft ?? applied ?? { startDate: today, endDate: today };

  function onOpenChange(next) {
    setOpen(next);
    if (next) {
      setDraft(null);
      setRangeError("");
    }
  }

  function applyRange(event) {
    event.preventDefault();
    const error = analyticsRangeError(dates, analyticsToday());
    setRangeError(error);
    if (error) return;
    onApply({ startDate: dates.startDate, endDate: dates.endDate });
    setOpen(false);
  }

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger className="pt-report-control pt-report-filter">
        <CalendarDays aria-hidden="true" size={15} />
        <span>Date range</span>
        <ChevronDown aria-hidden="true" size={14} className="pt-report-chevron" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          align="start"
          sideOffset={8}
          collisionPadding={12}
          className="pt-report-positioner"
        >
          <Popover.Popup className="analytics-range-popup pt-report-popover">
            <Popover.Title className="text-sm font-semibold">
              Date range
            </Popover.Title>
            <form
              noValidate
              onSubmit={applyRange}
              aria-label="Analytics date range"
              className="mt-3 space-y-3"
            >
              <div className="grid grid-cols-2 gap-2">
                {[
                  ["startDate", "Start date"],
                  ["endDate", "End date"],
                ].map(([key, label]) => (
                  <label
                    key={key}
                    className="grid min-w-0 gap-1 text-xs font-semibold"
                  >
                    {label}
                    <input
                      type="date"
                      name={key}
                      value={dates[key]}
                      max={analyticsToday()}
                      aria-describedby="analytics-range-hint"
                      onChange={(event) => {
                        const value = event.target.value;
                        setDraft((current) => ({
                          ...dates,
                          ...current,
                          [key]: value,
                        }));
                        setRangeError("");
                      }}
                      className="analytics-date-input"
                    />
                  </label>
                ))}
              </div>
              <p id="analytics-range-hint" className="analytics-muted text-xs">
                Dates are inclusive in IST. Maximum 31 days.
              </p>
              {rangeError && (
                <p role="alert" className="text-xs text-rose-600">
                  {rangeError}
                </p>
              )}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  className="analytics-action"
                  onClick={() => {
                    onApply(undefined);
                    setOpen(false);
                  }}
                >
                  Reset range
                </button>
                <button
                  type="submit"
                  className="analytics-action analytics-action-primary"
                >
                  Apply range
                </button>
              </div>
            </form>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
