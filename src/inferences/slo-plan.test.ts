import { afterEach, describe, expect, it, vi } from "vitest";
import { api, deployApi, type Plan, type ReleaseStatus } from "@swiss/lib/api";
import { EMPTY, formFromPlan, planRequest } from "./deployment-settings";
import { applySLO, previewSLO, readSLO, sloChange, upgradeSLO } from "./slo-plan";
import { extraSpec, replicaBounds, replicaSpec, validReplicaRange } from "../replicaBounds";
import { parseValues } from "./override-yaml";

function snapshot() {
  const plan: Plan = {
    apiVersion: "v1", release: { name: "m", namespace: "ns" },
    source: { model: "q", version: "2.0.0", variant: "v" },
    engine: "sglang", profile: "site", chart: { name: "sglang", version: "1.0.0" },
    hash: "old", layers: {
      derived: { model: { gpuResource: "vendor/gpu" } },
      form: { serviceId: "m", scaler: { enabled: true },
        model: { localPath: "/weights" }, sloRequirement: { enabled: true, extraSpec: replicaSpec(2, 6) } },
      edit: { extraArgs: ["--foo"] },
    },
  };
  const status = { exists: true, revision: 3, backend: "helm" } as ReleaseStatus;
  return { plan, status, config: { found: true, ...replicaSpec(2, 6) } };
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

  it("uses only SLO replica fields even when an old scaler has limits", () => {
    const { plan } = snapshot();
    const scaler = { enabled: true, minReplicas: 1, maxReplicas: 8 };
    expect(replicaBounds({ scaler })).toEqual({ min: undefined, max: undefined });
    plan.layers.form.scaler = scaler;
    plan.layers.form.sloRequirement = { enabled: true, extraSpec: replicaSpec(2) };
    const form = formFromPlan(upgradeSLO(plan));
    expect(form).toMatchObject({ scaler: true, scalerMin: "2", scalerMax: "" });
    const request = planRequest(form, { model: "q", fromRelease: "m", formLayer: plan.layers.form });
    expect(request.overrides?.scaler).toEqual({ enabled: true });
    expect(extraSpec(request.overrides!)).toEqual(replicaSpec(2));
  });

  it("updates SLO bounds from current YAML without losing unrelated values", () => {
    const { plan } = snapshot();
    plan.layers.edit.sloRequirement = { extraSpec: { ...replicaSpec(undefined, 5), future: true, ttftMs: 18 } };
    const seed = upgradeSLO(plan);
    const form = formFromPlan(seed);
    expect(form).toMatchObject({ scalerMin: "2", scalerMax: "5" });
    const request = planRequest({ ...form, scalerMax: "8" }, { model: "q", fromRelease: "m", formLayer: seed.layers.form });
    expect(extraSpec(request.overrides!)).toEqual({ ...replicaSpec(2, 8), future: true, ttftMs: 18 });
    expect(parseValues(request.editsYAML!)).toEqual({ extraArgs: ["--foo"] });
    expect(extraSpec(plan.layers.edit)).toHaveProperty("maximumDeployment.value", 5);
  });
});

describe("SLO upgrades", () => {
  it("rejects release identity mismatches", async () => {
    const { plan, status } = snapshot();
    vi.spyOn(api, "releasePlan").mockResolvedValue(plan);
    vi.spyOn(api, "status").mockResolvedValue(status);
    await expect(readSLO("other", "m")).rejects.toThrow("Release changed");
  });

  it("does not enable a disabled SLO through reset", async () => {
    const { plan, status } = snapshot();
    plan.layers.edit.sloRequirement = { enabled: false };
    vi.spyOn(api, "releasePlan").mockResolvedValue(plan);
    vi.spyOn(api, "status").mockResolvedValue(status);
    const compose = vi.spyOn(deployApi, "plan");
    const current = await readSLO("ns", "m");
    await expect(previewSLO(current, null)).rejects.toThrow("No managed SLO");
    expect(compose).not.toHaveBeenCalled();
  });

  it("reads the Plan and preserves intermediate priority and ranges on save", async () => {
    const { plan, status } = snapshot();
    const ranges = [{ contextLengthRangeLow: 100, metrics: [{ type: "avg", threshold: 1 }] }];
    plan.layers.edit.sloRequirement = { extraSpec: { ...replicaSpec(undefined, 8), priority: 5, ttft: { ranges } } };
    vi.spyOn(api, "releasePlan").mockResolvedValue(plan);
    vi.spyOn(api, "status").mockResolvedValue(status);
    const objects = vi.spyOn(api, "objects");
    const slo = vi.spyOn(deployApi, "slo");
    const current = await readSLO("ns", "m");
    expect(objects).not.toHaveBeenCalled();
    expect(slo).not.toHaveBeenCalled();
    expect(current.config).toMatchObject({ ...replicaSpec(2, 8), priority: 5 });
    const metrics = [{ type: "p95", threshold: 0.5 }];
    const { request } = sloChange(current, { highPriority: false, ttft: { default: { metrics } } });
    expect(request).toMatchObject({ namespace: "ns", fromRelease: "m", version: "2.0.0", chartVersion: "1.0.0",
      gpuResource: "vendor/gpu", overrides: { model: { localPath: "/weights" } } });
    expect(extraSpec(request.overrides!)).toEqual({ ...replicaSpec(2, 8), priority: 5, ttft: { ranges, default: { metrics } } });
    expect(parseValues(request.editsYAML!)).toEqual({ extraArgs: ["--foo"] });
  });

  it("resets managed fields in one plan and keeps unrelated settings and the original intact", () => {
    const current = snapshot();
    current.plan.layers.edit.sloRequirement = { extraSpec: { priority: 5, future: true, otps: { default: { metrics: [] } } } };
    const original = structuredClone(current.plan);
    const { request } = sloChange(current, null);
    expect(extraSpec(request.overrides!)).toEqual({ priority: 0, ...replicaSpec(1), future: true });
    expect(request.overrides?.scaler).toEqual({ enabled: true });
    expect(current.plan).toEqual(original);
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
