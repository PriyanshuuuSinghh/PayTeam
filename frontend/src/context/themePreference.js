export const themeKey = "payteam.workspace.theme";
export const themePreferences = ["light", "dark", "system"];

export function normalizeThemePreference(value) {
  return themePreferences.includes(value) ? value : "light";
}

export function resolveTheme(preference, systemDark) {
  return preference === "system" ? (systemDark ? "dark" : "light") : normalizeThemePreference(preference);
}
