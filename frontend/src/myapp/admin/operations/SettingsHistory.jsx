import { History, Pencil } from "lucide-react";
import { date, formatCount, label } from "./model";
import { settingsHistoryFields } from "./settingsModel";

export function SettingsHistory({ events = [] }) {
  return (
    <section className="pt-panel settings-panel" aria-label="Settings history">
      <div className="settings-panel-heading">
        <History size={20} aria-hidden="true" />
        <h2>Settings history</h2>
      </div>
      {events.length ? (
        <>
          <ol className="settings-history-list">
            {events.map((event) => {
              const supportUpdate = event.action === "SUPPORT_SETTINGS_UPDATED";
              const fields = supportUpdate
                ? settingsHistoryFields(event.note)
                : [];
              return (
                <li key={event.id}>
                  <span className="settings-event-icon">
                    <Pencil size={17} aria-hidden="true" />
                  </span>
                  <div className="settings-event-body">
                    <strong>
                      {supportUpdate
                        ? "Customer support details updated"
                        : label(event.action)}
                    </strong>
                    {fields.length > 0 && (
                      <div className="settings-event-fields">
                        {fields.map((field) => (
                          <span key={field}>{field}</span>
                        ))}
                      </div>
                    )}
                    {!supportUpdate && event.note && <p>{event.note}</p>}
                    <small>
                      {event.actorId == null
                        ? "Admin not available"
                        : `Changed by Admin #${event.actorId}`}
                    </small>
                  </div>
                  <small className="settings-event-date">
                    {date(event.createdAt)} IST
                  </small>
                </li>
              );
            })}
          </ol>
          <span className="settings-history-footer">
            {events.length === 100
              ? "Showing the latest 100 recorded changes"
              : `${formatCount(events.length)} recorded ${events.length === 1 ? "change" : "changes"}`}
          </span>
        </>
      ) : (
        <div className="ops-empty">
          <History size={25} aria-hidden="true" />
          <strong>No settings changes recorded yet.</strong>
        </div>
      )}
    </section>
  );
}
