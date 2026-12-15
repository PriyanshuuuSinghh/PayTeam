import { Link } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import "./seamlessBack.css";

export default function SeamlessBack({ to, state, label = "Back", onClick, disabled = false }) {
  const content = (
    <>
      <span className="gw-seamless-back-window" aria-hidden="true">
        <ArrowLeft size={18} />
        <ArrowLeft size={18} />
      </span>
      <span className="gw-seamless-back-tip" aria-hidden="true">{label}</span>
    </>
  );

  if (to != null && !disabled) {
    return (
      <Link to={to} state={state} className="gw-seamless-back" aria-label={label} onClick={onClick}>
        {content}
      </Link>
    );
  }

  return (
    <button type="button" className="gw-seamless-back" aria-label={label} onClick={onClick} disabled={disabled}>
      {content}
    </button>
  );
}
