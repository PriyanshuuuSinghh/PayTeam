import GlobalServices from "../components/GlobalServices";
import { useEffect, useRef, useState } from "react";
import { Plus, Search } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import ConfirmModal from "../../../components/feedback/ConfirmModal";
import {
  Feedback,
  Header,
  PageState,
  Pager,
} from "../components/SchemePageLayout";
import SchemeTable from "../components/SchemeTable";
import { useSchemes } from "../hooks/useSchemes.js";
import CreateSchemeModal from "../modals/CreateSchemeModal";

function SchemeSearch({ search, params, setParams }) {
  const [value, setValue] = useState(search);
  const [previousSearch, setPreviousSearch] = useState(search);
  if (search !== previousSearch) {
    setPreviousSearch(search);
    setValue(search);
  }
  useEffect(() => {
    const normalized = value.trim();
    if (normalized === search) return;
    const timer = setTimeout(() => {
      const next = new URLSearchParams(params);
      if (normalized) next.set("search", normalized);
      else next.delete("search");
      next.delete("offset");
      setParams(next, { replace: true });
    }, 300);
    return () => clearTimeout(timer);
  }, [params, search, setParams, value]);
  return (
    <label className="scheme-field scheme-field--grow">
      Search by Scheme ID or name
      <span className="scheme-search">
        <Search aria-hidden="true" className="scheme-search__icon" size={16} />
        <input
          maxLength={150}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="Search schemes"
        />
      </span>
    </label>
  );
}

export default function SchemeListPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const {
    params,
    setParams,
    search,
    status,
    schemes,
    updateFilter,
    feedback,
    clearFeedback,
    confirm,
    setConfirm,
    busyId,
    toggleStatus,
  } = useSchemes();
  const [creating, setCreating] = useState(false);
  const createButton = useRef(null);
  const createFromUrl = params.get("create") === "1";

  function closeCreate({ navigating = false } = {}) {
    setCreating(false);
    if (createFromUrl && !navigating) {
      const next = new URLSearchParams(params);
      next.delete("create");
      setParams(next, { replace: true });
    }
  }

  return (
    <div className="space-y-4">
      <Header
        title="Scheme Manager"
        action={
          <button
            ref={createButton}
            type="button"
            className="scheme-button scheme-button--primary"
            aria-haspopup="dialog"
            onClick={() => setCreating(true)}
          >
            <Plus size={16} /> Create Scheme
          </button>
        }
      />
      <Feedback value={feedback} clear={clearFeedback} />
      <GlobalServices />
      <section className="scheme-manager__surface">
        <div className="scheme-manager__toolbar">
          <SchemeSearch search={search} params={params} setParams={setParams} />
          <label className="scheme-field">
            Status
            <select
              value={status}
              onChange={(event) => updateFilter("status", event.target.value)}
            >
              <option value="all">All statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </label>
        </div>
        <PageState
          resource={schemes}
          empty="No schemes match your search and filter."
        >
          {({ items, pagination }) => (
            <>
              <SchemeTable
                items={items}
                busyId={busyId}
                onStatusChange={setConfirm}
                fromList={location.search}
              />
              <Pager
                pagination={pagination}
                onChange={(value) => updateFilter("offset", String(value))}
              />
            </>
          )}
        </PageState>
      </section>
      {confirm && (
        <ConfirmModal
          busy={busyId === confirm.id}
          tone={confirm.status === 1 ? "danger" : "primary"}
          title={`${confirm.status === 1 ? "Deactivate" : "Activate"} ${confirm.name}?`}
          description={
            confirm.status === 1
              ? "Assigned customers will use the active default scheme until this scheme is reactivated."
              : "Its original customer assignments will become effective again."
          }
          confirmLabel={
            confirm.status === 1 ? "Deactivate Scheme" : "Activate Scheme"
          }
          onCancel={() => setConfirm(null)}
          onConfirm={toggleStatus}
        />
      )}
      {(creating || createFromUrl) && (
        <CreateSchemeModal
          returnFocusRef={createButton}
          onClose={closeCreate}
          onCreated={(created) => {
            closeCreate();
            toast.success("Scheme created from Default Scheme pricing.");
            navigate(`/admin/schemes/${created.id}/services`, {
              state: { fromList: location.search },
            });
          }}
        />
      )}
    </div>
  );
}
