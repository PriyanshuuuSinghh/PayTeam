/* oxlint-disable react/only-export-components -- AppRoutes consumes these JSX declarations as route configuration. */
import { lazy, Suspense } from "react";
import { Navigate, Route } from "react-router-dom";

const LoginPage = lazy(() => import("../pages/auth/LoginPage"));
const RegisterPage = lazy(() => import("../pages/auth/RegisterPage"));
const ForgotPasswordPage = lazy(() => import("../pages/auth/ForgotPasswordPage"));

export const authRoutes = (
  <>
  <Route path="/login" element={<Suspense fallback={<p role="status">Loading sign in…</p>}><LoginPage /></Suspense>} />
  <Route path="/register" element={<Suspense fallback={<p role="status">Loading registration…</p>}><RegisterPage /></Suspense>} />

  {/* Backward-Compatible Login Aliases */}
  <Route path="/login/admin" element={<Navigate to="/login" replace />} />
  <Route path="/login/user" element={<Navigate to="/login" replace />} />
  <Route path="/admin/login" element={<Navigate to="/login" replace />} />

  {/* Password Recovery Routes */}
  <Route path="/forgot-password" element={<Suspense fallback={<p role="status">Loading password recovery…</p>}><ForgotPasswordPage /></Suspense>} />
  <Route path="/reset-password" element={<Suspense fallback={<p role="status">Loading password recovery…</p>}><ForgotPasswordPage /></Suspense>} />
  </>
);
