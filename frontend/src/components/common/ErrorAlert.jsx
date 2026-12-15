import React from "react";
import {
  WifiOff,
  ServerCrash,
  ShieldAlert,
  Clock,
  AlertCircle,
  X,
} from "lucide-react";

export const ErrorAlert = ({ error, onDismiss }) => {
  if (!error) return null;

  const { type, title, message } = error;

  const renderIcon = () => {
    switch (type) {
      case "NETWORK_ERROR":
      case "TIMEOUT_ERROR":
        return <WifiOff className="shrink-0 mt-0.5" size={18} />;
      case "SERVER_ERROR":
      case "SERVICE_UNAVAILABLE":
        return <ServerCrash className="shrink-0 mt-0.5" size={18} />;
      case "AUTH_FAILED":
      case "FORBIDDEN":
        return <ShieldAlert className="shrink-0 mt-0.5" size={18} />;
      case "RATE_LIMIT":
        return <Clock className="shrink-0 mt-0.5" size={18} />;
      default:
        return <AlertCircle className="shrink-0 mt-0.5" size={18} />;
    }
  };

  const isWarning =
    type === "NETWORK_ERROR" ||
    type === "RATE_LIMIT" ||
    type === "TIMEOUT_ERROR";

  const colorStyles = isWarning
    ? "bg-[var(--payteam-pending-bg)] text-[var(--payteam-pending)]"
    : "bg-[var(--payteam-error-bg)] text-[var(--payteam-error)]";

  return (
    <div
      role="alert"
      className={`relative w-full rounded-xl border border-border p-3.5 mb-4 text-[13px] flex items-start gap-2.5 transition-all duration-200 shadow-sm ${colorStyles}`}
    >
      {renderIcon()}

      <div className="flex-1 pr-4">
        {title && <p className="font-semibold mb-0.5">{title}</p>}
        <p className="leading-relaxed text-[12.5px]">{message}</p>
      </div>

      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          className="absolute top-2.5 right-2.5 hover:bg-accent transition-colors cursor-pointer p-1 rounded-md"
          aria-label="Dismiss alert"
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
};

export default ErrorAlert;
