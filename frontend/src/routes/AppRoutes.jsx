import { Navigate, Route, Routes } from "react-router-dom";
import { adminRoutes } from "./AdminRoutes";
import { authRoutes } from "./AuthRoutes";
import { userRoutes } from "./UserRoutes";

export function AppRoutes() {
  return (
    <Routes>
      {authRoutes}
      {userRoutes}
      {adminRoutes}
      <Route path="/" element={<Navigate to="/login" replace />} />
      <Route path="*" element={<Navigate to="/login" replace />} />
    </Routes>
  );
}

export default AppRoutes;
