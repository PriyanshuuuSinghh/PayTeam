import { lazy, useRef } from "react";
import { Plus } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import ConfirmModal from "../../../components/feedback/ConfirmModal";
import AdminPageBoundary from "../../admin/AdminPageBoundary";
import OperatorPricingTable from "../components/OperatorPricingTable";
import { useSchemePricing } from "../hooks/useSchemePricing.js";
import PricingPublicationDialog from "../modals/PricingPublicationDialog";

const AdvancedPricing = lazy(() => import("../components/SchemePricingEditor"));
const AddOperator = lazy(() => import("../modals/AddSchemeOperatorModal"));

export default function ServicePricingWorkspace({
  service,
  historical,
  reloadService,
  updateService,
}) {
  const location = useLocation();
  const schemeId = service.scheme.id;
  const addButton = useRef(null);
  const {
    operators,
    editable,
    dmt,
    standardPayin,
    pendingTransition,
    preparing,
    dirty,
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
    retryRequest,
    blocker,
    change,
    chargeFor,
    instantChargeFor,
    coinsMultiplierFor,
    save,
    reloadConfiguration,
    operatorAdded,
    setAdvancedDirty,
    setOperatorPending,
  } = useSchemePricing({ service, historical, reloadService, updateService });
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
          onClick={retryRequest}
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
        {editable && service.scheme.isDefault === 1 && !standardPayin && !dmt && (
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
            ? "Publish pricing first, then enable Silver 1 from Manage Scheme. Unverified payment methods remain pending."
            : "Pricing preparation only. This gateway is disabled for customer payments until provider verification is complete."}
        </p>
      )}
      {pendingTransition && (
        <p className="scheme-manager__muted text-sm" role="status">
          {service.version?.status === "published"
            ? "Prices are published. Some checkout mappings are pending. Save & Publish retries approval for active services; enabling a prepared Silver 2 service also checks its provider mappings."
            : "Save and publish all five operator prices. Publication applies the new mappings automatically when the provider configuration is ready."}
        </p>
      )}
      <OperatorPricingTable
        operators={operators}
        dmt={dmt}
        editable={editable}
        disabled={disabled}
        chargeFor={chargeFor}
        instantChargeFor={instantChargeFor}
        coinsMultiplierFor={coinsMultiplierFor}
        change={change}
        onAdvanced={(operatorId) => setDialog({ type: "advanced", operatorId })}
      />
      <div className="scheme-workspace-toolbar">
        <div className="scheme-header-actions ml-auto">
          <span className="scheme-manager__muted text-sm" role="status">
            {dirty ? "Unsaved changes" : service.version?.status === "draft"
              ? "Saved draft — not yet published"
              : service.version?.status === "published"
                ? "Published pricing version" : "Not configured"}
          </span>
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
              className="scheme-button scheme-button--primary"
              type="button"
              disabled={disabled || (!dirty && service.version?.status !== "draft" && !pendingTransition)}
              onClick={() => dirty ? save() : openPublication()}
            >
              Save &amp; Publish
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
            schemeId={schemeId}
            uuid={service.uuid}
            onPendingChange={setOperatorPending}
            close={() => setDialog(null)}
            onAdded={operatorAdded}
            returnFocusRef={addButton}
          />
        </AdminPageBoundary>
      )}
      {dialog?.type === "publish" && (
        <PricingPublicationDialog
          review={review}
          retry={retry}
          error={error}
          errorNotice={errorNotice}
          busy={busy}
          disabled={disabled}
          requestClose={closeWriteDialog}
          close={() => setDialog(null)}
          publish={publish}
        />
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
