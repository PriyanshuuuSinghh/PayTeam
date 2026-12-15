import { useLocation } from "react-router-dom";
import SchemeRecords from "../components/SchemeRecords";
import SchemeSecondaryHeader from "../components/SchemeSecondaryHeader";
import { useSchemeDetails } from "../hooks/useSchemeDetails.js";
import { useSchemeAudit } from "../hooks/useSchemeHistory.js";
import { useSchemePageOffset } from "../hooks/useSchemePageOffset.js";

export default function SchemeAuditPage({ schemeId }) {
  const { state } = useLocation();
  const { offset, setOffset } = useSchemePageOffset({ state });
  const scheme = useSchemeDetails(schemeId);
  const resource = useSchemeAudit(schemeId, offset);

  return (
    <div className="space-y-4">
      <SchemeSecondaryHeader
        scheme={scheme.data}
        schemeId={schemeId}
        title="Audit History"
      />
      <SchemeRecords
        resource={resource}
        empty="No audit history is available."
        headings={["Event", "Administrator", "Date"]}
        onChangePage={setOffset}
        renderCells={(item) => (
          <>
            <td>{item.action.replaceAll("_", " ").toLowerCase()}</td>
            <td>{item.administratorName}</td>
            <td>{new Date(Number(item.createdAt) * 1000).toLocaleString()}</td>
          </>
        )}
      />
    </div>
  );
}
