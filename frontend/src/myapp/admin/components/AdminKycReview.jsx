import FormDialog from "../../../components/workspace/FormDialog";
import React, { useEffect, useRef, useState } from "react";
import { useReadApi, refreshAdminData } from "../../../hooks/useReadApi.js";
import { useAdminMetric } from "../hooks/useAdminMetric";
import { useKycReviewDay } from "../hooks/useKycReviewDay";
import KycReviewSummary from "./KycReviewSummary";
import KycSelfieAvatar from "./KycSelfieAvatar";
import { findKycSelfiePreviewAsset } from "./kycSelfiePreview";
import { kycReviewCards } from "./kycReviewViews";
import "./adminKycReviewDialog.css";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Camera,
  ExternalLink,
  FileCheck2,
  FileText,
  Filter,
  Loader2,
  Image as ImageIcon,
  RefreshCw,
  ShieldX,
  Video,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { useSearchParams } from "react-router-dom";
import {
  approveAdminKyc,
  getAdminKycDetails,
  getAdminKycDocument,
  getKycReviewSummary,
  listAdminKycApplications,
  rejectAdminKyc,
} from "../services/adminKycApi";

const FILTERS = [
  { value: "pending", label: "Pending" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
];
const REVIEWABLE_STATUSES = ["submitted", "under_review"];

const statusStyles = {
  submitted: "bg-blue-50 text-blue-700 border-blue-200/80",
  under_review: "bg-amber-50 text-amber-700 border-amber-200/80",
  approved: "bg-emerald-50 text-emerald-700 border-emerald-200/80",
  rejected: "bg-rose-50 text-rose-700 border-rose-200/80",
  completed: "bg-emerald-50 text-emerald-700 border-emerald-200/80",
  verified: "bg-emerald-50 text-emerald-700 border-emerald-200/80",
  pending: "bg-slate-100 text-slate-600 border-slate-200",
};

const pretty = (value) =>
  value == null || value === ""
    ? "—"
    : String(value)
        .replaceAll("_", " ")
        .replace(/\b\w/g, (letter) => letter.toUpperCase());

const formatDate = (value) => {
  if (!value) return "—";
  const result = new Date(value);
  return Number.isNaN(result.getTime())
    ? "—"
    : result.toLocaleString("en-IN", {
        dateStyle: "medium",
        timeStyle: "short",
      });
};
const dialogDate = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  dateStyle: "medium",
  timeStyle: "short",
});
function formatReviewDate(value) {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime())
    ? `${dialogDate.format(date)} IST`
    : "";
}

const identityTypes = [
  ["pan", "PAN"],
  ["aadhaar", "Aadhaar"],
];
const mediaTypes = [
  ["consent_video", "Consent video", Video],
  ["shop_image", "Shop image", ImageIcon],
  ["selfie", "Selfie", Camera],
];

const errorText = (error) =>
  error?.response?.data?.message || "Something went wrong. Please try again.";
const panel = "admin-glass-card rounded-2xl border overflow-hidden";
const secondaryButton =
  "admin-glass-control inline-flex items-center justify-center gap-2 rounded-xl border border-white px-3.5 py-2 text-sm font-semibold text-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50";
const primaryButton =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50";

function StatusBadge({ status }) {
  const normalized = String(status || "pending").toLowerCase();
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold capitalize whitespace-nowrap ${statusStyles[normalized] || statusStyles.pending}`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${normalized === "approved" || normalized === "completed" || normalized === "verified" ? "bg-emerald-500" : normalized === "rejected" ? "bg-rose-500" : normalized === "submitted" ? "bg-blue-500" : normalized === "under_review" ? "bg-amber-500" : "bg-slate-400"}`}
      />
      {pretty(status || "pending")}
    </span>
  );
}

function identityRecord(verifications, type) {
  // The API orders verification records oldest first. The existing KYC workflow
  // uses verified evidence when present, otherwise show the latest attempt.
  return (
    verifications.findLast(
      (item) => item.verification_type === type && item.status === "verified",
    ) ?? verifications.findLast((item) => item.verification_type === type)
  );
}

const evidenceRow = "flex items-center justify-between gap-3 py-1.5";
const evidenceTitle = "text-sm font-bold text-slate-900";
const evidenceNote = "break-words text-xs text-slate-600";

