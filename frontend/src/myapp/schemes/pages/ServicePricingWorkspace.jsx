import { lazy } from "react";
import { Link, useLocation } from "react-router-dom";
import ConfirmModal from "../../../components/feedback/ConfirmModal";
import AdminPageBoundary from "../../admin/AdminPageBoundary";
import OperatorPricingTable from "../components/OperatorPricingTable";
import { useSchemePricing } from "../hooks/useSchemePricing.js";
import PricingPublicationDialog from "../modals/PricingPublicationDialog";

const AdvancedPricing = lazy(() => import("../components/SchemePricingEditor"));

export default function ServicePricingWorkspace({
  service,
  historical,
  reloadService,
  updateService,
}) {
  const location = useLocation();
  const schemeId = service.scheme.id;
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
    setAdvancedDirty,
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
      </header>
      {!dialog && errorNotice}
      {preparing && !pendingTransition && (
        <p className="scheme-manager__muted text-sm" role="status">
          {service.integration?.activationReady
            ? "Publish pricing first. Gateway activation is a separate provider configuration step; scheme permission does not activate checkout."
            : "Pricing preparation only. This gateway is disabled for customer payments until provider verification is complete."}
        </p>
      )}
      {pendingTransition && (
        <p className="scheme-manager__muted text-sm" role="status">
          {service.version?.status === "published" ? "Prices published." : "Configure and publish pricing."}{" "}
          Checkout setup pending for {service.pendingOperatorCodes?.join(", ") || "legacy payment methods"}.
          Pricing can be published independently. Checkout requires verified provider setup.
        </p>
      )}
      <OperatorPricingTable
        operators={operators}
        dmt={dmt}
        bbps={["BBPS", "BBPS_2"].includes(service.serviceCode)}
        showOperatorStatus={!standardPayin}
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
              disabled={disabled || (!dirty && service.version?.status !== "draft")}
              onClick={() => dirty ? save() : openPublication()}
            >
              Save &amp; Publish This Service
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
