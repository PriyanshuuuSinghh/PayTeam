// Decorative placeholders only: no account data, interactive controls, or
// permission claims. Keep this eager component free of heavy dependencies.
function Line({ className = "" }) {
  return <div className={`h-3 rounded-full bg-slate-400/30 ${className}`} />;
}

function Panel({ className = "", children }) {
  return (
    <div
      className={`min-w-0 space-y-4 rounded-2xl border border-slate-400/20 bg-slate-400/10 p-4 sm:p-5 ${className}`}
    >
      {children}
    </div>
  );
}

function AuthPlaceholder({ register }) {
  return (
    <Panel className="mx-auto w-full max-w-md space-y-6">
      <Line className="h-7 w-2/3" />
      <Line className="w-3/4" />
      {Array.from({ length: register ? 5 : 2 }, (_, index) => (
        <div key={index} className="space-y-2">
          <Line className="w-1/3" />
          <div className="h-12 rounded-xl bg-slate-400/20" />
        </div>
      ))}
      <div className="h-12 rounded-full bg-blue-600/20" />
    </Panel>
  );
}

function DashboardPlaceholder() {
  return (
    <>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <Panel
            key={index}
            className={
              index === 0 || index === 3 ? "col-span-2 xl:col-span-1" : ""
            }
          >
            <Line className="w-2/3" />
            <Line className="h-7 w-1/2" />
            <Line className="w-3/4" />
          </Panel>
        ))}
      </div>
      <Panel>
        <Line className="h-5 w-1/3" />
        <div className="h-40 rounded-xl bg-slate-400/15 sm:h-52" />
      </Panel>
      <Panel>
        <Line className="h-5 w-1/3" />
        <div className="grid grid-cols-3 gap-3 sm:grid-cols-6">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="h-16 rounded-xl bg-slate-400/20" />
          ))}
        </div>
      </Panel>
    </>
  );
}

function KycPlaceholder() {
  return (
    <>
      <Line className="h-7 w-2/3 max-w-72" />
      <Line className="w-full max-w-xl" />
      <Panel>
        <Line className="h-5 w-1/2" />
        <Line className="w-full" />
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-7">
          {Array.from({ length: 7 }, (_, index) => (
            <div key={index} className="h-24 rounded-xl bg-slate-400/20" />
          ))}
        </div>
      </Panel>
      <Panel>
        <Line className="h-5 w-1/3" />
        <div className="h-40 rounded-xl bg-slate-400/15" />
      </Panel>
    </>
  );
}

export default function RouteSkeleton({
  variant = "workspace",
  fullPage = false,
  message = "Loading page…",
}) {
  const auth = variant === "auth" || variant === "register";
  return (
    <div
      role="status"
      aria-live="polite"
      className={
        fullPage
          ? "min-h-screen bg-slate-100 p-4 text-slate-700 sm:p-6"
          : "w-full p-2 text-inherit"
      }
    >
      <p className={`mb-3 text-sm ${auth ? "text-center" : ""}`}>{message}</p>
      <div
        aria-hidden="true"
        className={`mx-auto max-w-7xl space-y-3 ${auth && fullPage ? "pt-8 sm:pt-16" : ""}`}
      >
        {fullPage && !auth && (
          <Panel className="flex items-center gap-4 space-y-0">
            <div className="h-9 w-9 shrink-0 rounded-xl bg-slate-400/30" />
            <Line className="w-32" />
            <Line className="ml-auto w-1/3" />
          </Panel>
        )}
        {auth ? (
          <AuthPlaceholder register={variant === "register"} />
        ) : variant === "kyc" ? (
          <KycPlaceholder />
        ) : variant === "dashboard" || variant === "admin" ? (
          <DashboardPlaceholder />
        ) : (
          <Panel>
            <Line className="h-6 w-1/3" />
            <Line className="w-2/3" />
            <div className="h-40 rounded-xl bg-slate-400/15" />
          </Panel>
        )}
      </div>
    </div>
  );
}
