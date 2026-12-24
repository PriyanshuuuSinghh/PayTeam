import { Link } from "react-router-dom";
import { ArrowRight, CalendarDays, Zap } from "lucide-react";
import { formatMoney } from "../../components/workspace/format.js";
import { isCatalogServiceAvailable, serviceStatusLabels } from "./customerServiceCatalog.js";
import { serviceDetails, unavailableDescriptions, statusMessages } from "./serviceExplorer.js";

export function ServiceStatus({ status }) {
  return <span className="ptg-explorer-status" data-status={status}>{serviceStatusLabels[status]}</span>;
}

function AddMoneyOptions({ options }) {
  const modes = new Set(options.flatMap(gateway => gateway.modes.map(mode => mode.settlementType)));
  return <section className="ptg-explorer-section">
    <h3>Payment options</h3>
    {modes.size ? <>
      <dl className="ptg-explorer-modes">
        {modes.has("INSTANT") && <div><dt><Zap size={21} aria-hidden="true" /> Instant</dt><dd>Subject to the selected gateway's payment verification</dd></div>}
        {modes.has("T_PLUS_1") && <div><dt><CalendarDays size={21} aria-hidden="true" /> T+1 settlement</dt><dd>Available after verified settlement</dd></div>}
      </dl>
      <details className="ptg-explorer-limits">
        <summary>View gateway amount limits</summary>
        <div className="ptg-table-scroll">
          <table>
            <thead><tr><th scope="col">Gateway</th><th scope="col">Settlement</th><th scope="col">Minimum</th><th scope="col">Maximum</th></tr></thead>
            <tbody>{options.flatMap(gateway => gateway.modes.map(mode => <tr key={gateway.gatewayCode + ":" + mode.settlementType}>
              <td>{gateway.name}</td><td>{mode.settlementType === "INSTANT" ? "Instant" : "T+1"}</td>
              <td>{formatMoney(mode.minimum)}</td><td>{formatMoney(mode.maximum)}</td>
            </tr>))}</tbody>
          </table>
        </div>
      </details>
    </> : <p>Choose an available gateway to review its settlement options and amount limits.</p>}
  </section>;
}

export default function ServiceExplorerDetails({ service, status, context, addMoneyOptions = [] }) {
  const details = serviceDetails[service.key];
  const usable = ["available", "shortcut"].includes(status) && isCatalogServiceAvailable(service, context.available, context.approved);
  const Icon = service.icon;
  return <>
    <header className="ptg-explorer-detail-head">
      <span className="ptg-explorer-detail-icon" data-color={service.color}><Icon aria-hidden="true" /></span>
      <div className="ptg-explorer-detail-title">
        <div><h2>{service.name}</h2><ServiceStatus status={status} /></div>
        <p>{details?.description ?? unavailableDescriptions[service.key]}</p>
      </div>
      {usable && details && <Link className="ptg-pill ptg-explorer-primary" to={service.to}>{details.action}<ArrowRight size={17} aria-hidden="true" /></Link>}
    </header>
    {usable && details ? <>
      {service.key === "addMoney" && <AddMoneyOptions options={addMoneyOptions} />}
      <section className="ptg-explorer-section">
        <h3>{details.heading}</h3>
        <dl className="ptg-explorer-facts">{details.rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      </section>
      {details.note && <p className="ptg-explorer-note">{details.note}</p>}
    </> : <section className="ptg-explorer-section ptg-explorer-unavailable">
      <h3>{serviceStatusLabels[status]}</h3>
      <p>{service.to ? statusMessages[status] : "Payment through this service is not currently supported."}</p>
    </section>}
  </>;
}
