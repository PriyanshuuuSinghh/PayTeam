export const supportSettingLabels = Object.freeze({
  supportEmail: "Support email",
  supportPhone: "Support phone",
  supportHours: "Support hours",
  supportNotice: "Support notice",
});

const supportFields = Object.keys(supportSettingLabels);

export function supportDraft(record) {
  return Object.fromEntries(
    supportFields.map((name) => [name, record[name] ?? ""]),
  );
}

// The settings service trims optional text and treats empty fields as null.
export function supportSettingsChanged(record, draft) {
  return supportFields.some(
    (name) => (draft[name] ?? "").trim() !== (record[name] ?? ""),
  );
}

export function supportSettingsPayload(record, draft) {
  return {
    revision: record.revision,
    ...Object.fromEntries(
      supportFields.map((name) => [name, draft[name] ?? ""]),
    ),
  };
}

export function settingsHistoryFields(note) {
  if (typeof note !== "string") return [];
  return [
    ...new Set(
      note
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean),
    ),
  ].map((name) =>
    Object.hasOwn(supportSettingLabels, name)
      ? supportSettingLabels[name]
      : name,
  );
}
