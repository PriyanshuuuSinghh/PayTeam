import { describePricing, newRule } from "../utils/pricingWorkspace.js";

export default function SchemePublicationChanges({ review }) {
  const value = (status) =>
    status === null ? "Not linked" : status === 1 ? "Active" : "Inactive";
  return (
    <>
      <p className="text-sm">
        Publishing records the changes below for the entire scheme. Only
        approved operators can be used by customers.
      </p>
      {review.changes.length ? (
        <ul className="space-y-3">
          {review.changes.map((service) => (
            <li key={service.serviceId} className="scheme-rule text-sm">
              <strong>{service.serviceName}</strong>
              <ul className="mt-2 space-y-2">
                {service.changes.map((change) => (
                  <li key={change.operatorId ?? "status"}>
                    {change.operatorId ? (
                      <>
                        <strong>{change.operatorName}</strong>
                        <div>
                          Service charge: {describePricing(change.from?.charge)}{" "}
                          → {describePricing(change.to?.charge)}
                        </div>
                        <div>
                          Instant charge:{" "}
                          {describePricing(
                            change.from?.instantCharge ?? newRule("disabled"),
                          )}{" "}
                          →{" "}
                          {describePricing(
                            change.to?.instantCharge ?? newRule("disabled"),
                          )}
                        </div>
                        <div>
                          Coins value:{" "}
                          {change.from?.coinsMultiplier ?? "0.0000"} →{" "}
                          {change.to?.coinsMultiplier ?? "0.0000"}
                        </div>
                      </>
                    ) : (
                      <>
                        Availability: {value(change.from)} → {value(change.to)}
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      ) : (
        !review.blocker && (
          <p className="scheme-manager__muted text-sm">
            No differences in service availability or operator pricing.
          </p>
        )
      )}
      {review.version?.status === "draft" && (
        <p className="scheme-manager__muted text-sm">
          Only supported pricing rules are published. Obsolete pricing metadata is cleared from the new version; historical versions remain unchanged.
        </p>
      )}
      {review.operatorTransition && (
        <p className="scheme-manager__muted text-sm">
          The five standard methods will replace previous methods automatically
          when provider configuration and all affected published schemes are
          ready. Until then, current checkout methods are preserved.
        </p>
      )}
      {review.cashbackTransitions?.length > 0 && (
        <ul className="list-disc pl-5 text-sm">
          {review.cashbackTransitions.map((row) => (
            <li key={`${row.serviceId}:${row.operatorId}`}>
              {row.serviceName} / {row.operatorName} (
              {row.versions
                .map((version) =>
                  version === "draft" ? "saved changes" : version,
                )
                .join(", ")}
              )
            </li>
          ))}
        </ul>
      )}
      {review.blocker && (
        <p role="alert" className="scheme-feedback scheme-feedback--error">
          {review.blocker}
        </p>
      )}
    </>
  );
}

