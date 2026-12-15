import { useEffect, useRef, useState } from "react";
import { useReadApi } from "../../../hooks/useReadApi.js";
import { getAdminUserSelfie } from "../services/adminKycApi";
import {
  Search,
  Download,
  Settings,
  Filter,
  Phone,
  Mail,
  RefreshCw,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import SkeuomorphicToggle from "./SkeuomorphicToggle";

const CUSTOMER_STAT_STYLES = [
  {
    card: "border border-[#dce5fb] bg-gradient-to-br from-[#f1f3ff] via-[#f5f6ff] to-[#eef2ff] shadow-[0_7px_14px_rgba(59,86,145,0.13)] hover:shadow-[0_10px_20px_rgba(59,86,145,0.18)]",
    chart: "#4388f5",
  },
  {
    card: "border border-[#dceee7] bg-gradient-to-br from-[#effaf6] via-[#f3fbf8] to-[#eaf7f1] shadow-[0_7px_14px_rgba(40,116,88,0.12)] hover:shadow-[0_10px_20px_rgba(40,116,88,0.17)]",
    chart: "#35b779",
  },
  {
    card: "border border-[#f4e2d8] bg-gradient-to-br from-[#fff5f0] via-[#fff8f5] to-[#fff0e9] shadow-[0_7px_14px_rgba(161,103,70,0.12)] hover:shadow-[0_10px_20px_rgba(161,103,70,0.17)]",
    chart: "#ee8a36",
  },
  {
    card: "border border-[#dceee7] bg-gradient-to-br from-[#effaf6] via-[#f3fbf8] to-[#eaf7f1] shadow-[0_7px_14px_rgba(40,116,88,0.12)] hover:shadow-[0_10px_20px_rgba(40,116,88,0.17)]",
    chart: "#35b779",
  },
];

function CustomerSelfieAvatar({ userId, name }) {
  const initials = (name || "?")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
  const selfie = useReadApi({
    key: ["selfie", String(userId)],
    load: ({ signal }) => getAdminUserSelfie(userId, signal),
    enabled: userId != null,
  });
  const [imageFailed, setImageFailed] = useState(false);
  const photoUrl = selfie.data?.documentUrl;

  useEffect(() => {
    setImageFailed(false);
  }, [photoUrl]);

  return (
    <span
      className="relative grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-full border border-white/90 bg-gradient-to-br from-indigo-100 to-blue-100 text-sm font-bold text-indigo-800 shadow-sm"
      aria-label={`${name || "Customer"} profile photo`}
    >
      {initials}
      {photoUrl && !imageFailed && (
        <img
          src={photoUrl}
          alt=""
          referrerPolicy="no-referrer"
          decoding="async"
          className="absolute inset-0 h-full w-full object-cover"
          onError={() => setImageFailed(true)}
        />
      )}
    </span>
  );
}

function AnimatedStatCard({
  label,
  value,
  index,
  chartValues,
  chartMode = "composition",
}) {
  const [displayValue, setDisplayValue] = useState(0);
  const previousValue = useRef(0);
  const animationFrame = useRef(null);
  const style = CUSTOMER_STAT_STYLES[index] || CUSTOMER_STAT_STYLES[0];

  useEffect(() => {
    const target = Math.max(0, Number(value) || 0);
    const start = previousValue.current;
    const reduceMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;

    if (animationFrame.current !== null) {
      cancelAnimationFrame(animationFrame.current);
    }

    if (reduceMotion || start === target) {
      setDisplayValue(target);
      previousValue.current = target;
      return undefined;
    }

    const duration = 650;
    let startTime;
    const animate = (timestamp) => {
      if (startTime === undefined) startTime = timestamp;
      const progress = Math.min((timestamp - startTime) / duration, 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplayValue(Math.round(start + (target - start) * eased));

      if (progress < 1) {
        animationFrame.current = requestAnimationFrame(animate);
      } else {
        previousValue.current = target;
        animationFrame.current = null;
      }
    };

    animationFrame.current = requestAnimationFrame(animate);

    return () => {
      if (animationFrame.current !== null) {
        cancelAnimationFrame(animationFrame.current);
        animationFrame.current = null;
      }
    };
  }, [value]);

  return (
    <div
      className={`customer-stat-card group flex min-h-[146px] min-w-0 items-center justify-between gap-4 rounded-[20px] px-5 py-[18px] transition-[transform,box-shadow] duration-200 ease-out hover:-translate-y-1 ${style.card} motion-safe:animate-[customerStatEnter_420ms_ease-out_both]`}
      style={{ animationDelay: `${index * 85}ms` }}
    >
      <div className="min-w-0 flex-1">
        <p className="text-[15px] font-bold leading-5 tracking-tight text-slate-900">
          {label}
        </p>
        <p
          className="mt-1 text-[34px] leading-[1.05] font-extrabold tabular-nums tracking-tight text-slate-950"
          aria-live="polite"
        >
          {displayValue.toLocaleString("en-IN")}
        </p>
        <p className="mt-2 text-[13px] font-medium leading-4 text-slate-700">
          Current directory
        </p>
      </div>
      <div
        className="w-[116px] shrink-0 self-center sm:w-[124px]"
        role="img"
        aria-label={(chartValues || [])
          .map(
            (item) =>
              `${item.label}: ${Number(item.value || 0).toLocaleString("en-IN")}`,
          )
          .join(", ")}
      >
        {chartMode === "progress" ? (
          <>
            <div className="mb-2 flex items-center justify-between gap-2 text-[10px] font-semibold text-slate-600">
              <span className="truncate">
                {chartValues?.[0]?.label || label}
              </span>
              <span className="tabular-nums">
                {Number(chartValues?.[0]?.value || 0).toLocaleString("en-IN")}
              </span>
            </div>
            <div
              className="h-[11px] w-full overflow-hidden rounded-full bg-white/85 shadow-inner ring-1 ring-slate-200/70"
              aria-hidden="true"
            >
              <span
                className="block h-full rounded-full transition-[width] duration-700 ease-out"
                style={{
                  width: `${Math.max(0, Math.min(100, Number(chartValues?.[0]?.percentage) || 0))}%`,
                  backgroundColor: style.chart,
                }}
              />
            </div>
            <div className="mt-2 flex items-center justify-between gap-2 text-[10px] font-medium text-slate-500">
              <span className="truncate">
                of{" "}
                {Number(chartValues?.[1]?.value || 0).toLocaleString("en-IN")}{" "}
                total
              </span>
              <span className="tabular-nums">
                {Math.round(Number(chartValues?.[0]?.percentage) || 0)}%
              </span>
            </div>
          </>
        ) : (
          <>
            <div className="mb-2 flex items-center justify-between gap-2 text-[10px] font-semibold text-slate-600">
              <span className="truncate">
                {chartValues?.[0]?.label || "Included"}
              </span>
              <span className="tabular-nums">
                {Number(chartValues?.[0]?.value || 0).toLocaleString("en-IN")}
              </span>
            </div>
            <div
              className="flex h-[11px] w-full overflow-hidden rounded-full bg-white/80 shadow-inner ring-1 ring-slate-200/70"
              aria-hidden="true"
            >
              {(chartValues || []).slice(0, 2).map((item, barIndex) => {
                const amount = Math.max(0, Number(item.value) || 0);
                const totalAmount = (chartValues || [])
                  .slice(0, 2)
                  .reduce(
                    (sum, entry) => sum + Math.max(0, Number(entry.value) || 0),
                    0,
                  );
                const width =
                  totalAmount > 0 ? (amount / totalAmount) * 100 : 0;
                return (
                  <span
                    key={item.label}
                    title={`${item.label}: ${amount.toLocaleString("en-IN")}`}
                    className="h-full transition-[width] duration-700 ease-out"
                    style={{
                      width: `${width}%`,
                      backgroundColor: barIndex === 0 ? style.chart : "#cbd5e1",
                    }}
                  />
                );
              })}
            </div>
            <div className="mt-2 flex items-center justify-between gap-2 text-[10px] font-medium text-slate-500">
              <span className="inline-flex min-w-0 items-center gap-1 truncate">
                <span
                  className="size-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: style.chart }}
                />
                {chartValues?.[1]?.label || "Other"}
              </span>
              <span className="tabular-nums">
                {Number(chartValues?.[1]?.value || 0).toLocaleString("en-IN")}
              </span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function CustomerDirectoryPagination({ pagination, onPageChange }) {
  const currentPage = Math.max(1, Number(pagination.page) || 1);
  const pageSize = Math.max(1, Number(pagination.pageSize) || 20);
  const total = Math.max(0, Number(pagination.total) || 0);
  const totalPages = Math.max(1, Number(pagination.totalPages) || 1);
  const start = total === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const end = Math.min(currentPage * pageSize, total);
  const pages = Array.from(
    { length: totalPages },
    (_, index) => index + 1,
  ).filter(
    (page) =>
      page === 1 || page === totalPages || Math.abs(page - currentPage) <= 1,
  );

  const pageItems = [];
  let previousPage = 0;
  pages.forEach((page) => {
    if (previousPage && page - previousPage > 1)
      pageItems.push({ type: "ellipsis", key: `ellipsis-${page}` });
    pageItems.push({ type: "page", page, key: `page-${page}` });
    previousPage = page;
  });

  return (
    <nav
      aria-label="Customer directory pagination"
      className="flex flex-col gap-3 border-t border-slate-100 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5"
    >
      <p className="text-xs font-medium text-slate-500" aria-live="polite">
        Showing{" "}
        <span className="font-semibold text-slate-700">
          {start.toLocaleString("en-IN")}
        </span>
        {"–"}
        <span className="font-semibold text-slate-700">
          {end.toLocaleString("en-IN")}
        </span>
        {" of "}
        <span className="font-semibold text-slate-700">
          {total.toLocaleString("en-IN")}
        </span>{" "}
        customers
      </p>
      <div
        className="flex flex-wrap items-center gap-1.5"
        aria-label="Pagination controls"
      >
        <button
          type="button"
          onClick={() => onPageChange(currentPage - 1)}
          disabled={currentPage <= 1}
          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:border-blue-300 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Previous
        </button>
        {pageItems.map((item) =>
          item.type === "ellipsis" ? (
            <span
              key={item.key}
              className="px-1.5 text-xs text-slate-400"
              aria-hidden="true"
            >
              …
            </span>
          ) : (
            <button
              key={item.key}
              type="button"
              onClick={() => onPageChange(item.page)}
              disabled={item.page === currentPage}
              aria-current={item.page === currentPage ? "page" : undefined}
              aria-label={`Page ${item.page}`}
              className={`min-w-9 rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                item.page === currentPage
                  ? "border-blue-600 bg-blue-600 text-white shadow-sm"
                  : "border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:bg-blue-50"
              }`}
            >
              {item.page}
            </button>
          ),
        )}
        <button
          type="button"
          onClick={() => onPageChange(currentPage + 1)}
          disabled={currentPage >= totalPages}
          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:border-blue-300 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Next
        </button>
      </div>
    </nav>
  );
}

export function AdminUserTable({
  getCurrentRoleTitle = () => "All Users",
  memberSearch = "",
  setMemberSearch = () => {},
  statusFilter = "All",
  setStatusFilter = () => {},
  filteredMembers = [],
  handleExportCSV = () => {},
  setActionModalUser = () => {},
  isLoadingUsers = false,
  loadError,
  selectedRoleId = "",
  metricView = false,
  onRefresh,
  isRefreshing = false,
  customerStats = null,
  directoryPagination = null,
  onPageChange = () => {},
  onToggleUserStatus = () => {},
}) {
  const navigate = useNavigate();
  const [updatingUserIds, setUpdatingUserIds] = useState(() => new Set());

  const handleCustomerStatusToggle = async (user) => {
    const userId = String(user.id);
    if (updatingUserIds.has(userId)) return;

    setUpdatingUserIds((current) => new Set(current).add(userId));
    try {
      await onToggleUserStatus(user);
    } finally {
      setUpdatingUserIds((current) => {
        const next = new Set(current);
        next.delete(userId);
        return next;
      });
    }
  };

  return (
    <div className="admin-glass-workview customer-directory mx-auto max-w-7xl space-y-4 pb-8">
      <style>{`
        .customer-directory .skeuomorphic-toggle { position: relative; display: block; flex: 0 0 44px; width: 44px; height: 24px; padding: 2px; overflow: hidden; border: 1px solid rgb(148 163 184 / 48%); border-radius: 999px; cursor: pointer; user-select: none; background: linear-gradient(180deg, rgb(203 213 225 / 82%), rgb(148 163 184 / 88%)); box-shadow: inset 0 1px 2px rgb(15 23 42 / 13%), 0 1px 2px rgb(15 23 42 / 7%); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); transition: background .2s ease, border-color .2s ease, box-shadow .2s ease; }
        .customer-directory .skeuomorphic-toggle[aria-checked="true"] { border-color: rgb(37 99 235 / 55%); background: linear-gradient(180deg, #4b91f4, #2563eb); box-shadow: inset 0 1px 2px rgb(255 255 255 / 24%), 0 1px 3px rgb(37 99 235 / 18%); }
        .customer-directory .skeuomorphic-toggle__thumb { position: absolute; top: 2px; left: 2px; display: block; width: 18px; height: 18px; border: 1px solid rgb(255 255 255 / 92%); border-radius: 50%; background: linear-gradient(180deg, #fff 0%, #f1f5f9 100%); box-shadow: 0 1px 3px rgb(15 23 42 / 22%), inset 0 1px 1px #fff; transform: translateX(0); transition: transform .2s cubic-bezier(.2, .8, .2, 1), box-shadow .2s ease; }
        .customer-directory .skeuomorphic-toggle[aria-checked="true"] .skeuomorphic-toggle__thumb { transform: translateX(20px); }
        .customer-directory .skeuomorphic-toggle:not(:disabled):hover { filter: brightness(1.025); }
        .customer-directory .skeuomorphic-toggle:active:not(:disabled) { filter: brightness(.98); }
        .customer-directory .skeuomorphic-toggle:focus-visible { outline: 3px solid rgb(37 99 235 / 28%); outline-offset: 3px; }
        .customer-directory .skeuomorphic-toggle:disabled { cursor: not-allowed; opacity: .6; }
        .gw-admin-shell[data-theme="dark"] .customer-directory .skeuomorphic-toggle { border-color: rgb(100 116 139 / 70%); background: linear-gradient(180deg, #475569, #334155); box-shadow: inset 0 1px 2px rgb(0 0 0 / 24%), 0 1px 2px rgb(0 0 0 / 18%); }
        .gw-admin-shell[data-theme="dark"] .customer-directory .skeuomorphic-toggle[aria-checked="true"] { border-color: rgb(96 165 250 / 65%); background: linear-gradient(180deg, #3b82f6, #1d4ed8); }
        @media (prefers-reduced-motion: reduce) { .customer-directory .skeuomorphic-toggle, .customer-directory .skeuomorphic-toggle__thumb { transition: none; } }
      `}</style>
      {/* Page heading */}
      <div className="min-w-0">
        <h1 className="text-xl font-bold text-slate-900 tracking-tight">
          Customers
        </h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Manage customer profiles, view verification status, and maintain
          account details.
        </p>
      </div>

      {customerStats && (
        <>
          <style>{`
            @keyframes customerStatEnter {
              from { opacity: 0; transform: translateY(10px); }
              to { opacity: 1; transform: translateY(0); }
            }
            @media (prefers-reduced-motion: reduce) {
              .customer-stat-card { animation: none !important; transition: none !important; }
            }
          `}</style>
          <section
            aria-label="Customer statistics"
            className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
          >
            {customerStats.map((stat, index) => {
              const values = Object.fromEntries(
                customerStats.map((item) => [
                  item.label,
                  Number(item.value) || 0,
                ]),
              );
              const total = values["Total Customers"] || 0;
              const active = values["Active Customers"] || 0;
              const underReview = values["KYC Under Review"] || 0;
              const verified = values["KYC Verified"] || 0;
              const chartMode =
                stat.label === "Active Customers" ||
                stat.label === "KYC Verified"
                  ? "progress"
                  : "composition";
              const chartValues =
                stat.label === "Total Customers"
                  ? [
                      { label: "Active", value: active },
                      { label: "Inactive", value: Math.max(0, total - active) },
                    ]
                  : stat.label === "Active Customers"
                    ? [
                        {
                          label: "Active",
                          value: active,
                          percentage: total > 0 ? (active / total) * 100 : 0,
                        },
                        { label: "Total", value: total },
                      ]
                    : stat.label === "KYC Under Review"
                      ? [
                          { label: "Under review", value: underReview },
                          {
                            label: "Other KYC",
                            value: Math.max(0, total - underReview),
                          },
                        ]
                      : [
                          {
                            label: "Verified",
                            value: verified,
                            percentage:
                              total > 0 ? (verified / total) * 100 : 0,
                          },
                          { label: "Total", value: total },
                        ];
              return (
                <AnimatedStatCard
                  key={stat.label}
                  label={stat.label}
                  value={stat.value}
                  index={index}
                  chartValues={chartValues}
                  chartMode={chartMode}
                />
              );
            })}
          </section>
        </>
      )}
      {/* ── All Users Table Panel Container (User Dashboard Style) ── */}
      <div className="admin-glass-card overflow-hidden rounded-2xl border">
        {/* Search & Filter Toolbar */}
        <div className="admin-glass-workview-toolbar p-3 sm:px-5 border-b flex flex-col md:flex-row md:items-center justify-between gap-3">
          {/* Search Input */}
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search by name, mobile, email, shop, or ID..."
              value={memberSearch}
              onChange={(e) => setMemberSearch(e.target.value)}
              className="w-full pl-9 pr-3 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
            />
          </div>

          {/* Status Filter and Directory Actions */}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <div className="flex items-center gap-1.5 text-xs text-slate-500">
              <Filter className="w-3.5 h-3.5 text-slate-400" />
              <span>Status:</span>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-700 focus:outline-none focus:border-blue-500 font-medium"
              >
                <option value="All">All Statuses</option>
                <option value="Active">Active Accounts</option>
                <option value="Inactive">Inactive Accounts</option>
              </select>
            </div>
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                disabled={isRefreshing}
                aria-label="Refresh customer directory"
                title="Refresh customer directory"
                aria-busy={isRefreshing}
                className="admin-glass-control grid size-10 shrink-0 place-items-center rounded-full border border-white text-slate-700 transition hover:bg-white/90 disabled:cursor-wait disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-blue-600"
              >
                <RefreshCw
                  className={`size-[18px] ${isRefreshing ? "motion-safe:animate-spin" : ""}`}
                  aria-hidden="true"
                />
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                handleExportCSV(
                  `${getCurrentRoleTitle()}_Directory`,
                  filteredMembers,
                )
              }
              className="admin-glass-control flex items-center gap-1.5 px-3.5 py-2 border border-white text-slate-700 rounded-xl font-semibold cursor-pointer text-sm"
            >
              <Download className="w-4 h-4 text-black" />
              <span>Export CSV</span>
            </button>
          </div>
        </div>

        {/* ── Table Layout ────────────────────────────────────────── */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50/70 border-b border-slate-100 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                <th className="py-3 px-5 w-28 text-center">Status</th>
                <th className="py-3 pl-13 pr-11 min-w-[360px] w-[38%]">
                  Customer & contact
                </th>
                <th className="py-3 px-4 min-w-[145px] text-center">
                  Main Wallet
                </th>
                <th className="py-3 px-4 min-w-[125px] text-center">
                  PG Wallet
                </th>
                <th className="py-3 px-4 min-w-[155px] text-center">
                  Settlement Wallet
                </th>
                <th className="py-3 px-5 w-36 text-center">KYC Compliance</th>
                <th className="py-3 px-5 w-20 text-center">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {isLoadingUsers ? (
                <tr>
                  <td colSpan="7" className="text-center py-12 text-slate-400">
                    <div className="flex items-center justify-center gap-2">
                      <div className="w-4 h-4 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
                      <span className="text-xs">Loading customer records…</span>
                    </div>
                  </td>
                </tr>
              ) : loadError ? (
                <tr>
                  <td
                    colSpan="7"
                    className="py-8 text-center text-sm text-rose-700"
                  >
                    <p role="alert">{loadError}</p>
                  </td>
                </tr>
              ) : filteredMembers.length === 0 ? (
                <tr>
                  <td colSpan="7" className="text-center py-12 text-slate-400">
                    <div className="max-w-sm mx-auto space-y-1.5">
                      <p className="font-semibold text-slate-700 text-sm">
                        {metricView
                          ? "No matching customers"
                          : selectedRoleId
                            ? `No ${getCurrentRoleTitle()} users found`
                            : "Choose a role directory"}
                      </p>
                      <p className="text-xs text-slate-400">
                        {metricView || selectedRoleId
                          ? "Try adjusting your search criteria."
                          : "Select an available role directory above."}
                      </p>
                    </div>
                  </td>
                </tr>
              ) : (
                filteredMembers.map((m) => {
                  const isActive =
                    (m.status || "active").toLowerCase() === "active";
                  const kycStatus = String(
                    m.kyc?.status || "not started",
                  ).toLowerCase();
                  const isKycVerified =
                    kycStatus === "verified" ||
                    kycStatus === "completed" ||
                    kycStatus === "approved";
                  const isKycSubmitted =
                    kycStatus === "submitted" || kycStatus === "under_review";

                  return (
                    <tr
                      key={m.id}
                      className="hover:bg-slate-50/80 transition-colors group"
                    >
                      {/* Status */}
                      <td className="py-4 px-5 text-center align-middle">
                        <div className="inline-flex items-center justify-center">
                          <SkeuomorphicToggle
                            checked={isActive}
                            onChange={() => handleCustomerStatusToggle(m)}
                            disabled={updatingUserIds.has(String(m.id))}
                            label={`${isActive ? "Deactivate" : "Activate"} ${m.name || "customer"}`}
                            title={
                              updatingUserIds.has(String(m.id))
                                ? "Updating account status"
                                : `${isActive ? "Deactivate" : "Activate"} customer account`
                            }
                          />
                        </div>
                      </td>

                      {/* Customer & contact */}
                      <td className="py-4 pl-13 pr-11 align-middle">
                        <div className="flex min-w-0 items-center gap-3">
                          <CustomerSelfieAvatar userId={m.id} name={m.name} />
                          <div className="min-w-0">
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="truncate font-bold text-slate-900 text-sm">
                                {m.name}
                              </span>
                              <span className="shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-500">
                                #{m.id}
                              </span>
                            </div>
                            <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                              {m.mobile && (
                                <span className="inline-flex items-center gap-1.5">
                                  <Phone
                                    className="h-3.5 w-3.5 shrink-0 text-slate-500"
                                    aria-hidden="true"
                                  />
                                  <span className="font-mono">{m.mobile}</span>
                                </span>
                              )}
                              {m.email && (
                                <span className="inline-flex min-w-0 items-center gap-1.5">
                                  <Mail
                                    className="h-3.5 w-3.5 shrink-0 text-slate-500"
                                    aria-hidden="true"
                                  />
                                  <span className="truncate">{m.email}</span>
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Main wallet balance */}
                      <td className="py-4 px-5 text-center align-middle">
                        <span className="inline-flex min-w-[120px] justify-center font-semibold tabular-nums text-sm text-slate-900">
                          {m.main_wallet_balance == null
                            ? "Unavailable"
                            : `₹${Number(m.main_wallet_balance).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                        </span>
                      </td>

                      {/* PG and settlement wallet balances are not exposed by the customer-directory API. */}
                      <td className="py-4 px-4 text-center align-middle">
                        <span className="inline-flex min-w-[110px] justify-center font-semibold tabular-nums text-sm text-slate-900">
                          Unavailable
                        </span>
                      </td>
                      <td className="py-4 px-4 text-center align-middle">
                        <span className="inline-flex min-w-[110px] justify-center font-semibold tabular-nums text-sm text-slate-900">
                          Unavailable
                        </span>
                      </td>

                      {/* KYC Compliance Status */}
                      <td className="py-4 px-5 text-center align-middle">
                        <span
                          className={`inline-block px-2.5 py-1 rounded-xl text-[11px] font-semibold capitalize ${
                            isKycVerified
                              ? "bg-emerald-50 text-emerald-700 border border-emerald-200/80"
                              : isKycSubmitted
                                ? "bg-blue-50 text-blue-700 border border-blue-200/80"
                                : "bg-amber-50 text-amber-700 border border-amber-200/80"
                          }`}
                        >
                          {isKycVerified
                            ? "Verified"
                            : isKycSubmitted
                              ? "Under Review"
                              : kycStatus.replaceAll("_", " ")}
                        </span>
                      </td>

                      {/* Action Button */}
                      <td className="py-4 px-5 text-center align-middle">
                        <button
                          type="button"
                          onClick={() => navigate(`/admin/users/${m.id}`)}
                          className="admin-glass-control inline-flex size-10 items-center justify-center rounded-full border border-white text-slate-700 transition hover:bg-white/90 focus-visible:outline-2 focus-visible:outline-blue-600"
                          title="Open user profile"
                          aria-label={`Open ${m.name || "customer"} profile`}
                        >
                          <Settings
                            className="h-4 w-4 text-black"
                            aria-hidden="true"
                          />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        {directoryPagination && (
          <CustomerDirectoryPagination
            pagination={directoryPagination}
            onPageChange={onPageChange}
          />
        )}
      </div>
    </div>
  );
}

export default AdminUserTable;
