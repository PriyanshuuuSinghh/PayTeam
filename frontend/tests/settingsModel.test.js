import assert from "node:assert/strict";
import test from "node:test";
import {
  supportDraft,
  supportSettingsChanged,
  supportSettingsPayload,
  settingsHistoryFields,
} from "../src/myapp/admin/operations/settingsModel.js";

const record = {
  supportEmail: "help@fixture.invalid",
  supportPhone: null,
  supportHours: "Mon–Fri",
  supportNotice: null,
  revision: 4,
  updatedAt: "2026-12-23",
  history: [{ id: "8" }],
};

test("support draft contains only editable settings and preserves empty optional values", () => {
  const draft = supportDraft(record);
  assert.deepEqual(draft, {
    supportEmail: record.supportEmail,
    supportPhone: "",
    supportHours: "Mon–Fri",
    supportNotice: "",
  });
  assert.deepEqual(
    supportSettingsPayload(record, {
      ...draft,
      revision: 999,
      DB_PASSWORD: "secret",
    }),
    { revision: 4, ...draft },
  );
});

test("support form detects meaningful changes, not trimmed no-op values", () => {
  const draft = supportDraft(record);
  assert.equal(supportSettingsChanged(record, draft), false);
  assert.equal(
    supportSettingsChanged(record, {
      ...draft,
      supportEmail: " help@fixture.invalid ",
      supportPhone: " ",
    }),
    false,
  );
  assert.equal(
    supportSettingsChanged(record, { ...draft, supportHours: "Mon–Sat" }),
    true,
  );
  assert.equal(
    supportSettingsChanged(record, { ...draft, supportEmail: "" }),
    true,
  );
});

test("history labels correspond to recorded changed keys and never invent values", () => {
  assert.deepEqual(
    settingsHistoryFields(
      "supportEmail, supportPhone, supportNotice, supportEmail",
    ),
    ["Support email", "Support phone", "Support notice"],
  );
  assert.deepEqual(settingsHistoryFields("supportHours"), ["Support hours"]);
  assert.deepEqual(settingsHistoryFields(null), []);
  assert.deepEqual(settingsHistoryFields(""), []);
  assert.deepEqual(settingsHistoryFields("futureField"), ["futureField"]);
});
