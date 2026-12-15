import { useLocation } from "react-router-dom";
import { WorkspaceHeader } from "./SchemePageLayout";
import { schemeServicesHref } from "../utils/schemeNavigation.js";

export default function SchemeSecondaryHeader({
  scheme,
  schemeId,
  title,
  subtitle,
}) {
  const { state } = useLocation();
  const servicesHref = schemeServicesHref(schemeId, state?.servicesOffset);
  return (
    <WorkspaceHeader
      scheme={scheme}
      schemeId={schemeId}
      title={title}
      subtitle={subtitle}
      backTo={
        typeof state?.fromList === "string"
          ? "/admin/schemes" + state.fromList
          : servicesHref
      }
      schemeServicesHref={servicesHref}
    />
  );
}
