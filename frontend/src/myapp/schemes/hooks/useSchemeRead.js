import { useReadApi } from "../../../hooks/useReadApi.js";
import { schemeManagerError } from "../utils/schemeErrors.js";

export function useSchemeRead(key, load) {
  const result = useReadApi({
    key: ["scheme", ...key],
    load: ({ signal }) => load(signal),
    group: "schemes",
  });
  return { ...result, error: result.error && schemeManagerError(result.error) };
}
