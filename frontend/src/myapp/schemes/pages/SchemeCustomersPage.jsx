import { useLocation } from "react-router-dom";
import SchemeRecords from "../components/SchemeRecords";
import SchemeSecondaryHeader from "../components/SchemeSecondaryHeader";
import SchemeCustomerPanel from "../components/SchemeCustomerPanel";
import { useSchemeDetails } from "../hooks/useSchemeDetails.js";
import { useAssignedSchemeCustomers } from "../hooks/useSchemeAssignments.js";
import { useSchemePageOffset } from "../hooks/useSchemePageOffset.js";

export default function SchemeCustomersPage({ schemeId }) {
  const { state } = useLocation();
  const { offset, setOffset } = useSchemePageOffset({ state });
  const scheme = useSchemeDetails(schemeId);
  const resource = useAssignedSchemeCustomers(schemeId, offset);

  return (
    <div className="space-y-4">
      <SchemeSecondaryHeader
        scheme={scheme.data}
        schemeId={schemeId}
        title="Assigned Customers"
        subtitle="Review assigned and effective schemes or assign additional customers."
      />
      <SchemeRecords
        resource={resource}
        empty="No customers are directly assigned to this scheme."
        headings={["Customer", "Status", "Effective Scheme"]}
        onChangePage={setOffset}
        renderCells={(item) => (
          <>
            <td>
              <span className="scheme-table__name">{item.name}</span>
              <span className="scheme-manager__muted block text-xs">
                {item.email}
              </span>
            </td>
            <td>{item.status}</td>
            <td>
              {item.effectiveSchemeName}
              {item.resolutionSource === "default" && (
                <span className="block text-xs text-amber-700">
                  Default fallback
                </span>
              )}
            </td>
          </>
        )}
      />
      <SchemeCustomerPanel scheme={scheme.data} />
    </div>
  );
}
