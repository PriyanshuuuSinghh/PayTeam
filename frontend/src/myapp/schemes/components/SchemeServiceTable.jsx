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
            <th>Configure</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const path = `/admin/schemes/${schemeId}/services/${item.uuid}`;
            const enableBlocker = Number(item.liveStatus) === 1
              ? null
              : item.publishedStatus == null
                ? "Publish pricing first."
                : !schemeActive
                  ? "Activate the scheme first."
                  : item.catalogueStatus !== 1
                    ? "Master catalogue inactive."
                    : null;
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
                      enableBlocker || item.statusRevision == null || item.liveStatus == null
                        ? undefined
                        : () => void onChangeStatus(item)
                    }
                  />
                  {enableBlocker && (
                    <small className="scheme-manager__muted block">{enableBlocker}</small>
                  )}
                  {statusError?.uuid === item.uuid && (
                    <p className="scheme-feedback scheme-feedback--error mt-2" role="alert">
                      {statusError.message}
                    </p>
                  )}
                </td>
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
