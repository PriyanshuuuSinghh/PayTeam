import { getSessionTag } from "../../../api/sessionState";
import { lazy, useEffect, useRef, useState } from "react";
import { useReadApi } from "../../../hooks/useReadApi.js";
import { Info, Plus } from "lucide-react";
import { Link, useBlocker, useLocation } from "react-router-dom";
import { toast } from "sonner";
import FormDialog from "../../../components/workspace/FormDialog";
import ConfirmModal from "../../../components/feedback/ConfirmModal";
import AdminPageBoundary from "../AdminPageBoundary";
import {
  readSchemeManager,
  schemeManagerError,
  writeSchemeManager,
} from "../services/schemeManagerApi";
import {
  describePricing,
  newOperatorPricing,
  newRule,
  operatorPricingPayload,
  validCoinsMultiplier,
} from "../services/pricingWorkspace";

const AdvancedPricing = lazy(() => import("./SchemePricingEditor"));
const AddOperator = lazy(() => import("../modals/AddSchemeOperatorModal"));
const hasLegacyCashback = ({ pricing }) =>
  Boolean(pricing?.cashback && pricing.cashback.type !== "disabled");
const STANDARD_PAYIN_GATEWAYS = new Set([
  "SILVER_PG_1",
  "SILVER_PG_2",
  "SILVER_PG_3",
  "SILVER_PG_5",
  "PREMIUM_PG_3",
]);
const STANDARD_PAYIN_OPERATORS = ["UPI", "VISA", "RUPAY", "MASTERCARD", "CORPORATE"];

