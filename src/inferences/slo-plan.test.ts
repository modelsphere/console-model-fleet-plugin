import { afterEach, describe, expect, it, vi } from "vitest";
import { api, deployApi, type Plan, type ReleaseStatus, type SLOConfig } from "@swiss/lib/api";
import { EMPTY, formFromPlan, planRequest } from "./deployment-settings";
import { applySLO, liveSLO, previewSLO, readSLO, sloChange, upgradeSLO } from "./slo-plan";
import { extraSpec, replicaSpec, validReplicaRange } from "../replicaBounds";
import { parseValues } from "./override-yaml";

function snapshot(live: SLOConfig = { found: true, ...replicaSpec(1) }) {
  const plan: Plan = {
    apiVersion: "v1", release: { name: "m", namespace: "ns" },
    source: { model: "q", version: "2.0.0", variant: "v" },
    engine: "sglang", profile: "site", chart: { name: "sglang", version: "1.0.0" },
    hash: "old", layers: {
      derived: { model: { gpuResource: "vendor/gpu" } },
      form: { serviceId: "m", scaler: { enabled: true, minReplicas: 2, maxReplicas: 6 },
        model: { localPath: "/weights" }, sloRequirement: { enabled: true } },
      edit: { extraArgs: ["--foo"] },
    },
  };
  const status = { exists: true, revision: 3, backend: "helm" } as ReleaseStatus;
  return { plan, status, live, config: live };
}

afterEach(() => vi.restoreAllMocks());

describe("replica inputs", () => {
  it("keeps blank bounds absent and never substitutes the floor for an empty ceiling", () => {
    const compose = (scalerMin: string, scalerMax: string) =>
      planRequest({ ...EMPTY, scaler: true, scalerMin, scalerMax }, { model: "q" }).overrides!;
    expect(compose("", "").scaler).toEqual({ enabled: true });
    expect(extraSpec(compose("", ""))).toEqual({});
    expect(extraSpec(compose("2", ""))).toEqual(replicaSpec(2));
    expect(extraSpec(compose("", "5"))).toEqual(replicaSpec(undefined, 5));
    expect(validReplicaRange("4", "2")).toBe(false);
    expect(validReplicaRange("0", "")).toBe(false);
    expect(validReplicaRange("1", "bad")).toBe(false);
  });

  it("upgrades legacy bounds with live changes, preserving metrics, custom fields and unrelated YAML", () => {
    const { plan } = snapshot();
    plan.layers.edit.sloRequirement = { extraSpec: { future: true, ttftMs: 18 } };
    const seed = upgradeSLO(plan, { found: true, ...replicaSpec(1, 5), priority: 4 });
    const form = formFromPlan(seed);
    expect(form).toMatchObject({ scalerMin: "2", scalerMax: "5" });
    const request = planRequest({ ...form, scalerMax: "8" }, { model: "q", fromRelease: "m", formLayer: seed.layers.form });
    expect(request.overrides?.scaler).toEqual({ enabled: true });
    expect(extraSpec(request.overrides!)).toEqual({ ...replicaSpec(2, 8), priority: 4, future: true, ttftMs: 18 });
    expect(parseValues(request.editsYAML!)).toEqual({ extraArgs: ["--foo"] });
    expect(plan.layers.form.scaler).toHaveProperty("maxReplicas", 6);
  });

  it("migrates legacy YAML bounds when no live SLO exists and lets the form replace them", () => {
    const { plan } = snapshot();
    plan.layers.form.scaler = { enabled: false };
    plan.layers.edit.scaler = { enabled: true, minReplicas: 2, maxReplicas: 6, custom: "keep" };
    const seed = upgradeSLO(plan);
    const form = formFromPlan(seed);
    expect(form).toMatchObject({ scaler: true, scalerMin: "2", scalerMax: "6" });
    const request = planRequest({ ...form, scalerMax: "4" }, { model: "q", fromRelease: "m", formLayer: seed.layers.form });
    expect(extraSpec(request.overrides!)).toEqual(replicaSpec(2, 4));
    expect(parseValues(request.editsYAML!)).toEqual({ extraArgs: ["--foo"], scaler: { custom: "keep" } });
    expect(plan.layers.edit.scaler).toHaveProperty("maxReplicas", 6);
  });

  it("keeps fixed releases fixed while importing a live-only ceiling", () => {
    const { plan } = snapshot();
    plan.layers.form = { scaler: { enabled: false }, replicaCount: 2 };
    const seed = upgradeSLO(plan, { found: true, ...replicaSpec(1, 4) });
    const request = planRequest(formFromPlan(seed), { model: "q", fromRelease: "m", formLayer: seed.layers.form });
    expect(request.overrides).toMatchObject({ scaler: { enabled: false }, replicaCount: 2,
      sloRequirement: { enabled: true, extraSpec: replicaSpec(undefined, 4) } });
  });
});

