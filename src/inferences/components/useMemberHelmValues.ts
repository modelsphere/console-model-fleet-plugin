import { useEffect, useState } from "react";
import type { HelmValues, PlanRequest } from "@swiss/lib/api";
import type { InferenceMemberConfigAdapter } from "../../memberConfigTypes";
import { parseValues, type Values } from "../override-yaml";

export function useMemberHelmValues(load: InferenceMemberConfigAdapter["helmValues"], request?: PlanRequest) {
  const [result, setResult] = useState<{ request: PlanRequest; data?: HelmValues; defaults?: Values; error?: Error }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!request || !load) return;
    const controller = new AbortController();
    const { signal } = controller;
    void load({ ...request }, signal).then(data => {
      if (signal.aborted) return;
      parseValues(data.overrides);
      setResult({ request, data, defaults: parseValues(data.defaults) });
    }).catch(error => {
      if (!signal.aborted) setResult({ request, error: error instanceof Error ? error : new Error(String(error)) });
    });
    return () => controller.abort();
  }, [request, load, retry]);
  const current = result?.request === request ? result : undefined;
  return {
    data: current?.data,
    defaults: current?.defaults,
    error: current?.error,
    loading: !!request && !!load && !current,
    retry: () => { setResult(undefined); setRetry(n => n + 1); },
  };
}
