import { Link } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import "./seamlessBack.css";

export default function SeamlessBack({ to, label }) {
  return (
    <Link to={to} className="gw-seamless-back" aria-label={label}>
      <span className="gw-seamless-back-window" aria-hidden="true">
        <ArrowLeft size={18} />
        <ArrowLeft size={18} />
      </span>
      <span className="gw-seamless-back-tip" aria-hidden="true">{label}</span>
    </Link>
  );
}
