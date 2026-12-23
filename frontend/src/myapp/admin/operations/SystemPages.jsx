import { useState } from "react";
import { Bell } from "lucide-react";
import { date } from "./model";
import { writeOperations } from "./operationsApi";
import {
  Badge,
  Button,
  Details,
  Dialog,
  List,
  Notice,
  Page,
} from "./OperationsUI";
import { useMutation } from "./hooks";
export { NotificationsPage } from "./NotificationsPage";
export function CustomerNotificationsPage() {
  const [revision, setRevision] = useState(0),
    [selected, setSelected] = useState(null);
  const mutation = useMutation();
  return (
    <Page
      title="Notifications"
      icon={Bell}
      description="Important messages and updates from PayTeam."
    >
      <List
        path="/notifications"
        isAdmin={false}
        statuses={["UNREAD", "READ"]}
        revision={revision}
        searchLabel="Notification ID"
        onRow={setSelected}
        metrics={[
          { name: "Unread", statuses: ["UNREAD"] },
          { name: "Read", statuses: ["READ"] },
        ]}
        columns={[
          {
            name: "Message",
            render: (r) => (
              <span className="ops-cell-wrap">
                <strong>{r.title}</strong>
                <small>
                  {r.body.slice(0, 120)}
                  {r.body.length > 120 ? "…" : ""}
                </small>
              </span>
            ),
          },
          { name: "Severity", render: (r) => <Badge value={r.severity} /> },
          { name: "Status", render: (r) => <Badge value={r.status} /> },
          { name: "Published (IST)", render: (r) => date(r.createdAt) },
        ]}
      />
      {selected && (
        <Dialog
          title={selected.title}
          close={() => {
            setSelected(null);
            mutation.clear();
          }}
          busy={mutation.busy}
        >
          <Details
            items={[
              ["Severity", <Badge key="severity" value={selected.severity} />],
              ["Published", date(selected.createdAt)],
              ["Status", <Badge key="status" value={selected.status} />],
            ]}
          />
          <div className="ops-message">
            <p>{selected.body}</p>
          </div>
          <Notice error>{mutation.error}</Notice>
          {selected.status === "UNREAD" && (
            <Button
              primary
              disabled={mutation.busy}
              onClick={() =>
                void mutation.run(
                  () =>
                    writeOperations(
                      `/notifications/${selected.id}/read`,
                      {},
                      { isAdmin: false },
                    ),
                  () => {
                    setSelected((old) => ({ ...old, status: "READ" }));
                    setRevision((v) => v + 1);
                  },
                )
              }
            >
              {mutation.busy ? "Saving…" : "Mark as read"}
            </Button>
          )}
        </Dialog>
      )}
    </Page>
  );
}
