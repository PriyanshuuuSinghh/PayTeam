import { useEffect, useRef, useState } from "react";
import { useBlocker } from "react-router-dom";
import { toast } from "sonner";
import { getSessionTag } from "../../../api/sessionState";
import { useReadApi } from "../../../hooks/useReadApi.js";
import {
  getPublicationReview,
  publishSchemeVersion,
  savePricingDraft,
} from "../schemeApi.js";
import {
  STANDARD_PAYIN_GATEWAYS,
  STANDARD_PAYIN_OPERATORS,
} from "../schemeConfig.js";
import {
  newOperatorPricing,
  operatorPricingPayload,
  validCoinsMultiplier,
} from "../utils/pricingWorkspace.js";
import { schemeManagerError } from "../utils/schemeErrors.js";

export function useSchemePricing({
  service,
  historical,
  reloadService,
  updateService,
}) {
  const schemeId = service.scheme.id;
  const [editing, setEditing] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [advancedDirty, setAdvancedDirty] = useState(false);
  const [error, setError] = useState(null);
  const [retry, setRetry] = useState(null);
  const [busy, setBusy] = useState(false);
  const [credential] = useState(() => getSessionTag());
  const pending = useRef(false);
  const operatorPending = useRef(false);
  const focusOperator = useRef(null);
  const approved = service.operators.filter((operator) => operator.approved);
  const dmt = service.serviceCode === "DMT";
  const standardPayin =
    !historical &&
    STANDARD_PAYIN_GATEWAYS.has(service.integration?.gatewayCode);
  const legacyActive = standardPayin
    ? service.operators.filter(
        (operator) =>
          operator.approved &&
          !STANDARD_PAYIN_OPERATORS.includes(operator.code),
      )
    : [];
  const operators = historical
    ? service.operators.filter(
        (operator) => operator.approved || operator.pricing,
      )
    : standardPayin
      ? STANDARD_PAYIN_OPERATORS.flatMap((code) =>
          service.operators.filter((operator) => operator.code === code),
        )
      : service.operators.filter(
          (operator) => operator.code !== "PG5_CHECKOUT",
        );
  const pendingTransition =
    standardPayin &&
    (legacyActive.length > 0 ||
      operators.some((operator) => !operator.approved) ||
      service.integration?.activationReady === true);
  const dirty = Boolean(editing) || advancedDirty;
  const separate = service.integration?.status === "managed_separately";
  const editable = !historical && !separate;
  const versionId = service.version?.id;
  const review = useReadApi({
    key: ["publication-review", schemeId, versionId],
    load: ({ signal }) => getPublicationReview(schemeId, versionId, signal),
    enabled: dialog?.type === "publish" && Boolean(service.version) && !retry,
  });
  const blocker = useBlocker(
    () =>
      getSessionTag() === credential &&
      (dirty || pending.current || operatorPending.current),
  );
  useEffect(() => {
    if (dialog || !focusOperator.current) return;
    const row = document.getElementById(`operator-${focusOperator.current}`);
    if (!row) return;
    focusOperator.current = null;
    row.scrollIntoView({ block: "nearest", inline: "nearest" });
    row.querySelector("select:enabled")?.focus();
  }, [dialog, service.operators]);
  useEffect(() => {
    if (
      blocker.state === "blocked" &&
      (pending.current || operatorPending.current)
    )
      blocker.reset();
  }, [blocker]);
  useEffect(() => {
    if (!dirty && !busy) return;
    const unload = (event) => {
      if (getSessionTag() !== credential) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", unload);
    return () => window.removeEventListener("beforeunload", unload);
  }, [dirty, busy, credential]);

  function change(operator, field, rule) {
    setError(null);
    setEditing((previous) => {
      const next = previous ?? {
        revision: service.revision,
        rows: {},
        baselines: {},
      };
      const baselines = Object.hasOwn(next.baselines, operator.id)
        ? next.baselines
        : {
            ...next.baselines,
            [operator.id]: JSON.stringify(operator.pricing),
          };
      const current =
        next.rows[operator.id] ?? newOperatorPricing(operator.pricing);
      return {
        ...next,
        baselines,
        rows: { ...next.rows, [operator.id]: { ...current, [field]: rule } },
      };
    });
  }
  function reloadConfiguration() {
    setEditing(null);
    setError(null);
    setRetry(null);
    setDialog(null);
    void reloadService();
  }
  const configurationFor = (operator) =>
    editing?.rows[operator.id] ?? newOperatorPricing(operator.pricing);
  const chargeFor = (operator) => configurationFor(operator).charge;
  const instantChargeFor = (operator) =>
    configurationFor(operator).instantCharge;
  const coinsMultiplierFor = (operator) =>
    configurationFor(operator).coinsMultiplier;

  async function submit(request) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      const workspace = request.kind === "draft";
      const result = workspace
        ? await savePricingDraft(schemeId, service.uuid, request.body)
        : await publishSchemeVersion(
            schemeId,
            request.versionId,
            request.body.reviewToken,
          );
      if (
        workspace
          ? typeof result?.revision !== "string" || result.uuid !== service.uuid
          : !["published", "retired"].includes(result?.status)
      )
        throw new Error("The write could not be confirmed.");
      if (getSessionTag() !== credential) return;
      if (workspace) {
        // Use the server-confirmed revision and cancel an older service read.
        updateService(result);
      }
      setRetry(null);
      const savedIds = new Set(request.body.rows?.map((row) => row.operatorId));
      setEditing((previous) => {
        if (!previous || !workspace) return null;
        const remaining = Object.entries(previous.rows).filter(
          ([id]) => !savedIds.has(id),
        );
        if (!remaining.length) return null;
        const unchanged = remaining.every(([id]) => {
          const operator = result.operators.find((item) => item.id === id);
          return (
            operator?.configurable &&
            JSON.stringify(operator.pricing) === previous.baselines[id]
          );
        });
        return {
          revision: unchanged ? result.revision : previous.revision,
          rows: Object.fromEntries(remaining),
          baselines: Object.fromEntries(
            remaining.map(([id]) => [id, previous.baselines[id]]),
          ),
        };
      });
      setDialog(null);
      if (!workspace) await reloadService();
      if (getSessionTag() === credential) {
        toast.success(workspace ? "Changes saved." : "Publication confirmed.");
        if (!workspace && result.operatorWarnings?.length)
          toast.info(
            "Prices are published. Existing checkout methods are preserved until the provider is ready.",
          );
      }
    } catch (failure) {
      const status = failure.response?.status;
      const uncertain = !status || status === 408 || status >= 500;
      const operatorId = failure.response?.data?.errors?.[0]?.operatorId;
      const operator = operators.find((item) => item.id === operatorId);
      setRetry(uncertain ? request : null);
      setError({
        message: uncertain
          ? "The result could not be confirmed. Retry the same request or reload the saved configuration."
          : [operator?.name, schemeManagerError(failure)]
              .filter(Boolean)
              .join(": "),
        stale: ["SCHEME_WORKSPACE_STALE", "SCHEME_REVIEW_STALE"].includes(
          failure.response?.data?.code,
        ),
      });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function save({ status, operatorId } = {}) {
    const rows = Object.entries(editing?.rows ?? {}).filter(
      ([id]) => !operatorId || id === operatorId,
    );
    if (
      rows.some(
        ([, config]) => !config.charge.type || !config.instantCharge.type,
      )
    ) {
      setError({
        message:
          "Choose a service and instant charge type for each edited operator.",
      });
      return;
    }
    if (
      rows.some(([, config]) => !validCoinsMultiplier(config.coinsMultiplier))
    ) {
      setError({
        message:
          "Enter a Coins value of zero or more with up to four decimal places for each edited operator.",
      });
      return;
    }
    void submit({
      kind: "draft",
      body: {
        revision: editing?.revision ?? service.revision,
        rows: rows.map(([id, config]) => ({
          operatorId: id,
          ...operatorPricingPayload(config),
        })),
        ...(status === undefined ? {} : { status }),
      },
    });
  }

  async function operatorAdded(result) {
    if (getSessionTag() !== credential) return;
    await reloadService();
    if (getSessionTag() !== credential) return;
    focusOperator.current = result.operatorId;
    setDialog(null);
    if (getSessionTag() === credential)
      toast.success(
        result.approved
          ? "Payment method approved. Save its pricing and publish the scheme."
          : result.added
            ? `Operator linked for configuration (${result.operatorCode ?? "unapproved"}). Customer availability requires gateway approval.`
            : "Operator is already linked to this service.",
      );
  }

  const enabled = service.status === 1;
  const preparing = service.integration?.pricingPreparationAllowed === true;
  const requiredOperators =
    service.integration?.gatewayCode === "SILVER_PG_1" && preparing
      ? STANDARD_PAYIN_OPERATORS.map((code) =>
          operators.find((operator) => operator.code === code),
        )
      : approved;
  const activationBlockers = !enabled
    ? [
        service.catalogueStatus !== 1 &&
          "The master catalogue service is inactive.",
        service.integration?.status !== "configured" &&
          !preparing &&
          "The gateway configuration is unavailable.",
        (!requiredOperators.length ||
          requiredOperators.some((operator) => !operator?.pricing)) &&
          "Save pricing for every required operator before enabling this service.",
      ].filter(Boolean)
    : [];
  if (separate)
    activationBlockers.push("Add Money availability is managed separately.");
  const disabled = busy || Boolean(retry);

  function openPublication() {
    setError(null);
    setDialog({ type: "publish" });
  }

  function closeWriteDialog() {
    if (!pending.current) setDialog(null);
  }

  function publish() {
    void submit({
      kind: "publication",
      versionId,
      body: { reviewToken: review.data.token },
    });
  }

  return {
    operators,
    editing,
    editable,
    dmt,
    standardPayin,
    pendingTransition,
    preparing,
    dirty,
    enabled,
    activationBlockers,
    dialog,
    setDialog,
    disabled,
    busy,
    error,
    retry,
    review,
    closeWriteDialog,
    openPublication,
    publish,
    retryRequest: () => submit(retry),
    blocker,
    change,
    chargeFor,
    instantChargeFor,
    coinsMultiplierFor,
    save,
    reloadConfiguration,
    operatorAdded,
    setAdvancedDirty,
    setOperatorPending: (value) => {
      operatorPending.current = value;
    },
  };
}
