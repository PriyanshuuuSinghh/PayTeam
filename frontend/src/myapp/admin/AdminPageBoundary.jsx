import { Component, Suspense } from "react";
import { useLocation } from "react-router-dom";
import RouteSkeleton from "../../routes/RouteSkeleton";

class PageErrorBoundary extends Component {
  state = { failed: false, path: this.props.path };
  static getDerivedStateFromProps({ path }, state) {
    return path !== state.path ? { path, failed: false } : null;
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <section className="gw-panel space-y-2" role="alert">
        <h1 className="font-semibold">This admin page could not load</h1>
        <p>Try reloading the page, or open another section from the menu.</p>
        <button
          type="button"
          className="gw-chip"
          onClick={() => window.location.reload()}
        >
          Reload page
        </button>
      </section>
    );
  }
}

export default function AdminPageBoundary({ children }) {
  const { pathname } = useLocation();
  const variant = pathname === "/admin/dashboard" || pathname === "/admin/analytics"
    ? "dashboard" : pathname.startsWith("/admin/reports") || pathname.startsWith("/admin/users")
      ? "reports" : pathname.startsWith("/admin/kyc") ? "kyc" : "form";
  return (
    <PageErrorBoundary path={pathname}>
      <Suspense fallback={<RouteSkeleton variant={variant} message="Loading admin page…" />}>
        {children}
      </Suspense>
    </PageErrorBoundary>
  );
}
