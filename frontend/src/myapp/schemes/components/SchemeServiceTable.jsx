import { Link } from "react-router-dom";
import SchemeStatusToggle from "./SchemeStatusToggle";

export default function SchemeServiceTable({
  items,
  schemeId,
  navigation,
  pendingStatus,
  onChangeStatus,
  schemeActive,
  statusError,
}) {
  return (
    <div className="scheme-table-wrap">
      <table className="scheme-table scheme-table--services">
        <thead>
          <tr>
            <th>Service Name</th>
            <th>Status</th>
            <th>Availability</th>
            <th>Configure</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const path = `/admin/schemes/${schemeId}/services/${item.uuid}`;
            const availability = !schemeActive ? "Scheme inactive"
              : item.catalogueStatus !== 1 ? "Catalogue inactive"
              : item.publishedStatus == null ? "Pricing not published"
              : item.integration?.gatewayCode
                ? item.integration.status === "configured" ? "Gateway configured" : "Gateway unavailable"
                : "Published pricing";
            const pricingState = item.publishedStatus == null
              ? item.draftStatus == null ? "Not configured" : "Draft — not published"
              : item.draftStatus == null ? "Published version" : "Published · draft available";
            return (
              <tr key={item.uuid}>
                <td className="scheme-table__name">
                  {item.name}
                  <small className="scheme-manager__muted block font-normal">
                    {pricingState}
                  </small>
                </td>
                <td>
                  <SchemeStatusToggle
                    published={item.liveStatus}
                    catalogueStatus={item.catalogueStatus}
                    name={item.name}
                    pending={pendingStatus === item.uuid}
                    locked={pendingStatus !== null}
                    onChange={
                      item.statusRevision == null || item.liveStatus == null
                        ? undefined
                        : () => void onChangeStatus(item)
                    }
                  />
                  {statusError?.uuid === item.uuid && (
                    <p className="scheme-feedback scheme-feedback--error mt-2" role="alert">
                      {statusError.message}
                    </p>
                  )}
                </td>
                <td>{availability}</td>
                <td>
                  <Link
                    className="scheme-button scheme-button--primary"
                    to={path}
                    state={navigation}
                  >
                    Configure
                  </Link>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
