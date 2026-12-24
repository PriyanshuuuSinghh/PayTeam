import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useOutletContext } from "react-router-dom";
import { RefreshCw, Search, X } from "lucide-react";
import { useCustomerServiceAvailability } from "./useCustomerServices.js";
import { customerServiceCatalog, customerServiceGroups, directoryServiceStatus, matchesService, serviceTileId } from "./customerServiceCatalog.js";
import { serviceFromHash, selectExplorerService } from "./serviceExplorer.js";
import ServiceExplorerDetails, { ServiceStatus } from "./ServiceExplorerDetails.jsx";
import "./customerServices.css";

export function CustomerServicesContent({
  available = {}, approved, verificationPending = false, verificationFailed = false,
  availabilityStatus = "ready", serviceStates = {}, addMoneyOptions = [],
  fetching = false, refresh, retryVerification,
}) {
  const location = useLocation();
  const [query, setQuery] = useState("");
  const [preferredKey, setPreferredKey] = useState(() => serviceFromHash(location.hash)?.key ?? null);
  const searchInput = useRef(null);
  const workspace = useRef(null);
  const detail = useRef(null);

  // A workspace search result selects the corresponding service, even when
  // a local filter previously hid it. Preserve the existing hash targets.
  useEffect(() => {
    const service = serviceFromHash(location.hash);
    if (service) {
      setQuery("");
      setPreferredKey(service.key);
    }
  }, [location.key, location.hash]);

  const matching = customerServiceCatalog.filter(service => matchesService(service, query));
  const checking = approved && ["idle", "loading"].includes(availabilityStatus);
  const failed = availabilityStatus === "error" || Object.values(serviceStates).includes("error");
  const kycRequired = (!approved && !verificationPending && !verificationFailed) || availabilityStatus === "kyc";
  const statusContext = { available, approved, verificationPending, verificationFailed, availabilityStatus, serviceStates };
  const selected = selectExplorerService(matching, preferredKey, statusContext);

  function clearSearch() {
    setQuery("");
    searchInput.current?.focus();
  }

  function selectService(service) {
    setPreferredKey(service.key);
    if (workspace.current?.clientWidth <= 700 && detail.current) {
      detail.current.focus({ preventScroll: true });
      detail.current.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
  }

  return (
    <div className="ptg-dashboard ptg-refined-dashboard ptg-services-directory">
      <header className="ptg-dashboard-heading">
        <h1>Services</h1>
        {approved && <div className="ptg-directory-header-actions">
          <button type="button" className="ptg-pill" disabled={fetching} onClick={() => refresh?.(true)}>
            <RefreshCw size={16} aria-hidden="true" /> {fetching ? "Checking…" : failed ? "Retry" : "Refresh"}
          </button>
        </div>}
      </header>
      {kycRequired && <section className="ptg-panel ptg-directory-notice" role="status">
        <p>Complete financial KYC to use payment services.</p>
        <Link className="ptg-pill" to="/kyc">View KYC</Link>
      </section>}
      {verificationPending && !verificationFailed && <p className="ptg-directory-feedback" role="status">Checking account eligibility…</p>}
      {verificationFailed && <section className="ptg-panel ptg-directory-notice" role="status">
        <p>Could not confirm your eligibility.</p><button type="button" className="ptg-pill" onClick={retryVerification}>Retry</button>
      </section>}
      {failed && approved && <section className="ptg-panel ptg-directory-notice" role="status"><p>Some service availability checks could not be completed.</p></section>}
      <section ref={workspace} className="ptg-panel ptg-service-explorer" aria-label="Service explorer" aria-busy={checking || fetching}>
        <div className="ptg-explorer-list">
          <div className="ptg-directory-search">
            <Search size={18} aria-hidden="true" />
            <input ref={searchInput} type="search" aria-label="Search services" placeholder="Search services..." value={query} onChange={event => setQuery(event.target.value)} />
            {query && <button type="button" className="ptg-pill" aria-label="Clear service search" onClick={clearSearch}><X size={16} aria-hidden="true" /></button>}
          </div>
          {customerServiceGroups.map(group => {
            const services = matching.filter(service => service.group === group.key);
            if (!services.length) return null;
            return <section className="ptg-explorer-group" key={group.key} aria-labelledby={`service-group-${group.key}`}>
              <h2 id={`service-group-${group.key}`}>{group.title}</h2>
              <div className="ptg-explorer-rows">
                {services.map(service => {
                  const status = directoryServiceStatus(service, statusContext);
                  const Icon = service.icon;
                  return <button type="button" key={service.key} id={serviceTileId(service)} className="ptg-explorer-row"
                    aria-pressed={selected?.key === service.key} aria-controls="service-explorer-detail" data-service-state={status}
                    onClick={() => selectService(service)}>
                    <span className="ptg-explorer-row-icon" data-color={service.color}><Icon aria-hidden="true" /></span>
                    <span className="ptg-explorer-row-name">{service.name}</span>
                    <ServiceStatus status={status} />
                  </button>;
                })}
              </div>
            </section>;
          })}
          {!matching.length && <p className="ptg-directory-feedback" role="status">No matching services.</p>}
        </div>
        <div ref={detail} id="service-explorer-detail" tabIndex={-1} className="ptg-explorer-detail" aria-label="Selected service details">
          {selected ? <ServiceExplorerDetails service={selected} status={directoryServiceStatus(selected, statusContext)} context={statusContext} addMoneyOptions={addMoneyOptions} />
            : <div className="ptg-directory-empty"><Search size={23} aria-hidden="true" /><h2>No matching services</h2><button type="button" className="ptg-pill" onClick={clearSearch}>Clear search</button></div>}
        </div>
      </section>
    </div>
  );
}
export default function CustomerServicesPage() {
  const kyc = useOutletContext();
  const approved = !kyc?.failed && !kyc?.loading && kyc?.data?.view === "approved";
  const availability = useCustomerServiceAvailability(approved);
  return <CustomerServicesContent approved={approved} available={availability.flags} addMoneyOptions={availability.addMoneyOptions}
    verificationPending={Boolean(kyc?.loading)} verificationFailed={Boolean(kyc?.failed)}
    retryVerification={kyc?.refresh} availabilityStatus={availability.status} serviceStates={availability.serviceStates}
    fetching={availability.fetching} refresh={availability.refresh} />;
}
