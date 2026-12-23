import { useState } from "react";
import {
  Headset,
  History,
  Moon,
  Palette,
  Settings,
  ShieldCheck,
  Sun,
  Check,
} from "lucide-react";
import { useTheme } from "../../../context/ThemeContext";
import { date } from "./model";
import { writeOperations } from "./operationsApi";
import { Button, Field, Notice, Page, ReadState } from "./OperationsUI";
import { useMutation, useOperations } from "./hooks";
import {
  supportDraft,
  supportSettingsChanged,
  supportSettingsPayload,
} from "./settingsModel";
import { SettingsHistory } from "./SettingsHistory";
import SettingsAccount from "./SettingsAccount";
import "./settings.css";

const tabs = [
  ["support", "Customer Support", Headset],
  ["account", "Account & Security", ShieldCheck],
  ["appearance", "Appearance", Palette],
  ["history", "History", History],
];

export function SettingsForm({ record, replace, notice, setNotice, refresh }) {
  const mutation = useMutation();
  const [draft, setDraft] = useState(() => supportDraft(record));
  const changed = supportSettingsChanged(record, draft);
  const dirty = Object.keys(draft).some(
    (name) => draft[name] !== (record[name] ?? ""),
  );

  function edit(name, value) {
    setNotice("");
    mutation.clear();
    setDraft((old) => ({ ...old, [name]: value }));
  }

  function discard() {
    setDraft(supportDraft(record));
    mutation.clear();
    setNotice("");
  }

  return (
    <section className="pt-panel settings-panel">
      <div className="settings-panel-heading">
        <Headset size={20} aria-hidden="true" />
        <h2>Customer support details</h2>
      </div>
      <p className="ops-muted">Published on the customer support page.</p>
      <form
        className="ops-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!changed) return;
          void mutation.run(
            () =>
              writeOperations(
                "/settings",
                supportSettingsPayload(record, draft),
                { method: "patch" },
              ),
            (value) => {
              replace(value);
              setDraft(supportDraft(value));
              setNotice("Settings saved.");
            },
          );
        }}
      >
        <div className="ops-form-grid">
          <Field label="Support email">
            <input
              type="email"
              maxLength={254}
              value={draft.supportEmail}
              onChange={(e) => edit("supportEmail", e.target.value)}
              disabled={mutation.busy}
            />
          </Field>
          <Field label="Support phone">
            <input
              type="tel"
              maxLength={24}
              value={draft.supportPhone}
              onChange={(e) => edit("supportPhone", e.target.value)}
              disabled={mutation.busy}
            />
          </Field>
        </div>
        <Field label="Working hours">
          <input
            maxLength={160}
            value={draft.supportHours}
            onChange={(e) => edit("supportHours", e.target.value)}
            disabled={mutation.busy}
          />
        </Field>
        <Field label="Support notice">
          <textarea
            rows={5}
            maxLength={500}
            value={draft.supportNotice}
            onChange={(e) => edit("supportNotice", e.target.value)}
            disabled={mutation.busy}
          />
        </Field>
        <Notice error>{mutation.error}</Notice>
        <Notice>{notice}</Notice>
        <div className="ops-form-actions">
          {mutation.error && (
            <Button
              disabled={mutation.busy}
              onClick={async () => {
                const result = await refresh();
                if (result.data && !result.error && !result.aborted) {
                  setDraft(supportDraft(result.data));
                  mutation.clear();
                  setNotice("");
                }
              }}
            >
              Discard &amp; reload
            </Button>
          )}
          <Button disabled={mutation.busy || !dirty} onClick={discard}>
            Discard
          </Button>
          <Button primary type="submit" disabled={mutation.busy || !changed}>
            {mutation.busy ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </form>
      <small className="ops-muted">
        Last updated: {date(record.updatedAt)} IST
      </small>
    </section>
  );
}

export function AppearanceSettings() {
  const { theme, toggleTheme } = useTheme();
  return (
    <section className="pt-panel settings-panel">
      <div className="settings-panel-heading">
        <Palette size={20} aria-hidden="true" />
        <h2>Appearance</h2>
      </div>
      <p className="ops-muted">
        Your selected theme is remembered on this browser.
      </p>
      <div
        className="settings-theme-grid"
        role="group"
        aria-label="Color theme"
      >
        {[
          ["light", "Light theme", Sun],
          ["dark", "Dark theme", Moon],
        ].map(([value, caption, Icon]) => (
          <button
            key={value}
            type="button"
            className="settings-theme-option"
            aria-pressed={theme === value}
            onClick={() => {
              if (theme !== value) toggleTheme();
            }}
          >
            <span
              className="settings-theme-preview"
              data-preview-theme={value}
              aria-hidden="true"
            >
              <span className="settings-theme-sidebar" />
              <span className="settings-theme-content">
                <span />
                <span />
                <span />
              </span>
            </span>
            <span className="settings-theme-label">
              <Icon size={18} aria-hidden="true" />
              <strong>{caption}</strong>
              {theme === value && <Check size={17} aria-hidden="true" />}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

export default function AdminSettingsPage() {
  const [tab, setTab] = useState("support");
  const [notice, setNotice] = useState("");
  const settings = useOperations("/settings");

  return (
    <Page
      title="Settings"
      icon={Settings}
      description="Manage your PayTeam workspace and customer support information."
    >
      <div
        className="ops-tabs settings-tabs"
        role="group"
        aria-label="Settings sections"
      >
        {tabs.map(([value, caption, Icon]) => (
          <button
            key={value}
            type="button"
            aria-pressed={tab === value}
            onClick={() => setTab(value)}
          >
            <Icon size={17} aria-hidden="true" /> {caption}
          </button>
        ))}
      </div>
      {/* Keep the form mounted while switching tabs, including in-flight saves. */}
      <div className="settings-tab-content" hidden={tab !== "support"}>
        <ReadState result={settings}>
          {(record) => (
            <SettingsForm
              key={record.revision}
              record={record}
              replace={settings.replaceData}
              notice={notice}
              setNotice={setNotice}
              refresh={settings.refresh}
            />
          )}
        </ReadState>
      </div>
      {tab === "account" && (
        <div className="settings-tab-content">
          <SettingsAccount />
        </div>
      )}
      {tab === "appearance" && (
        <div className="settings-tab-content">
          <AppearanceSettings />
        </div>
      )}
      {tab === "history" && (
        <div className="settings-tab-content">
          <ReadState result={settings}>
            {(record) => <SettingsHistory events={record.history} />}
          </ReadState>
        </div>
      )}
    </Page>
  );
}
