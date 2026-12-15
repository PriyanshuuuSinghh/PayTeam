import { Link } from "react-router-dom";
import SchemeStatusToggle from "./SchemeStatusToggle";

export default function SchemeServiceTable({
  items,
  schemeId,
  navigation,
  pendingStatus,
  onChangeStatus,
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
            return (
              <tr key={item.uuid}>
                <td className="scheme-table__name">{item.name}</td>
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
