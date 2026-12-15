import { Link } from "react-router-dom";
import SkeuomorphicToggle from "../../admin/components/SkeuomorphicToggle";

export default function SchemeTable({
  items,
  busyId,
  onStatusChange,
  fromList,
}) {
  return (
    <div className="scheme-table-wrap">
      <table className="scheme-table scheme-table--schemes">
        <thead>
          <tr>
            <th>Scheme ID</th>
            <th>Scheme</th>
            <th>Status</th>
            <th>Manage</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const rowStatus = item.status;
            return (
              <tr key={item.id}>
                <td>{item.id}</td>
                <td className="scheme-table__name-cell">
                  <span className="scheme-table__name">{item.name}</span>
                  {item.isDefault === 1 && (
                    <span className="scheme-default">Default scheme</span>
                  )}
                </td>
                <td>
                  <div className="scheme-status-control">
                    <SkeuomorphicToggle
                      checked={rowStatus === 1}
                      onChange={() =>
                        onStatusChange({ ...item, status: rowStatus })
                      }
                      disabled={busyId === item.id}
                      label={`${rowStatus === 1 ? "Deactivate" : "Activate"} ${item.name}`}
                      title={
                        item.isDefault === 1 && item.status === 1
                          ? "Replace the default scheme before deactivating it"
                          : `${rowStatus === 1 ? "Deactivate" : "Activate"} scheme`
                      }
                    />
                    <span
                      className={`scheme-status-badge scheme-status-badge--${rowStatus === 1 ? "active" : "inactive"}`}
                      aria-live="polite"
                    >
                      <span
                        className="scheme-status-badge__dot"
                        aria-hidden="true"
                      />
                      {busyId === item.id
                        ? "Updating"
                        : rowStatus === 1
                          ? "Active"
                          : "Inactive"}
                    </span>
                  </div>
                </td>
                <td>
                  <Link
                    className="scheme-button scheme-button--primary"
                    to={`/admin/schemes/${item.id}/services`}
                    state={{ fromList: fromList }}
                  >
                    Manage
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
