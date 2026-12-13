import { useEffect, useLayoutEffect, useState } from "react";
import { useIdleTimer } from "react-idle-timer";
import { useSelector } from "react-redux";
import {
  startSession,
  onUserActivity,
} from "./myapp/auth/session.js";
import { ThemeContext } from "./context/ThemeContext";
import AppRoutes from "./routes/AppRoutes";

const themeKey = "payteam.workspace.theme";

function savedTheme() {
  try {
    return localStorage.getItem(themeKey) === "dark" ? "dark" : "light";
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
  const [theme, setTheme] = useState(savedTheme);

  useEffect(startSession, []);

  useLayoutEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    try {
      localStorage.setItem(themeKey, next);
    } catch {
      // Keep the selection for this tab.
    }
  }

  return (
    <ThemeContext.Provider value={{ theme, toggleTheme }}>
      {authenticated && <SessionActivity />}
      <AppRoutes />
    </ThemeContext.Provider>
  );
}

export default App;