function ReviewEvidence({ details, onOpenDocument }) {
  const { bankAccount: bank, verifications = [], media = [] } = details;

  return (
    <div className="divide-y divide-slate-200">
      <section className="py-3">
        <h3 className={evidenceTitle}>Identity verification</h3>
        {identityTypes.map(([type, label]) => {
          const item = identityRecord(verifications, type);
          return (
            <div className={evidenceRow} key={type}>
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="text-sm font-medium text-slate-800">
                  {label}
                </span>
                <span className={evidenceNote}>
                  {item?.masked_identifier ||
                    (item ? "—" : "No verification record")}
                </span>
              </div>
              {item?.status && <StatusBadge status={item.status} />}
            </div>
          );
        })}
      </section>

      <section className="py-3">
        <h3 className={evidenceTitle}>Bank account</h3>
        {bank ? (
          <>
            <div className={evidenceRow}>
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="break-words text-sm font-medium text-slate-800">
                  {bank.bank_name || "Bank name unavailable"}
                </span>
                {bank.account_number_last4 && (
                  <span className="whitespace-nowrap text-xs text-slate-600">
                    •••• {bank.account_number_last4}
                  </span>
                )}
              </div>
              {bank.verification_status && (
                <StatusBadge status={bank.verification_status} />
              )}
            </div>
            <p className={evidenceNote}>
              Account holder: {bank.account_holder_name || "—"}
            </p>
          </>
        ) : (
          <p className={`${evidenceNote} mt-2`}>
            No bank account details available.
          </p>
        )}
      </section>

      <section className="py-3">
        <h3 className={evidenceTitle}>Uploaded media</h3>
        {mediaTypes.map(([type, label, Icon]) => {
          // The API orders uploads newest first. Exclude rejected media as the
          // current evidence, matching how KYC identifies active uploads.
          const item = media.find(
            (asset) =>
              asset.asset_type === type &&
              (asset.status === "uploaded" || asset.status === "verified"),
          );
          const unavailable =
            !item && media.some((asset) => asset.asset_type === type);
          return (
            <div key={type} className={evidenceRow}>
              <span className="inline-flex min-w-0 items-center gap-2 text-sm font-medium text-slate-800">
                <Icon
                  aria-hidden="true"
                  className="size-4 shrink-0 text-slate-500"
                />{" "}
                {label}
              </span>
              {item ? (
                <button
                  type="button"
                  className="kyc-review-attachment inline-flex shrink-0 items-center gap-1.5 rounded-md px-1 py-1.5 text-xs font-semibold"
                  onClick={() => onOpenDocument(item.id)}
                  aria-label={`Open securely: ${label} (opens in a new tab)`}
                >
                  Open securely{" "}
                  <ExternalLink aria-hidden="true" className="size-3.5" />
                </button>
              ) : (
                <span className={evidenceNote}>
                  {unavailable ? "Unavailable" : "Not uploaded"}
                </span>
              )}
            </div>
          );
        })}
      </section>
    </div>
  );
}