describe("SLO upgrades", () => {
  it("rejects ambiguous live requirements and release identity mismatches", async () => {
    const { plan, status } = snapshot();
    const ref = { kind: "LLMSLORequirement", name: "m", namespace: "ns", apiVersion: "v1" };
    expect(() => liveSLO({ objects: [{ ref }, { ref: { ...ref, name: "another" } }] })).toThrow("Multiple");
    vi.spyOn(api, "releasePlan").mockResolvedValue(plan);
    vi.spyOn(api, "status").mockResolvedValue(status);
    vi.spyOn(api, "objects").mockResolvedValue({ objects: [] });
    await expect(readSLO("other", "m")).rejects.toThrow("Release changed");
  });

  it("reads the release CR and preserves intermediate priority and ranges on save", async () => {
    const { plan, status } = snapshot();
    const ranges = [{ contextLengthRangeLow: 100, metrics: [{ type: "avg", threshold: 1 }] }];
    vi.spyOn(api, "releasePlan").mockResolvedValue(plan);
    vi.spyOn(api, "status").mockResolvedValue(status);
    vi.spyOn(api, "objects").mockResolvedValue({ objects: [{
      ref: { kind: "LLMSLORequirement", name: "m", namespace: "ns", apiVersion: "v1" },
      live: { spec: { serviceId: "m", priority: 5, ...replicaSpec(1, 8), ttft: { ranges } } },
    }] });
    const current = await readSLO("ns", "m");
    expect(current.config).toMatchObject(replicaSpec(2, 8));
    const metrics = [{ type: "p95", threshold: 0.5 }];
    const { request } = sloChange(current, { highPriority: false, ttft: { default: { metrics } } });
    expect(request).toMatchObject({ namespace: "ns", fromRelease: "m", version: "2.0.0", chartVersion: "1.0.0",
      gpuResource: "vendor/gpu", overrides: { model: { localPath: "/weights" } } });
    expect(extraSpec(request.overrides!)).toEqual({ ...replicaSpec(2, 8), priority: 5, ttft: { ranges, default: { metrics } } });
    expect(parseValues(request.editsYAML!)).toEqual(plan.layers.edit);
  });

  it("requires a reviewed adoption before resetting live-only Helm fields", () => {
    const current = snapshot({ found: true, ...replicaSpec(1, 4), otps: { default: { metrics: [] } } });
    const first = sloChange(current, null);
    expect(first.adopt).toBe(true);
    expect(extraSpec(first.request.overrides!)).toHaveProperty("maximumDeployment.value", 4);
    const second = sloChange({ ...current, plan: first.expected }, null);
    expect(second.adopt).toBe(false);
    expect(extraSpec(second.request.overrides!)).toEqual({ priority: 0, ...replicaSpec(1) });
    expect(second.request.overrides?.scaler).toEqual({ enabled: true });
  });

  it.each([null, { highPriority: true }])("reviews before applying with the exact revision for %j", async edit => {
    const current = snapshot();
    const { expected } = sloChange(current, edit);
    vi.spyOn(deployApi, "plan").mockResolvedValue({ ...expected, hash: "new" });
    vi.spyOn(deployApi, "diff").mockResolvedValue({ planHash: "new", changed: true, exists: true, revision: 3, output: "+ SLO" });
    const apply = vi.spyOn(deployApi, "apply").mockResolvedValue({ planHash: "new", release: "m", revision: 4, status: "deployed", output: "" });
    const review = await previewSLO(current, edit);
    expect(deployApi.diff).toHaveBeenCalledWith({ planHash: "new" });
    expect(apply).not.toHaveBeenCalled();
    await applySLO(review);
    expect(apply).toHaveBeenCalledWith("new", 3, edit ? "Update SLO" : "Reset SLO");
  });

  it("allows an index refresh only with an unchanged pinned recipe", async () => {
    const current = snapshot();
    current.plan.source = { ...current.plan.source, ref: "old-index", digest: "same" };
    const { expected } = sloChange(current, null);
    const refreshed = { ...expected, hash: "new", source: { ...expected.source, ref: "new-index" } };
    const compose = vi.spyOn(deployApi, "plan").mockResolvedValue(refreshed);
    vi.spyOn(deployApi, "diff").mockResolvedValue({ planHash: "new", exists: true, revision: 3, changed: true, output: "" });
    await expect(previewSLO(current, null)).resolves.toHaveProperty("plan.hash", "new");
    expect(current.plan.source.ref).toBe("old-index");
    compose.mockResolvedValue({ ...refreshed, source: { ...refreshed.source, digest: "other" } });
    await expect(previewSLO(current, null)).rejects.toThrow("outside");
  });

  it("rejects unrelated plan changes, stale revisions and no-op diffs", async () => {
    const current = snapshot();
    const { expected } = sloChange(current, null);
    const compose = vi.spyOn(deployApi, "plan").mockResolvedValue({ ...expected, profile: "other" });
    const diff = vi.spyOn(deployApi, "diff");
    await expect(previewSLO(current, null)).rejects.toThrow("outside");
    compose.mockResolvedValue({ ...expected, additionalAnnotations: { unrelated: "changed" } });
    await expect(previewSLO(current, null)).rejects.toThrow("outside");
    expect(diff).not.toHaveBeenCalled();
    compose.mockResolvedValue({ ...expected, hash: "new" });
    const result = { planHash: "new", changed: true, exists: true, revision: 4, output: "" };
    diff.mockResolvedValue(result);
    await expect(previewSLO(current, null)).rejects.toThrow("Release changed");
    diff.mockResolvedValue({ ...result, revision: 0 });
    await expect(previewSLO({ ...current, status: { ...current.status, revision: 0 } }, null)).rejects.toThrow("Release changed");
    diff.mockResolvedValue({ ...result, revision: 3, changed: false });
    await expect(previewSLO(current, null)).rejects.toThrow("No SLO changes");
  });
});
