import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useIdleTimer } from "react-idle-timer";
import { useSelector } from "react-redux";
import {
  startSession,
  onUserActivity,
} from "./myapp/auth/session.js";
import { ThemeContext } from "./context/ThemeContext";
import AppRoutes from "./routes/AppRoutes";

import { normalizeThemePreference, resolveTheme, themeKey } from "./context/themePreference.js";

function savedTheme() {
  try {
    return normalizeThemePreference(localStorage.getItem(themeKey));
  } catch {
    return "light";
  }
}

const inputEvents = [
  "mousemove",
  "mousedown",
  "keydown",
  "wheel",
  "touchstart",
  "touchmove",
];

function SessionActivity() {
  useIdleTimer({
    // Observe input only. The server-confirmed deadline in session.js owns expiry.
    timeout: 5 * 60 * 1000,
    events: inputEvents,
    eventsThrottle: 0,
    onAction: onUserActivity,
  });
  return null;
}

function App() {
  const authenticated = useSelector(
    (state) => state.auth.status === "authenticated",
  );
  const [themePreference, setPreference] = useState(savedTheme);
  const [systemDark, setSystemDark] = useState(() => Boolean(window.matchMedia?.("(prefers-color-scheme: dark)").matches));
  const theme = resolveTheme(themePreference, systemDark);

  useEffect(() => {
    if (themePreference !== "system" || !window.matchMedia) return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemDark(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [themePreference]);

  useEffect(startSession, []);

  useLayoutEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  const setThemePreference = useCallback((value) => {
    const next = normalizeThemePreference(value);
    if (next === "system") setSystemDark(Boolean(window.matchMedia?.("(prefers-color-scheme: dark)").matches));
    setPreference(next);
    try {
      localStorage.setItem(themeKey, next);
    } catch {
      // Keep the selection for this tab.
    }
  }, []);

  const toggleTheme = useCallback(() => {
    setThemePreference(theme === "dark" ? "light" : "dark");
  }, [theme, setThemePreference]);

  const themeContext = useMemo(() => ({ theme, themePreference, setThemePreference, toggleTheme }),
    [theme, themePreference, setThemePreference, toggleTheme]);

  return (
    <ThemeContext.Provider value={themeContext}>
      {authenticated && <SessionActivity />}
      <AppRoutes />
    </ThemeContext.Provider>
  );
}

export default App;
