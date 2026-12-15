import { lazy, Suspense } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import {
  BackButton,
  Breadcrumbs,
  PageState,
} from "../components/SchemePageLayout";
import { useSchemeService } from "../hooks/useSchemeServices.js";
import { schemeServicesHref } from "../utils/schemeNavigation.js";
import { schemeQueryId } from "../utils/schemeValidation.js";

const ServicePricingWorkspace = lazy(() => import("./ServicePricingWorkspace"));

export default function SchemePricingPage({ schemeId, uuid }) {
  const { state } = useLocation();
  const [params] = useSearchParams();
  const version = schemeQueryId(params.get("version"));
  const resource = useSchemeService(schemeId, uuid, version);
  const { data: service } = resource;
  const back = schemeServicesHref(schemeId, state?.servicesOffset);
  return (
    <div className="space-y-4">
      <BackButton to={back} state={{ fromList: state?.fromList }} />
      <Breadcrumbs
        items={[
          {
            label: "Scheme Manager",
            to: "/admin/schemes" + (state?.fromList ?? ""),
          },
          {
            label: "Manage Scheme",
            to: back,
            state: { fromList: state?.fromList },
          },
          { label: "Configure Service" },
        ]}
      />
      {!service && (
        <h1 className="text-2xl font-semibold">Configure Service</h1>
      )}
      {service && resource.error && (
        <p role="alert" className="scheme-feedback scheme-feedback--error">
          {resource.error}
        </p>
      )}
      <PageState resource={service ? { ...resource, error: null } : resource}>
        {(item) => (
          <>
            <Suspense
              fallback={
                <p
                  className="scheme-manager__surface scheme-loading"
                  role="status"
                >
                  Loading pricing workspace…
                </p>
              }
            >
              <ServicePricingWorkspace
                key={JSON.stringify([schemeId, uuid, version])}
                service={item}
                historical={Boolean(version)}
                reloadService={resource.refresh}
                updateService={resource.replaceData}
              />
            </Suspense>
          </>
        )}
      </PageState>
    </div>
  );
}
