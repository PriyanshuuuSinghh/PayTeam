import { ArrowLeft, ChevronRight } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";

export function PageState({ resource, empty, children }) {
  if (!resource || (!resource.data && !resource.error))
    return (
      <div className="scheme-manager__surface scheme-loading" role="status">
        Loading…
      </div>
    );
  if (resource.error)
    return (
      <div className="scheme-feedback scheme-feedback--error" role="alert">
        {resource.error}
      </div>
    );
  const items = Array.isArray(resource.data)
    ? resource.data
    : resource.data?.items;
  if (empty && items?.length === 0)
    return (
      <div className="scheme-manager__surface scheme-empty" role="status">
        {empty}
      </div>
    );
  return children(resource.data);
}

export function Breadcrumbs({ items }) {
  return (
    <nav className="scheme-breadcrumbs" aria-label="Breadcrumb">
      {items.map((item, index) => (
        <span className="contents" key={item.label}>
          {index > 0 && <ChevronRight size={13} aria-hidden="true" />}
          {item.to ? (
            <Link to={item.to} state={item.state}>
              {item.label}
            </Link>
          ) : (
            <span aria-current="page">{item.label}</span>
          )}
        </span>
      ))}
    </nav>
  );
}

export function BackButton({ to, state }) {
  const navigate = useNavigate();
  const location = useLocation();
  const content = (
    <>
      <span className="w-full text-center transition-opacity duration-500 group-hover:opacity-0">
        Back
      </span>
      <span
        aria-hidden="true"
        className="absolute inset-y-0 left-0 z-10 grid w-9 place-items-center bg-primary-foreground/15 transition-all duration-500 group-hover:w-full"
      >
        <ArrowLeft className="opacity-60" size={16} strokeWidth={2} />
      </span>
    </>
  );
  const className =
    "scheme-button scheme-button--secondary group relative w-[132px] overflow-hidden";

  return to ? (
    <Link to={to} state={state} className={className}>
      {content}
    </Link>
  ) : (
    <button
      type="button"
      className={className}
      onClick={() => navigate(location.key === "default" ? "/admin" : -1)}
    >
      {content}
    </button>
  );
}

export function Header({ title, subtitle, breadcrumbs = [], backTo, action }) {
  return (
    <>
      {breadcrumbs.length > 0 && <Breadcrumbs items={breadcrumbs} />}
      <header className="scheme-manager__header">
        <div className="flex flex-wrap items-center gap-3">
          <BackButton to={backTo} />
          <div>
            <h1 className="text-2xl font-semibold">{title}</h1>
            {subtitle && (
              <p className="scheme-manager__subtitle mt-1 text-sm">
                {subtitle}
              </p>
            )}
          </div>
        </div>
        {action}
      </header>
    </>
  );
}

export function Feedback({ value, clear }) {
  if (!value) return null;
  return (
    <div
      className={`scheme-feedback ${value.error ? "scheme-feedback--error" : "scheme-feedback--success"}`}
      role={value.error ? "alert" : "status"}
      onClick={clear}
    >
      {value.message}
    </div>
  );
}

export function Pager({ pagination, onChange }) {
  if (
    !pagination ||
    (!pagination.offset && pagination.total <= pagination.limit)
  )
    return null;
  const first = pagination.total ? pagination.offset + 1 : 0;
  const last = Math.min(pagination.offset + pagination.limit, pagination.total);
  return (
    <div className="scheme-manager__pager">
      <span>
        Showing {first}–{last} of {pagination.total}
      </span>
      <div className="flex gap-2">
        <button
          className="scheme-button scheme-button--secondary"
          type="button"
          disabled={pagination.offset === 0}
          onClick={() =>
            onChange(Math.max(0, pagination.offset - pagination.limit))
          }
        >
          Previous
        </button>
        <button
          className="scheme-button scheme-button--secondary"
          type="button"
          disabled={pagination.offset + pagination.limit >= pagination.total}
          onClick={() => onChange(pagination.offset + pagination.limit)}
        >
          Next
        </button>
      </div>
    </div>
  );
}

export function WorkspaceHeader({
  scheme,
  schemeId,
  title,
  subtitle,
  backTo,
  schemeServicesHref = `/admin/schemes/${schemeId}/services`,
  children,
}) {
  return (
    <>
      <Header
        title={title}
        subtitle={subtitle}
        breadcrumbs={[
          { label: "Scheme Manager", to: "/admin/schemes" },
          { label: scheme?.name || "Scheme", to: schemeServicesHref },
          { label: title },
        ]}
        backTo={backTo}
        action={children}
      />
      {scheme && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <strong>{scheme.name}</strong>
          <span
            className={`scheme-state ${scheme.status === 1 ? "scheme-state--configured" : "scheme-state--empty"}`}
          >
            {scheme.status === 1 ? "Active" : "Inactive"}
          </span>
          {scheme.isDefault === 1 && (
            <span className="scheme-default mt-0">Default scheme</span>
          )}
        </div>
      )}
    </>
  );
}
