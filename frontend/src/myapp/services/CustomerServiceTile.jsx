import { Link } from "react-router-dom";
import { isCatalogServiceAvailable, serviceTileId, serviceStatusLabels } from "./customerServiceCatalog.js";

export default function CustomerServiceTile({ service, available, approved, directoryStatus }) {
  const { name, icon: Icon, color, to } = service;
  const usable = isCatalogServiceAvailable(service, available, approved) &&
    (directoryStatus === undefined || ["available", "shortcut"].includes(directoryStatus));
  const content = (
    <>
      <span className="ptg-service-icon" data-service-color={color}><Icon aria-hidden="true" /></span>
      <span className="ptg-service-copy">
        <span className="ptg-service-name">{name}</span>
        {directoryStatus !== undefined
          ? <small className="ptg-directory-status" data-status={directoryStatus}>{serviceStatusLabels[directoryStatus]}</small>
          : !usable && <small>Unavailable</small>}
      </span>
    </>
  );
  const id = serviceTileId(service);
  return usable ? (
    <Link className="ptg-service" data-service-state="available" id={id} to={to}>
      {content}
    </Link>
  ) : (
    <div className="ptg-service" data-service-state="unavailable" id={id} aria-disabled="true" tabIndex={-1}>
      {content}
    </div>
  );
}
