// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { api, deployApi, type Plan, type ReleaseStatus } from "@swiss/lib/api";
import { SLOCard } from "./SLOCard";
import { extraSpec, replicaSpec } from "../../replicaBounds";
import zh from "@inferences/locales/zh-CN.json";
import en from "@inferences/locales/en-US.json";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("previews without writing, then imports and resets a legacy SLO in separately confirmed revisions", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let revision = 1;
  let current = {
    release: { name: "m", namespace: "ns" },
    source: { model: "q", variant: "v" },
    chart: { name: "sglang", version: "1.0.0" },
    layers: { form: { serviceId: "m", scaler: { enabled: false }, replicaCount: 1 } },
    hash: "old",
  } as unknown as Plan;
  let proposed: Plan;
  vi.spyOn(api, "status").mockImplementation(async () => ({ exists: true, revision, backend: "helm" }) as ReleaseStatus);
  vi.spyOn(api, "releasePlan").mockImplementation(async () => current);
  vi.spyOn(api, "objects").mockImplementation(async () => ({ objects: [{
    ref: { kind: "LLMSLORequirement", apiVersion: "v1", name: "m", namespace: "ns" },
    live: { spec: revision === 1 ? replicaSpec(1, 4) : extraSpec(current.layers.form) },
  }] }));
  vi.spyOn(deployApi, "plan").mockImplementation(async request => {
    proposed = { ...current, hash: "next-" + revision, layers: { form: request.overrides! } };
    return proposed;
  });
  vi.spyOn(deployApi, "diff").mockImplementation(async () =>
    ({ planHash: proposed.hash, exists: true, revision, changed: true, output: "diff-" + revision }));
  const apply = vi.spyOn(deployApi, "apply").mockImplementation(async (hash, rev) => {
    expect(hash).toBe(proposed.hash);
    expect(rev).toBe(revision);
    current = proposed;
    return { planHash: hash, revision: ++revision, release: "m", status: "deployed", output: "" };
  });
  const click = async (key: "reset" | "back" | "import" | "apply" | "preview") => {
    const find = () => Array.from(container.querySelectorAll("button")).find(b =>
      !b.disabled && [zh.slo[key], en.slo[key]].includes(b.textContent!.trim()));
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
      expect(find()).toBeDefined();
    });
    await act(async () => find()!.click());
  };
  try {
    await act(async () => root.render(<QueryClientProvider client={client}>
      <SLOCard namespace="ns" release="m" canEdit />
    </QueryClientProvider>));
    await click("reset");
    await click("back");
    const maximum = () => container.querySelector<HTMLInputElement>('[aria-label="maximum replicas"]');
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      expect(maximum()?.value).toBe("4");
    });
    const input = maximum()!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "7");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("preview");
    await click("back");
    expect(extraSpec(proposed!.layers.form)).toHaveProperty("maximumDeployment.value", 7);
    expect(apply).not.toHaveBeenCalled();
    await click("reset");
    await click("import");
    await click("apply");
    expect(apply.mock.calls.map(call => call[1])).toEqual([1, 2]);
    expect(extraSpec(current.layers.form)).toEqual({ priority: 0, ...replicaSpec(1) });
  } finally {
    await act(async () => root.unmount());
    client.clear();
    container.remove();
  }
});
