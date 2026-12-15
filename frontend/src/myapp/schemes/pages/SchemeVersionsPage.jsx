import { useLocation } from "react-router-dom";
import SchemeRecords from "../components/SchemeRecords";
import SchemeSecondaryHeader from "../components/SchemeSecondaryHeader";
import { useSchemeDetails } from "../hooks/useSchemeDetails.js";
import { useSchemeVersions } from "../hooks/useSchemeHistory.js";
import { useSchemePageOffset } from "../hooks/useSchemePageOffset.js";

export default function SchemeVersionsPage({ schemeId }) {
  const { state } = useLocation();
  const { offset, setOffset } = useSchemePageOffset({ state });
  const scheme = useSchemeDetails(schemeId);
  const resource = useSchemeVersions(schemeId, offset);

  return (
    <div className="space-y-4">
      <SchemeSecondaryHeader
        scheme={scheme.data}
        schemeId={schemeId}
        title="Version History"
      />
      <SchemeRecords
        resource={resource}
        empty="No version history is available."
        headings={["Version", "Status", "Published"]}
        onChangePage={setOffset}
        renderCells={(item) => (
          <>
            <td>Version {item.versionNumber}</td>
            <td>
              <span
                className={`scheme-state scheme-state--${item.status === "published" ? "configured" : item.status === "draft" ? "partial" : "empty"}`}
              >
                {item.status}
              </span>
            </td>
            <td>
              {item.publishedAt
                ? new Date(item.publishedAt).toLocaleString()
                : "—"}
            </td>
          </>
        )}
      />
    </div>
  );
}
