import { useSearchParams } from "react-router-dom";

export function useSchemePageOffset(navigationOptions) {
  const [params, setParams] = useSearchParams();
  const offset = Math.max(0, Number(params.get("offset")) || 0);

  function setOffset(value) {
    const next = new URLSearchParams(params);
    if (value) next.set("offset", String(value));
    else next.delete("offset");
    setParams(next, navigationOptions);
  }

  return { offset, setOffset };
}
