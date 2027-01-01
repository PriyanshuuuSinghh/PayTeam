import "./iceGlassLoader.css";

const BAR_HEIGHTS = [50, 75, 100, 75, 50];

const variants = new Set(["workspace", "admin", "dashboard", "wallet", "reports", "services", "form", "kyc", "invoice"]);

function Placeholder({ className = "", lines = 2 }) {
  return <div className={"pt-route-placeholder " + className}>
    {Array.from({ length: lines }, (_, index) => <span key={index} className="pt-route-placeholder__line" />)}
  </div>;
}

function PagePlaceholder({ variant, fullPage, message }) {
  const layout = variant === "workspace" || variant === "admin" ? "dashboard" : variant;
  return (
    <div role="status" aria-live="polite" className={"pt-route-skeleton" + (fullPage ? " pt-route-skeleton--full" : "")}>
      <div className={"pt-route-skeleton__grid pt-route-skeleton__grid--" + layout} aria-hidden="true">
        {layout === "dashboard" ? <>
          <Placeholder className="pt-route-placeholder--wallet" lines={3} />
          <div className="pt-route-placeholder__metrics"><Placeholder /><Placeholder /><Placeholder /></div>
          <Placeholder className="pt-route-placeholder--tall" lines={5} />
          <Placeholder className="pt-route-placeholder--chart" lines={4} />
          <Placeholder className="pt-route-placeholder--tall" lines={5} />
          <Placeholder className="pt-route-placeholder--chart" lines={4} />
        </> : layout === "wallet" ? <>
          <Placeholder className="pt-route-placeholder--wallet" lines={3} />
          <Placeholder lines={3} />
          <Placeholder className="pt-route-placeholder--wide pt-route-placeholder--tall" lines={6} />
        </> : layout === "reports" ? <>
          <div className="pt-route-placeholder__metrics pt-route-placeholder--wide"><Placeholder /><Placeholder /><Placeholder /></div>
          <Placeholder className="pt-route-placeholder--wide" lines={2} />
          <Placeholder className="pt-route-placeholder--wide pt-route-placeholder--tall" lines={7} />
        </> : layout === "services" ? <>
          {Array.from({ length: 8 }, (_, i) => <Placeholder key={i} />)}
        </> : <>
          <Placeholder className="pt-route-placeholder--wide" lines={2} />
          <Placeholder className="pt-route-placeholder--tall" lines={6} />
          <Placeholder className="pt-route-placeholder--tall" lines={4} />
        </>}
      </div>
      <span className="pt-route-skeleton__status">{message}</span>
    </div>
  );
}

// Route variants communicate structure. Compact reads keep the original ice wave.
export default function RouteSkeleton({
  fullPage = false,
  compact = false,
  message = "Loading page…",
  variant,
}) {
  if (!compact && variants.has(variant)) return <PagePlaceholder variant={variant} fullPage={fullPage} message={message} />;
  const mode = fullPage ? "page" : compact ? "compact" : "content";

  return (
    <div role="status" aria-live="polite" className={`pt-ice-loader pt-ice-loader--${mode}`}>
      <div className="pt-ice-loader__wave" aria-hidden="true">
        {BAR_HEIGHTS.map((height, index) => (
          <span
            key={index}
            className="pt-ice-loader__bar"
            style={{ height: `${height}%`, "--pt-ice-delay": `${index * 100}ms` }}
          />
        ))}
      </div>
      <span className="pt-ice-loader__message">{message}</span>
    </div>
  );
}
