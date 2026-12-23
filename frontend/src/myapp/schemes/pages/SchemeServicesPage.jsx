import { useRef, useState } from "react";
import { Plus, RefreshCw } from "lucide-react";
import { useLocation } from "react-router-dom";
import { toast } from "sonner";
import FormDialog from "../../../components/workspace/FormDialog";
import { Header, PageState, Pager } from "../components/SchemePageLayout";
import SchemeServiceTable from "../components/SchemeServiceTable";
import { useSchemePageOffset } from "../hooks/useSchemePageOffset.js";
import { useSchemeServices } from "../hooks/useSchemeServices.js";
import SchemeServiceStatusDialog from "../modals/SchemeServiceStatusDialog";

const loadAddSchemeServiceModal = () => import("../modals/AddSchemeServiceModal");

export default function SchemeServicesPage({ schemeId }) {
  const { state } = useLocation();
  const { offset, setOffset } = useSchemePageOffset();
  const { services, pendingStatus, statusError, changeStatus, missing, syncing, syncServices } =
    useSchemeServices(schemeId, offset);
  const [adding, setAdding] = useState(false);
  const [AddSchemeServiceModal, setModal] = useState(null);
  const [modalError, setModalError] = useState(false);
  const [statusDialog, setStatusDialog] = useState(null);
  const addButton = useRef(null);
  const statusTrigger = useRef(null);
  const scheme = services?.data?.scheme;
  const draft = services.data?.draft;
  const newServices = missing.data?.services ?? [];
  function openStatus(event, dialog) {
    statusTrigger.current = event.currentTarget;
    setStatusDialog(dialog);
  }
  function openAddService() {
    setAdding(true);
    if (AddSchemeServiceModal) return;
    setModalError(false);
    void loadAddSchemeServiceModal().then(
      (module) => setModal(() => module.default),
      () => setModalError(true),
    );
  }
  const closeAddService = () => setAdding(false);
  return (
    <div className="space-y-4">
      <Header
        title={scheme ? `${scheme.name} (${scheme.id})` : "Manage Scheme"}
        backTo={"/admin/schemes" + (state?.fromList ?? "")}
        breadcrumbs={[
          {
            label: "Scheme Manager",
            to: "/admin/schemes" + (state?.fromList ?? ""),
          },
          { label: "Manage Scheme" },
        ]}
        action={
          scheme?.isDefault === 1 && (
            <button
              ref={addButton}
              type="button"
              className="scheme-button scheme-button--primary"
              aria-haspopup="dialog"
              onClick={openAddService}
            >
              <Plus size={16} /> Add Template Service
            </button>
          )
        }
      />
      {scheme?.isDefault === 0 && (newServices.length > 0 || missing.error) && (
        <div className="scheme-manager__surface flex flex-wrap items-center justify-between gap-3 p-3">
          {missing.error ? (
            <>
              <p role="alert" className="text-sm">{missing.error}</p>
              <button type="button" className="scheme-button scheme-button--secondary" onClick={missing.refresh}>
                Retry
              </button>
            </>
          ) : (
            <>
              <div>
                <strong>{newServices.length} new service(s) available</strong>
                <p className="scheme-manager__muted text-sm">
                  {newServices.map((service) => service.name).join(", ")} · Imported disabled with Default Scheme pricing.
                </p>
              </div>
              <button
                type="button"
                className="scheme-button scheme-button--primary"
                disabled={syncing || missing.fetching}
                onClick={syncServices}
              >
                <RefreshCw size={16} /> {syncing ? "Syncing…" : "Sync new services"}
              </button>
            </>
          )}
        </div>
      )}
      {adding &&
        (AddSchemeServiceModal ? (
          <AddSchemeServiceModal
            schemeId={schemeId}
            onClose={closeAddService}
            returnFocusRef={addButton}
            onAdded={() => {
              closeAddService();
              toast.success("Service assignment confirmed.");
            }}
          />
        ) : (
          <FormDialog
            title="Add Service"
            close={closeAddService}
            returnFocusRef={addButton}
          >
            <div className="scheme-manager__surface scheme-service-modal">
              <h2 className="text-lg font-semibold">Add Service</h2>
              {modalError ? (
                <p role="alert">
                  The service picker could not load. Reload the page and try
                  again.
                </p>
              ) : (
                <p role="status">Loading service picker…</p>
              )}
              <div className="scheme-form__actions">
                <button
                  type="button"
                  autoFocus
                  className="scheme-button scheme-button--secondary"
                  onClick={closeAddService}
                >
                  Close
                </button>
              </div>
            </div>
          </FormDialog>
        ))}
      {statusDialog && (
        <SchemeServiceStatusDialog
          schemeId={schemeId}
          dialog={statusDialog}
          close={() => setStatusDialog(null)}
          returnFocusRef={statusTrigger}
        />
      )}
      <PageState
        resource={services}
        empty="No configured services. Configure the Default Scheme or review this existing scheme with an administrator."
      >
        {({ items, pagination }) => (
          <section className="scheme-manager__surface scheme-manager__surface--services">
            {draft && (
              <div className="flex flex-wrap items-center justify-end gap-2 p-3">
                <span className="scheme-manager__muted text-sm">
                  Pricing draft {draft.versionNumber}
                </span>
                <button
                  type="button"
                  className="scheme-button scheme-button--primary"
                  aria-haspopup="dialog"
                  onClick={(event) =>
                    openStatus(event, { versionId: draft.id })
                  }
                >
                  Review entire draft
                </button>
              </div>
            )}
            <SchemeServiceTable
              items={items}
              schemeId={schemeId}
              navigation={{ servicesOffset: offset, fromList: state?.fromList }}
              pendingStatus={pendingStatus}
              onChangeStatus={changeStatus}
              schemeActive={scheme?.status === 1}
              statusError={statusError}
            />
            <Pager pagination={pagination} onChange={setOffset} />
          </section>
        )}
      </PageState>
    </div>
  );
}
