import { Bell, Megaphone, ShieldAlert, Wrench } from "lucide-react";
import { formatCount, label } from "./model";
import { audienceLabel, notificationReadProgress } from "./notificationModel";

const severityIcons = {
  INFO: Megaphone,
  IMPORTANT: Wrench,
  URGENT: ShieldAlert,
};

export function SeverityBadge({ value }) {
  return (
    <span className="notification-severity" data-severity={value}>
      {label(value)}
    </span>
  );
}

export function NotificationCard({ row, onView }) {
  const SeverityIcon = severityIcons[row.severity] || Bell;
  const progress = notificationReadProgress(row.readCount, row.recipients);
  return (
    <button
      type="button"
      className="pt-panel notification-card"
      onClick={() => onView(row)}
      aria-label={`View notification #${row.id}: ${row.title}, ${label(row.severity)}, ${progress ? `${progress.read} of ${progress.total} recipients read` : "Read count unavailable"}`}
    >
      <span className="notification-card-top">
        <span className="notification-card-info">
          <span className="notification-card-icon" data-severity={row.severity}>
            <SeverityIcon size={19} aria-hidden="true" />
          </span>
          <span className="notification-card-copy">
            <strong>{row.title}</strong>
            <small>{audienceLabel(row)}</small>
          </span>
        </span>
        <SeverityBadge value={row.severity} />
      </span>
      {progress ? (
        <>
          <span className="notification-read-row">
            <span>
              {formatCount(progress.read)} of {formatCount(progress.total)}{" "}
              recipients read
            </span>
            <strong>{progress.percent}%</strong>
          </span>
          <span className="notification-read-track" aria-hidden="true">
            <span
              className="notification-read-fill"
              style={{ width: `${progress.percent}%` }}
            />
          </span>
        </>
      ) : (
        <span className="notification-read-row">Read count unavailable</span>
      )}
    </button>
  );
}
