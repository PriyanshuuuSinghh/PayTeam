import "./iceGlassLoader.css";

const BAR_HEIGHTS = [50, 75, 100, 75, 50];

// Keep the existing route fallback API; use the same loader for content reads.
// The wave is decorative and the live region announces the actual loading state.
export default function RouteSkeleton({
  fullPage = false,
  compact = false,
  message = "Loading page…",
}) {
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
