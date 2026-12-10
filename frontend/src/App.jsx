import { useLayoutEffect, useState } from "react";
import { AuthProvider } from "./context/AuthContext";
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

function App() {
  const [theme, setTheme] = useState(savedTheme);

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
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </ThemeContext.Provider>
  );
}

export default App;
