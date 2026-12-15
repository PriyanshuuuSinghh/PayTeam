import ConfirmModal from "../../../components/feedback/ConfirmModal";
import { Feedback, PageState } from "../components/SchemePageLayout";
import SchemeSecondaryHeader from "../components/SchemeSecondaryHeader";
import { useDefaultScheme } from "../hooks/useSchemeDetails.js";

export default function SchemeDetailsPage({ schemeId }) {
  const {
    scheme,
    feedback,
    clearFeedback,
    confirmDefault,
    setConfirmDefault,
    busy,
    makeDefault,
  } = useDefaultScheme(schemeId);

  return (
    <div className="space-y-4">
      <SchemeSecondaryHeader
        scheme={scheme.data}
        schemeId={schemeId}
        title="Default Scheme Management"
      />
      <Feedback value={feedback} clear={clearFeedback} />
      <PageState resource={scheme}>
        {(item) => (
          <section className="scheme-manager__surface p-5 space-y-3">
            <h2 className="font-semibold">Default fallback scheme</h2>
            <p className="scheme-manager__muted text-sm">
              The active default is used for new registrations and whenever an
              assigned scheme is inactive.
            </p>
            {item.isDefault === 1 ? (
              <span className="scheme-state scheme-state--configured">
                Current default
              </span>
            ) : (
              <button
                className="scheme-button scheme-button--primary"
                disabled={item.status !== 1}
                onClick={() => setConfirmDefault(true)}
              >
                Make Default Scheme
              </button>
            )}
            {item.status !== 1 && (
              <p className="scheme-feedback scheme-feedback--error">
                Activate this scheme before making it the default.
              </p>
            )}
          </section>
        )}
      </PageState>
      {confirmDefault && (
        <ConfirmModal
          title="Replace the default scheme?"
          description="This change is atomic. New registrations and inactive-scheme fallback will immediately use this scheme."
          confirmLabel="Make Default"
          busy={busy}
          onCancel={() => setConfirmDefault(false)}
          onConfirm={makeDefault}
        />
      )}
    </div>
  );
}