export default function AdminKycReview() {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeCard = kycReviewCards.find(
    ({ view }) => view === searchParams.get("view"),
  );
  const view = activeCard?.view;
  const filter =
    FILTERS.find(({ value }) => value === searchParams.get("status")) ??
    FILTERS[0];
  const status = view ? undefined : filter.value;
  const activeLabel = activeCard?.title ?? filter.label;
  const from = view ? null : searchParams.get("from");
  const to = view ? null : searchParams.get("to");
  const step = view ? null : searchParams.get("step");
  const isCohort = Boolean(from && to);
  const userId = searchParams.get("userId");
  const page = Math.max(1, Number(searchParams.get("page")) || 1);
  const [selectedId, setSelectedId] = useState(null);
  const [reason, setReason] = useState("");
  const [decision, setDecision] = useState(null);
  const [busy, setBusy] = useState(false);
  const [needsStatusCheck, setNeedsStatusCheck] = useState(false);
  const [refreshIssue, setRefreshIssue] = useState(null);
  const [refreshingSavedDecision, setRefreshingSavedDecision] = useState(false);
  const submitting = useRef(false);
  const reviewTrigger = useRef(null);
  const statusControl = useRef(null);
  const reviewDay = useKycReviewDay();
  const isReviewedToday = view === "reviewed-today";
  const summary = useAdminMetric("kyc-review-summary", getKycReviewSummary, {
    params: reviewDay,
  });

  const list = useReadApi({
    key: [
      "admin-kyc",
      "list",
      view,
      status,
      from,
      to,
      step,
      userId,
      page,
      isReviewedToday ? reviewDay : null,
    ],
    load: ({ signal }) =>
      listAdminKycApplications(
        {
          ...(userId ? { userId } : view ? { view } : { status }),
          ...(!userId && isCohort
            ? { from, to, ...(step ? { step } : {}) }
            : {}),
          page,
          limit: 10,
        },
        signal,
      ),
  });
  const detail = useReadApi({
    key: ["admin-kyc", "case", selectedId],
    enabled: selectedId != null,
    load: ({ signal }) => getAdminKycDetails(selectedId, signal),
  });
  const applications = Array.isArray(list.data?.applications)
    ? list.data.applications
    : null;
  const listReady = list.data !== undefined && !list.failed;
  useEffect(() => {
    if (!userId || !listReady || selectedId != null) return;
    const matching = applications?.find(
      (item) => String(item.user_id) === String(userId),
    );
    if (matching) setSelectedId(matching.case_id);
  }, [userId, listReady, applications, selectedId]);
  const pagination = list.data?.pagination ?? {};
  const loading = list.loading;
  const listError = list.error ? errorText(list.error) : "";
  const details = [401, 403].includes(detail.error?.response?.status)
    ? null
    : detail.data;
  const detailLoading = detail.loading;
  const totalPages = pagination.totalPages;
  useEffect(() => {
    if (
      !listReady ||
      list.fetching ||
      list.failed ||
      !Number.isInteger(totalPages)
    )
      return;
    const lastPage = Math.max(1, totalPages);
    if (page <= lastPage) return;
    const next = new URLSearchParams(searchParams);
    if (lastPage === 1) next.delete("page");
    else next.set("page", String(lastPage));
    setSearchParams(next, { replace: true });
  }, [
    listReady,
    list.fetching,
    list.failed,
    page,
    totalPages,
    searchParams,
    setSearchParams,
  ]);
  const refresh = () => {
    void list.refresh();
    void summary.retry();
  };

  const closeCase = () => {
    if (submitting.current) return;
    if (!reviewTrigger.current?.isConnected)
      reviewTrigger.current = statusControl.current;
    closeCaseAfterDecision();
    // A profile-launched review is scoped by userId. Remove that scope when the
    // reviewer closes the application, otherwise the effect above reopens it.
    if (userId) {
      const next = new URLSearchParams(searchParams);
      next.delete("userId");
      setSearchParams(next, { replace: true });
    }
  };
  const openCase = (caseId, trigger) => {
    reviewTrigger.current = trigger;
    setSelectedId(caseId);
    setDecision(null);
    setReason("");
    setNeedsStatusCheck(false);
  };

  function setPage(update) {
    const value = update(page);
    const next = new URLSearchParams(searchParams);
    if (value > 1) next.set("page", String(value));
    else next.delete("page");
    setSearchParams(next);
  }

  function selectView(nextView) {
    const next = new URLSearchParams(searchParams);
    for (const key of ["status", "page", "from", "to", "step", "q"])
      next.delete(key);
    next.set("view", nextView);
    setSearchParams(next);
  }

  function selectStatus(nextStatus) {
    const next = new URLSearchParams(searchParams);
    next.delete("view");
    next.delete("page");
    next.delete("q");
    next.set("status", nextStatus);
    setSearchParams(next);
  }

  const viewDocument = async (assetId) => {
    // Open the tab from the click event to avoid popup blocking after the API response.
    const tab = window.open("about:blank", "_blank");
    if (tab) tab.opener = null;
    try {
      const result = await getAdminKycDocument(selectedId, assetId);
      if (!result?.documentUrl || !/^https:\/\//i.test(result.documentUrl)) {
        throw new Error("Secure document link is unavailable.");
      }
      if (tab) tab.location.replace(result.documentUrl);
      else
        toast.error(
          "Your browser blocked the document tab. Allow popups and try again.",
        );
    } catch (error) {
      tab?.close();
      toast.error(
        error?.response
          ? errorText(error)
          : error?.message || "Unable to open document.",
      );
    }
  };

  async function refreshDecisionData(caseId, { confirmed = false } = {}) {
    // Closed cases are not cached. Refresh the visible list and summary only.
    const results = await Promise.all([list.refresh(), summary.retry()]);
    const failed = results.some((result) => Boolean(result?.error));

    if (confirmed) setRefreshIssue(failed ? caseId : null);
    return !failed;
  }

  async function retrySavedRefresh() {
    if (refreshingSavedDecision || refreshIssue == null) return;
    setRefreshingSavedDecision(true);
    try {
      await refreshDecisionData(refreshIssue, { confirmed: true });
    } finally {
      setRefreshingSavedDecision(false);
    }
  }

  async function checkDecisionStatus(caseId) {
    const result = await detail.refresh();
    const currentStatus = result.data?.application?.kyc_status;
    if (result.error || result.aborted || !currentStatus) {
      toast.error(
        "Could not check the application status. Check it again before submitting a decision.",
      );
      return;
    }
    setNeedsStatusCheck(false);
    if (REVIEWABLE_STATUSES.includes(currentStatus)) {
      toast.info(
        "The application is still awaiting review. You can try again.",
      );
    } else {
      toast.info(
        `The application is now ${pretty(currentStatus).toLowerCase()}.`,
      );
      void refreshDecisionData(caseId);
    }
  }

  async function retryStatusCheck() {
    if (!selectedId || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      await checkDecisionStatus(selectedId);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const submitDecision = async () => {
    if (
      !decision ||
      submitting.current ||
      !selectedId ||
      needsStatusCheck ||
      detail.fetching ||
      detail.failed
    )
      return;
    const trimmedReason = reason.trim();
    if (
      decision === "reject" &&
      (trimmedReason.length < 1 || trimmedReason.length > 500)
    ) {
      toast.error("Please enter a rejection reason of 1–500 characters.");
      return;
    }
    submitting.current = true;
    setBusy(true);
    const caseId = selectedId;
    const expectedStatus = decision === "approve" ? "approved" : "rejected";
    try {
      const result =
        decision === "approve"
          ? await approveAdminKyc(caseId)
          : await rejectAdminKyc(caseId, trimmedReason);
      if (
        String(result?.caseId) !== String(caseId) ||
        result?.status !== expectedStatus
      ) {
        throw new Error("The server did not confirm the KYC decision");
      }
    } catch (error) {
      try {
        const responseStatus = error.response?.status;
        if (
          !responseStatus ||
          responseStatus === 409 ||
          responseStatus === 408 ||
          responseStatus >= 500
        ) {
          setNeedsStatusCheck(true);
          toast.error(
            responseStatus === 409
              ? errorText(error)
              : "The decision could not be confirmed. Checking the application status.",
          );
          await checkDecisionStatus(caseId);
        } else {
          toast.error(errorText(error));
        }
      } finally {
        submitting.current = false;
        setBusy(false);
      }
      return;
    }

    // The server confirmed the decision. No cached case remains after closing.
    reviewTrigger.current = statusControl.current;
    closeCaseAfterDecision();
    if (userId) {
      const next = new URLSearchParams(searchParams);
      next.delete("userId");
      setSearchParams(next, { replace: true });
    }
    submitting.current = false;
    setBusy(false);
    window.dispatchEvent(new Event("payteam:kyc-reviewed"));
    toast.success(
      decision === "approve"
        ? "KYC application approved."
        : "KYC application rejected.",
    );
    void refreshDecisionData(caseId, { confirmed: true });
    refreshAdminData("metric:accounts", "metric:kyc-queue", "metric:insights");
  };

  const closeCaseAfterDecision = () => {
    setSelectedId(null);
    setDecision(null);
    setReason("");
    setNeedsStatusCheck(false);
  };

  const application = details?.application;
  const selfiePreviewAsset = findKycSelfiePreviewAsset(details, selectedId);
  const actionable = REVIEWABLE_STATUSES.includes(application?.kyc_status);
  const decisionDisabled =
    busy || needsStatusCheck || detail.fetching || detail.failed;
  const submissionDate = formatReviewDate(application?.submitted_at);
  const confirmationFocus = useRef(null);
  useEffect(() => {
    if (actionable && decision) confirmationFocus.current?.focus();
  }, [actionable, decision]);

  return (
    <section className="admin-glass-workview mx-auto max-w-7xl space-y-4 pb-8">
      {/* Match the existing AquaPay dashboard's breadcrumb and title rhythm. */}
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <div className="mb-1 flex items-center gap-2 text-xs text-slate-400">
            <span>Admin</span>
            <span>/</span>
            <span className="font-semibold text-slate-700">KYC Compliance</span>
          </div>
          <h1 className="flex items-center gap-2 text-xl font-bold tracking-tight text-slate-900">
            KYC Applications
          </h1>
          <p className="mt-0.5 text-xs text-slate-400">
            Review merchant submissions and verify supporting information.
          </p>
        </div>
        <button
          type="button"
          className={secondaryButton}
          onClick={refresh}
          disabled={loading}
        >
          <RefreshCw
            className={`h-4 w-4 ${loading ? "motion-safe:animate-spin" : ""}`}
          />{" "}
          Refresh applications
        </button>
      </div>

      <KycReviewSummary
        data={summary.data}
        loading={summary.loading}
        failed={summary.failed}
        activeView={view}
        onSelect={selectView}
      />

      {refreshIssue != null && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950"
        >
          <span>
            The decision was saved. Some KYC data could not be refreshed.
          </span>
          <button
            type="button"
            className={secondaryButton}
            onClick={retrySavedRefresh}
            disabled={refreshingSavedDecision}
          >
            <RefreshCw
              className={`h-4 w-4 ${refreshingSavedDecision ? "motion-safe:animate-spin" : ""}`}
            />{" "}
            Retry refresh
          </button>
        </div>
      )}

      <div className={panel}>
        <div className="flex flex-col justify-between gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-center sm:p-5">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Merchant KYC Records
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Select an application to review its verification and document
              history.
            </p>
            {isCohort && step && (
              <p className="mt-1 text-xs text-slate-500">
                Completed through step {step}
              </p>
            )}
          </div>
          <span className="self-start rounded-xl border border-blue-200/80 bg-blue-50 px-3 py-2 text-xs font-bold text-blue-700 sm:self-auto">
            {loading || listError ? "—" : (pagination.total ?? "—")} Records
          </span>
        </div>
        <div className="admin-glass-workview-toolbar flex flex-wrap items-center justify-between gap-2 border-b p-3 sm:px-5">
          <p className="text-xs font-semibold text-slate-700">
            Showing {activeLabel}
          </p>
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <Filter className="h-4 w-4 text-slate-400" />
            <label htmlFor="admin-kyc-filter" className="font-medium">
              Status
            </label>
            <select
              ref={statusControl}
              id="admin-kyc-filter"
              value={status ?? ""}
              onChange={(event) => selectStatus(event.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 outline-none focus:border-blue-500"
            >
              <option value="" disabled>
                Select status
              </option>
              {FILTERS.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {listError && (
          <div
            role="alert"
            className="m-5 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-medium text-rose-700"
          >
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{listError}</span>
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-bold uppercase tracking-wider text-slate-500">
              <tr>
                <th className="min-w-[100px] px-5 py-3">Case ID</th>
                <th className="min-w-[230px] px-5 py-3">Merchant & Contact</th>
                <th className="min-w-[145px] px-5 py-3">KYC Status</th>
                <th className="min-w-[170px] px-5 py-3">Submitted</th>
                <th className="px-5 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {loading ? (
                <tr>
                  <td
                    colSpan={5}
                    className="px-5 py-12 text-center text-slate-400"
                  >
                    <Loader2 className="mx-auto mb-2 h-5 w-5 text-blue-600 motion-safe:animate-spin" />
                    Loading KYC applications...
                  </td>
                </tr>
              ) : listError && !(applications?.length ?? 0) ? (
                <tr>
                  <td colSpan={5} className="px-5 py-12 text-center">
                    <p className="text-sm font-semibold text-slate-700">
                      KYC applications are unavailable
                    </p>
                    <button
                      type="button"
                      className={`${secondaryButton} mt-3`}
                      onClick={refresh}
                    >
                      Retry loading applications
                    </button>
                  </td>
                </tr>
              ) : !(applications?.length ?? 0) ? (
                <tr>
                  <td colSpan={5} className="px-5 py-12 text-center">
                    <FileCheck2 className="mx-auto mb-2 h-8 w-8 text-slate-300" />
                    <p className="text-sm font-semibold text-slate-700">
                      No KYC applications match {activeLabel}
                    </p>
                    <p className="mt-1 text-xs text-slate-400">
                      Choose another view or refresh the list.
                    </p>
                  </td>
                </tr>
              ) : (
                (applications ?? []).map((item) => (
                  <tr
                    key={item.case_id}
                    className="transition-colors hover:bg-slate-50/80"
                  >
                    <td className="px-5 py-4 font-bold text-slate-700">
                      #{item.case_id}
                    </td>
                    <td className="px-5 py-4">
                      <div className="font-semibold text-slate-800">
                        {item.name || "—"}
                      </div>
                      <div className="mt-1 max-w-[250px] truncate text-[11px] text-slate-400">
                        {item.email || item.mobile || "—"}
                      </div>
                    </td>
                    <td className="px-5 py-4">
                      <StatusBadge
                        status={item.decision_status ?? item.kyc_status}
                      />
                    </td>
                    <td className="whitespace-nowrap px-5 py-4 text-slate-500">
                      {formatDate(item.submitted_at)}
                    </td>
                    <td className="px-5 py-4 text-right">
                      <button
                        type="button"
                        onClick={(event) =>
                          openCase(item.case_id, event.currentTarget)
                        }
                        className={secondaryButton}
                      >
                        <FileText className="h-3.5 w-3.5" /> View details
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="flex flex-col justify-between gap-3 border-t border-slate-100 px-5 py-4 text-xs text-slate-500 sm:flex-row sm:items-center">
          <p>
            {loading || listError ? "—" : (pagination.total ?? "—")} total
            records · Page {pagination.page ?? page} of{" "}
            {Math.max(1, pagination.totalPages || 1)}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              className={secondaryButton}
              disabled={loading || !pagination.hasPreviousPage}
              onClick={() => setPage((current) => Math.max(1, current - 1))}
            >
              <ChevronLeft className="h-3.5 w-3.5" /> Previous
            </button>
            <button
              type="button"
              className={secondaryButton}
              disabled={loading || !pagination.hasNextPage}
              onClick={() => setPage((current) => current + 1)}
            >
              Next <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {selectedId != null && (
        <FormDialog
          title="Review KYC application"
          close={closeCase}
          returnFocusRef={reviewTrigger}
        >
          <div className="kyc-review-layout">
            <header className="kyc-review-header flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 sm:px-5">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <h2
                    id="kyc-review-title"
                    className="text-base font-bold text-slate-900 sm:text-lg"
                  >
                    Application #{selectedId}
                  </h2>
                  {application && (
                    <StatusBadge status={application.kyc_status} />
                  )}
                </div>
                <div className="mt-2 flex items-center gap-2.5">
                  <KycSelfieAvatar
                    key={`${selectedId}:${selfiePreviewAsset ?? "fallback"}`}
                    caseId={selectedId}
                    assetId={selfiePreviewAsset}
                    name={application?.name}
                  />
                  {application && (
                    <div className="min-w-0">
                      <p className="break-words text-sm font-semibold text-slate-800">
                        {application.name || "Merchant"}
                      </p>
                      {submissionDate && (
                        <p className="mt-0.5 text-xs text-slate-600">
                          Submitted{" "}
                          <time dateTime={application.submitted_at}>
                            {submissionDate}
                          </time>
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </div>
              <button
                type="button"
                aria-label="Close review"
                disabled={busy}
                onClick={closeCase}
                className="shrink-0 rounded-xl p-2 text-slate-600 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50"
              >
                <X aria-hidden="true" className="h-5 w-5" />
              </button>
            </header>

            <div className="kyc-review-body px-4 sm:px-5">
              {detail.failed && (
                <div className="space-y-2 py-3 text-sm">
                  <p role="alert">{errorText(detail.error)}</p>
                  {!needsStatusCheck && (
                    <button
                      type="button"
                      className={secondaryButton}
                      disabled={detail.fetching}
                      onClick={() => void detail.refresh()}
                    >
                      Retry loading details
                    </button>
                  )}
                </div>
              )}
              {detailLoading && (
                <div className="flex justify-center gap-2 py-10 text-xs text-slate-600">
                  <Loader2 className="h-4 w-4 text-blue-600 motion-safe:animate-spin" />{" "}
                  Loading application details...
                </div>
              )}
              {needsStatusCheck && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 py-3 text-sm text-amber-800">
                  <p role="status">
                    {busy
                      ? "Checking application status…"
                      : "Check the current application status before trying again."}
                  </p>
                  <button
                    type="button"
                    className={secondaryButton}
                    disabled={busy}
                    onClick={retryStatusCheck}
                  >
                    Check application status
                  </button>
                </div>
              )}
              {application && (
                <ReviewEvidence
                  details={details}
                  onOpenDocument={viewDocument}
                />
              )}
              {application?.rejection_reason && (
                <section className="space-y-1 border-t border-slate-200 py-3">
                  <h3 className="text-sm font-bold text-rose-700">
                    Rejection reason
                  </h3>
                  <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-700">
                    {application.rejection_reason}
                  </p>
                </section>
              )}
              {actionable && decision && (
                <section className="space-y-2 border-t border-slate-200 py-3">
                  <h3
                    ref={decision === "approve" ? confirmationFocus : undefined}
                    tabIndex={decision === "approve" ? -1 : undefined}
                    className="text-sm font-bold text-slate-900"
                  >
                    Confirm {decision === "approve" ? "approval" : "rejection"}{" "}
                    for application #{selectedId}?
                  </h3>
                  {decision === "reject" && (
                    <div>
                      <label
                        htmlFor="admin-kyc-reason"
                        className="mb-1 block text-xs font-semibold text-slate-700"
                      >
                        Rejection reason{" "}
                        <span className="text-rose-600">*</span>
                      </label>
                      <textarea
                        ref={confirmationFocus}
                        id="admin-kyc-reason"
                        rows={3}
                        maxLength={500}
                        required
                        value={reason}
                        disabled={busy}
                        onChange={(event) => setReason(event.target.value)}
                        placeholder="Explain why this application is being rejected..."
                        className="w-full rounded-xl border border-slate-300 bg-white p-2.5 text-xs text-slate-800 focus-visible:outline-2 focus-visible:outline-blue-600"
                      />
                      <p className="mt-1 text-right text-[11px] text-slate-500">
                        {reason.length}/500 characters
                      </p>
                    </div>
                  )}
                </section>
              )}
            </div>

            {application && (
              <footer className="kyc-review-footer flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 px-4 py-3 sm:px-5">
                {actionable ? (
                  decision ? (
                    <>
                      <button
                        type="button"
                        className={secondaryButton}
                        disabled={busy}
                        onClick={() => {
                          setDecision(null);
                          setReason("");
                        }}
                      >
                        <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />{" "}
                        Cancel
                      </button>
                      <button
                        type="button"
                        className={`${primaryButton} ${decision === "approve" ? "kyc-review-approve" : "kyc-review-reject"}`}
                        onClick={submitDecision}
                        disabled={
                          decisionDisabled ||
                          (decision === "reject" && !reason.trim())
                        }
                        aria-busy={busy}
                      >
                        {busy ? (
                          <Loader2
                            aria-hidden="true"
                            className="h-4 w-4 motion-safe:animate-spin"
                          />
                        ) : (
                          <span aria-hidden="true" className="h-4 w-4" />
                        )}
                        {decision === "approve"
                          ? "Confirm approval"
                          : "Confirm rejection"}
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className={`${primaryButton} kyc-review-reject`}
                        disabled={decisionDisabled}
                        onClick={() => setDecision("reject")}
                      >
                        <ShieldX aria-hidden="true" className="h-4 w-4" />{" "}
                        Reject
                      </button>
                      <button
                        type="button"
                        className={`${primaryButton} kyc-review-approve`}
                        disabled={decisionDisabled}
                        onClick={() => setDecision("approve")}
                      >
                        <CheckCircle2 aria-hidden="true" className="h-4 w-4" />{" "}
                        Approve
                      </button>
                    </>
                  )
                ) : ["approved", "rejected"].includes(
                    application.kyc_status,
                  ) ? (
                  <>
                    <span className="text-xs font-semibold text-slate-600">
                      Decision saved
                    </span>
                    <StatusBadge status={application.kyc_status} />
                  </>
                ) : (
                  <p className="text-xs text-slate-600">
                    This application is not currently eligible for an admin
                    review decision.
                  </p>
                )}
              </footer>
            )}
          </div>
        </FormDialog>
      )}
    </section>
  );
}
