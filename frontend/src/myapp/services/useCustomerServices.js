import { useEffect, useState } from "react";
import api from "../../api/axios";
import { useAuth } from "../auth/useAuth.js";

export function useCustomerServices(enabled) {
  const { user } = useAuth();
  const owner = enabled && user?.id;
  const [snapshot, setSnapshot] = useState(null);
  useEffect(() => {
    if (!owner) {
      setSnapshot(null);
      return;
    }
    let controller;
    async function refresh() {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      try {
        const { data } = await api.get("/payments/customer/services", { signal });
        if (!signal.aborted) setSnapshot({ owner, flags: data.data });
      } catch {
        if (!signal.aborted) setSnapshot(null);
      }
    }
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.removeEventListener("focus", refresh);
    };
  }, [owner]);
  return owner && snapshot?.owner === owner ? snapshot.flags : {};
}