function PricingFields({ operator, rule, setRule, disabled, advanced, fixed = false }) {
  // Previously saved caps still affect the server calculation. Show them only
  // when present; this UI cleanup must not silently change existing rates.
  const savedCaps =
    rule.type && rule.type !== "disabled"
      ? [
          rule.minimum != null && rule.minimum !== "" ? `Min ₹${rule.minimum}` : null,
          rule.maximum != null && rule.maximum !== "" ? `Max ₹${rule.maximum}` : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : "";
  return (
    <>
      <td>
        <select
          aria-label={`${operator} Service Charge Type`}
          value={rule.type}
          disabled={disabled}
          onChange={(event) => setRule(newRule(event.target.value))}
        >
          <option value="" disabled>
            Not set
          </option>
          <option value="disabled">No charge</option>
          <option value="flat">Flat</option>
          {!fixed && (
            <>
              <option value="percentage">Percentage</option>
              <option value="slab">Slab</option>
            </>
          )}
        </select>
      </td>
      <td>
        <div className="scheme-charge-cell">
          {rule.type === "slab" ? (
            <button
              type="button"
              className="scheme-button scheme-button--secondary scheme-range-button"
              aria-label={`Edit service charge ranges for ${operator}`}
              disabled={disabled}
              onClick={advanced}
            >
              Edit ranges ({rule.slabs.length})
            </button>
          ) : ["flat", "percentage"].includes(rule.type) ? (
            <input
              aria-label={`${operator} Service Charge (${rule.type === "flat" ? "INR" : "%"})`}
              inputMode="decimal"
              value={rule.value}
              disabled={disabled}
              onChange={(event) => setRule({ ...rule, value: event.target.value })}
            />
          ) : (
            <input
              aria-label={`${operator} Service Charge`}
              disabled
              value={rule.type === "disabled" ? "0" : ""}
              placeholder="Not set"
            />
          )}
          {savedCaps && (
            <small className="scheme-manager__muted scheme-saved-caps">{savedCaps}</small>
          )}
        </div>
      </td>
    </>
  );
}

function InstantChargeFields({ operator, rule, setRule, disabled, fixed = false }) {
  const valueDisabled = disabled || rule.type === "disabled";
  return (
    <>
      <td>
        <select
          aria-label={`${operator} Instant Charge Type`}
          value={rule.type}
          disabled={disabled}
          onChange={(event) => setRule(newRule(event.target.value))}
        >
          <option value="disabled">No Charge</option>
          <option value="flat">Flat</option>
          {!fixed && <option value="percentage">Percentage</option>}
        </select>
      </td>
      <td>
        <input
          aria-label={`${operator} Instant Charge`}
          inputMode="decimal"
          value={rule.type === "disabled" ? "0" : rule.value}
          disabled={valueDisabled}
          placeholder={rule.type === "percentage" ? "%" : "INR"}
          onChange={(event) => setRule({ ...rule, value: event.target.value })}
        />
      </td>
    </>
  );
}

function CoinsField({ operator, value, onChange, disabled }) {
  return (
    <td>
      <input
        aria-label={`${operator} Coins value`}
        inputMode="decimal"
        value={value}
        disabled={disabled}
        aria-describedby="scheme-coins-help"
        onChange={(event) => onChange(event.target.value)}
      />
    </td>
  );
}

const COINS_HELP =
  "Coins are calculated by multiplying the payment amount by the Coins value configured for the user's scheme. For example, a Coins value of 0.5 awards 500 coins on a ₹1,000 payment.";

function VersionChanges({ review }) {
  const value = (status) => (status === null ? "Not linked" : status === 1 ? "Active" : "Inactive");
  return (
    <>
      <p className="text-sm">
        Publishing records the changes below for the entire scheme. Only approved operators can be
        used by customers.
      </p>
      {review.changes.length ? (
        <ul className="space-y-3">
          {review.changes.map((service) => (
            <li key={service.serviceId} className="scheme-rule text-sm">
              <strong>{service.serviceName}</strong>
              <ul className="mt-2 space-y-2">
                {service.changes.map((change) => (
                  <li key={change.operatorId ?? "status"}>
                    {change.operatorId ? (
                      <>
                        <strong>{change.operatorName}</strong>
                        <div>
                          Service charge: {describePricing(change.from?.charge)} →{" "}
                          {describePricing(change.to?.charge)}
                        </div>
                        <div>
                          Instant charge:{" "}
                          {describePricing(change.from?.instantCharge ?? newRule("disabled"))} →{" "}
                          {describePricing(change.to?.instantCharge ?? newRule("disabled"))}
                        </div>
                        <div>
                          Coins value: {change.from?.coinsMultiplier ?? "0.0000"} →{" "}
                          {change.to?.coinsMultiplier ?? "0.0000"}
                        </div>
                      </>
                    ) : (
                      <>
                        Availability: {value(change.from)} → {value(change.to)}
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      ) : (
        !review.blocker && (
          <p className="scheme-manager__muted text-sm">
            No differences in service availability or operator pricing.
          </p>
        )
      )}
    </>
  );
}

export default function ServicePricingWorkspace({
  service,
  path,
  historical,
  reloadService,
  updateService,
}) {
  const location = useLocation();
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
  const addButton = useRef(null);
  const approved = service.operators.filter((operator) => operator.approved);
  const dmt = service.serviceCode === "DMT";
  const standardPayin =
    !historical && STANDARD_PAYIN_GATEWAYS.has(service.integration?.gatewayCode);
  const legacyActive = standardPayin
    ? service.operators.filter(
        (operator) => operator.approved && !STANDARD_PAYIN_OPERATORS.includes(operator.code),
      )
    : [];
  const operators = historical
    ? service.operators.filter((operator) => operator.approved || operator.pricing)
    : standardPayin
      ? STANDARD_PAYIN_OPERATORS.flatMap((code) =>
          service.operators.filter((operator) => operator.code === code),
        )
      : service.operators.filter((operator) => operator.code !== "PG5_CHECKOUT");
  const pendingTransition =
    standardPayin &&
    (legacyActive.length > 0 ||
      operators.some((operator) => !operator.approved) ||
      service.integration?.activationReady === true);
  const dirty = Boolean(editing) || advancedDirty;
  const separate = service.integration?.status === "managed_separately";
  const editable = !historical && !separate;
  const versionPath = service.version && `/${schemeId}/versions/${service.version.id}`;
  const queryPath = versionPath && `${versionPath}/publication-review`;
  const review = useReadApi({
    key: ["publication-review", queryPath],
    load: ({ signal }) => readSchemeManager(queryPath, signal),
    enabled: dialog?.type === "publish" && Boolean(versionPath) && !retry,
  });
  const blocker = useBlocker(
    () => getSessionTag() === credential && (dirty || pending.current || operatorPending.current),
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
    if (blocker.state === "blocked" && (pending.current || operatorPending.current))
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
      const next = previous ?? { revision: service.revision, rows: {}, baselines: {} };
      const baselines = Object.hasOwn(next.baselines, operator.id)
        ? next.baselines
        : { ...next.baselines, [operator.id]: JSON.stringify(operator.pricing) };
      const current = next.rows[operator.id] ?? newOperatorPricing(operator.pricing);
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
  const instantChargeFor = (operator) => configurationFor(operator).instantCharge;
  const coinsMultiplierFor = (operator) => configurationFor(operator).coinsMultiplier;

  async function submit(request) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await writeSchemeManager(request.method, request.url, request.body);
      const workspace = request.method === "PUT";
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
        const remaining = Object.entries(previous.rows).filter(([id]) => !savedIds.has(id));
        if (!remaining.length) return null;
        const unchanged = remaining.every(([id]) => {
          const operator = result.operators.find((item) => item.id === id);
          return (
            operator?.configurable && JSON.stringify(operator.pricing) === previous.baselines[id]
          );
        });
        return {
          revision: unchanged ? result.revision : previous.revision,
          rows: Object.fromEntries(remaining),
          baselines: Object.fromEntries(remaining.map(([id]) => [id, previous.baselines[id]])),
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
          : [operator?.name, schemeManagerError(failure)].filter(Boolean).join(": "),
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
    if (rows.some(([, config]) => !config.charge.type || !config.instantCharge.type)) {
      setError({ message: "Choose a service and instant charge type for each edited operator." });
      return;
    }
    if (rows.some(([, config]) => !validCoinsMultiplier(config.coinsMultiplier))) {
      setError({
        message:
          "Enter a Coins value of zero or more with up to four decimal places for each edited operator.",
      });
      return;
    }
    void submit({
      method: "PUT",
      url: `${path}/pricing-draft`,
      body: {
        revision: editing?.revision ?? service.revision,
        rows: rows.map(([id, config]) => ({ operatorId: id, ...operatorPricingPayload(config) })),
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
      ? STANDARD_PAYIN_OPERATORS.map((code) => operators.find((operator) => operator.code === code))
      : approved;
  const activationBlockers = !enabled
    ? [
        service.catalogueStatus !== 1 && "The master catalogue service is inactive.",
        service.integration?.status !== "configured" &&
          !preparing &&
          "The gateway configuration is unavailable.",
        (!requiredOperators.length || requiredOperators.some((operator) => !operator?.pricing)) &&
          "Save pricing for every required operator before enabling this service.",
      ].filter(Boolean)
    : [];
  if (separate) activationBlockers.push("Add Money availability is managed separately.");
  const disabled = busy || Boolean(retry);
  const advanced =
    dialog?.type === "advanced"
      ? operators.find((operator) => operator.id === dialog.operatorId)
      : null;
  const errorNotice = error && (
    <div className="scheme-feedback scheme-feedback--error" role="alert">
      <p>{error.message}</p>
      {retry && (
        <button
          type="button"
          className="mt-2 underline"
          disabled={busy}
          onClick={() => submit(retry)}
        >
          Retry request
        </button>
      )}
      {(retry || error.stale) && (
        <button
          type="button"
          className="mt-2 ml-3 underline"
          disabled={busy}
          onClick={() => setDialog({ type: "reload" })}
        >
          Reload configuration
        </button>
      )}
    </div>
  );

  return (
    <section className="space-y-3">
      <header className="scheme-manager__header">
        <h1 className="text-2xl font-semibold">
          {service.scheme.name} ({schemeId}) / {service.name}
        </h1>
        {editable && !dmt && (
          <button
            type="button"
            className="scheme-button scheme-button--secondary"
            disabled={dirty || disabled}
            onClick={() => setDialog({ type: "status" })}
          >
            Pricing publication settings
          </button>
        )}
        {editable && !standardPayin && !dmt && (
          <button
            ref={addButton}
            type="button"
            className="scheme-button scheme-button--primary"
            aria-haspopup="dialog"
            disabled={dirty || disabled || service.catalogueStatus !== 1}
            onClick={() => setDialog({ type: "operator" })}
          >
            <Plus size={16} aria-hidden="true" /> Add Operator
          </button>
        )}
      </header>
      {!dialog && errorNotice}
      {preparing && (
        <p className="scheme-manager__muted text-sm" role="status">
          {service.integration?.activationReady
            ? "Enable and publish Silver 1 for the configured checkout environment. Unverified payment methods remain pending."
            : "Pricing preparation only. This gateway is disabled for customer payments until provider verification is complete."}
        </p>
      )}
      {pendingTransition && (
        <p className="scheme-manager__muted text-sm" role="status">
          {service.version?.status === "published"
            ? "Prices are published. Existing checkout methods remain in use until the provider supports the five-operator configuration."
            : "Save and publish all five operator prices. Publication applies the new mappings automatically when the provider configuration is ready."}
        </p>
      )}
      <div
        className="scheme-manager__surface scheme-table-wrap scheme-pricing-scroll"
        role="region"
        aria-label="Operator pricing"
        tabIndex={0}
      >
        <table className="scheme-table scheme-pricing-table">
          <thead>
            <tr>
              <th scope="col">Operator</th>
              <th scope="col">Service Charge Type</th>
              <th scope="col">Service Charge</th>
              <th scope="col">Instant Charge Type</th>
              <th scope="col">Instant Charge</th>
              {!dmt && (
                <th scope="col">
                  Coins{" "}
                  <details className="scheme-coins-help">
                    <summary aria-label="Coins information" title={COINS_HELP}>
                      <Info size={14} aria-hidden="true" />
                    </summary>
                    <span id="scheme-coins-help" role="tooltip">
                      {COINS_HELP}
                    </span>
                  </details>
                </th>
              )}
              <th scope="col">Action</th>
            </tr>
          </thead>
          <tbody>
            {operators.map((operator) => {
              const charge = chargeFor(operator);
              const instantCharge = instantChargeFor(operator);
              const canEdit = editable && operator.configurable && !hasLegacyCashback(operator);
              return (
                <tr key={operator.id} id={`operator-${operator.id}`}>
                  <th scope="row">
                    {operator.name}
                    {operator.pricingBasis && (
                      <small className="scheme-manager__muted block">{operator.pricingBasis}</small>
                    )}
                    {!operator.approved && !standardPayin && (
                      <small className="scheme-manager__muted block">
                        Unavailable to customers
                      </small>
                    )}
                  </th>
                  <PricingFields
                    operator={operator.name}
                    rule={charge}
                    fixed={dmt}
                    setRule={(rule) => change(operator, "charge", rule)}
                    disabled={!canEdit || disabled}
                    advanced={() => setDialog({ type: "advanced", operatorId: operator.id })}
                  />
                  {operator.code === "DMT_ACCOUNT_VERIFY" ? (
                    <td colSpan={2}>Not applicable</td>
                  ) : (
                    <InstantChargeFields
                      operator={operator.name}
                      rule={instantCharge}
                      fixed={dmt}
                      setRule={(rule) => change(operator, "instantCharge", rule)}
                      disabled={!canEdit || disabled}
                    />
                  )}
                  {!dmt && (
                    <CoinsField
                      operator={operator.name}
                      value={coinsMultiplierFor(operator)}
                      disabled={!canEdit || disabled}
                      onChange={(value) => change(operator, "coinsMultiplier", value)}
                    />
                  )}
                  <td>
                    {editable && (
                      <button
                        type="button"
                        className="scheme-button scheme-button--primary"
                        aria-label={`Submit ${operator.name}`}
                        disabled={!canEdit || disabled || !editing?.rows[operator.id]}
                        onClick={() => save({ operatorId: operator.id })}
                      >
                        Submit
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!operators.length && (
          <p className="scheme-empty" role="status">
            This service has no linked operators.
          </p>
        )}
      </div>
      <div className="scheme-workspace-toolbar">
        <div className="scheme-header-actions ml-auto">
          {dirty && (
            <span className="scheme-manager__muted text-sm" role="status">
              Unsaved changes
            </span>
          )}
          {historical && (
            <Link
              className="scheme-button scheme-button--secondary"
              to={location.pathname}
              state={{ ...location.state, openAvailability: false }}
            >
              Current configuration
            </Link>
          )}
          {editable && (
            <button
              className="scheme-button scheme-button--secondary"
              type="button"
              disabled={!dirty || disabled}
              onClick={() => save()}
            >
              Save
            </button>
          )}
          {editable && (
            <button
              className="scheme-button scheme-button--primary"
              type="button"
              disabled={
                dirty ||
                disabled ||
                (service.version?.status !== "draft" &&
                  !(service.version?.status === "published" && pendingTransition))
              }
              onClick={() => {
                setError(null);
                setDialog({ type: "publish" });
              }}
            >
              Publish
            </button>
          )}
        </div>
      </div>
      {advanced && (
        <AdminPageBoundary>
          <AdvancedPricing
            operator={advanced}
            charge={chargeFor(advanced)}
            onDirty={() => setAdvancedDirty(true)}
            onClose={() => {
              setAdvancedDirty(false);
              setDialog(null);
            }}
            onApply={(row) => {
              change(advanced, "charge", row);
              setAdvancedDirty(false);
              setDialog(null);
            }}
          />
        </AdminPageBoundary>
      )}
      {dialog?.type === "operator" && (
        <AdminPageBoundary>
          <AddOperator
            path={path}
            uuid={service.uuid}
            onPendingChange={(value) => {
              operatorPending.current = value;
            }}
            close={() => setDialog(null)}
            onAdded={operatorAdded}
            returnFocusRef={addButton}
          />
        </AdminPageBoundary>
      )}
      {dialog?.type === "status" && (
        <FormDialog
          title="Service availability"
          close={() => {
            if (!pending.current) setDialog(null);
          }}
        >
          <div className="scheme-manager__surface scheme-service-modal">
            <h2 className="text-lg font-semibold">
              {enabled
                ? "Exclude service from pricing publication?"
                : "Include service in pricing publication?"}
            </h2>
            <p className="text-sm">
              Use Active/Inactive on Manage Scheme to control live availability. This setting
              prepares the pricing version for publication; an explicit live toggle takes
              precedence. Provider and pricing checks still apply.
            </p>
            {activationBlockers.length > 0 && (
              <ul className="list-disc pl-5 text-sm">
                {activationBlockers.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            )}
            {errorNotice}
            <div className="scheme-form__actions">
              <button
                className="scheme-button scheme-button--secondary"
                type="button"
                disabled={busy}
                onClick={() => setDialog(null)}
              >
                Close
              </button>
              <button
                className="scheme-button scheme-button--primary"
                type="button"
                disabled={disabled || activationBlockers.length > 0}
                onClick={() => save({ status: enabled ? 0 : 1 })}
              >
                {enabled ? "Disable" : "Enable"}
              </button>
            </div>
          </div>
        </FormDialog>
      )}
      {dialog?.type === "publish" && (
        <FormDialog
          title="Review scheme publication"
          wide
          close={() => {
            if (!pending.current) setDialog(null);
          }}
        >
          <div className="scheme-manager__surface scheme-service-modal">
            <h2 className="text-lg font-semibold">Review scheme publication</h2>
            {review.fetching && !review.data && <p role="status">Loading publication review…</p>}
            {review.failed && (
              <div role="alert">
                {schemeManagerError(review.error)}{" "}
                {!retry && (
                  <button className="underline" type="button" onClick={() => review.refresh()}>
                    Retry review
                  </button>
                )}
              </div>
            )}
            {review.data && (
              <>
                <VersionChanges review={review.data} />
                {review.data.gatewayActivation && (
                  <p className="scheme-manager__muted text-sm">
                    Publishing activates Silver 1 in the configured environment when all affected
                    schemes are ready. Unverified payments cannot credit wallets.
                  </p>
                )}
                {review.data.operatorTransition && (
                  <p className="scheme-manager__muted text-sm">
                    The five standard methods will replace previous methods automatically when
                    provider configuration and all affected published schemes are ready. Until then,
                    current checkout methods are preserved.
                  </p>
                )}
                {review.data.cashbackTransitions?.length > 0 && (
                  <ul className="list-disc pl-5 text-sm">
                    {review.data.cashbackTransitions.map((row) => (
                      <li key={`${row.serviceId}:${row.operatorId}`}>
                        {row.serviceName} / {row.operatorName} (
                        {row.versions
                          .map((version) => (version === "draft" ? "saved changes" : version))
                          .join(", ")}
                        )
                      </li>
                    ))}
                  </ul>
                )}
                {review.data.blocker && (
                  <p role="alert" className="scheme-feedback scheme-feedback--error">
                    {review.data.blocker}
                  </p>
                )}
              </>
            )}
            {errorNotice}
            <div className="scheme-form__actions">
              <button
                className="scheme-button scheme-button--secondary"
                type="button"
                disabled={busy}
                onClick={() => setDialog(null)}
              >
                Close
              </button>
              <button
                className="scheme-button scheme-button--primary"
                type="button"
                disabled={
                  disabled ||
                  error?.stale ||
                  review.failed ||
                  review.fetching ||
                  !review.data?.token
                }
                onClick={() =>
                  submit({
                    method: "POST",
                    url: `${versionPath}/publish`,
                    body: { reviewToken: review.data.token },
                  })
                }
              >
                Confirm publication
              </button>
            </div>
          </div>
        </FormDialog>
      )}
      {dialog?.type === "reload" && (
        <ConfirmModal
          title="Reload saved configuration?"
          description="Any unsaved edits will be discarded."
          confirmLabel="Reload configuration"
          onCancel={() => setDialog(null)}
          onConfirm={reloadConfiguration}
        />
      )}
      {blocker.state === "blocked" && !busy && (
        <ConfirmModal
          title="Discard unsaved pricing changes?"
          description="Leaving this page will discard your edits."
          confirmLabel="Discard changes"
          tone="danger"
          onCancel={blocker.reset}
          onConfirm={blocker.proceed}
        />
      )}
    </section>
  );
}
