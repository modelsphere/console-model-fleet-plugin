import { gpuProductsOf } from "@swiss/lib/affinity";
import { api, deployApi, type Plan, type PlanRequest, type ReleaseObjects, type SLOConfig, type SLOEdit } from "@swiss/lib/api";
import { extraSpec, record, replicaSpec } from "../replicaBounds";
import { mergeValues, valuesYaml, type Values } from "./override-yaml";
import { matchesUpgradeDiff, samePlanBaseline } from "./plan-composition";
import { planValues } from "./recovery";

const fields = ["minimumDeployment", "maximumDeployment", "priority", "ttft", "otps"] as const;

export function liveSLO(objects: ReleaseObjects): SLOConfig | undefined {
  const requirements = objects.objects.filter(o => o.ref.kind === "LLMSLORequirement");
  if (requirements.length > 1) throw new Error("Multiple SLO requirements found for this release.");
  const [object] = requirements;
  if (object?.error) throw new Error(object.error);
  const spec = object?.live?.spec;
  if (!spec) return;
  return { found: true, route: String(spec.serviceId ?? ""),
    ...Object.fromEntries(fields.filter(k => spec[k] != null).map(k => [k, spec[k]])) };
}

// CRD defaults alone do not supersede bounds entered in the old scaler form.
function managedSpec(plan: Plan, live?: SLOConfig): Values {
  const layers = mergeValues(plan.layers.form ?? {}, plan.layers.edit ?? {});
  const scaler = record(layers.scaler);
  const spec = structuredClone(extraSpec(layers));
  if (live?.found) {
    for (const key of fields) {
      const value = live[key];
      if (value == null) continue;
      if (key === "priority" && value === 0 && spec.priority == null) continue;
      if (key === "minimumDeployment" && live.minimumDeployment?.type === "replica" &&
          live.minimumDeployment.value === 1 && !spec.minimumDeployment) continue;
      spec[key] = value;
    }
    if (live.highPriority && live.priority == null) spec.priority = 10;
  }
  if (scaler.enabled === true) {
    const legacy = replicaSpec(scaler.minReplicas as number, scaler.maxReplicas as number);
    return { ...legacy, ...spec };
  }
  return spec;
}

function withSpec(plan: Plan, spec: Values): Plan {
  const layers = structuredClone(plan.layers);
  const form = layers.form ??= {};
  for (const layer of [form, layers.edit]) {
    if (!layer) continue;
    const scaler = record(layer.scaler);
    delete scaler.minReplicas;
    delete scaler.maxReplicas;
    if (!Object.keys(scaler).length) delete layer.scaler;
    const slo = record(layer.sloRequirement);
    delete slo.extraSpec;
    if (layer === layers.edit) delete slo.enabled;
    if (!Object.keys(slo).length) delete layer.sloRequirement;
  }
  form.sloRequirement = { ...record(form.sloRequirement), enabled: true, extraSpec: spec };
  if (layers.edit && !Object.keys(layers.edit).length) delete layers.edit;
  return { ...plan, layers };
}

export function upgradeSLO(plan: Plan, live?: SLOConfig) {
  // Older plans may set the mode and limits only in edit YAML. Lift just
  // these controls into the form so the old edit layer cannot win on submit.
  const keys = ["enabled", "minReplicas", "maxReplicas"];
  if (keys.some(key => Object.hasOwn(record(plan.layers.edit?.scaler), key))) {
    const layers = structuredClone(plan.layers);
    const form = layers.form ??= {};
    const scaler = record(form.scaler);
    const edits = record(layers.edit.scaler);
    for (const key of keys) {
      if (Object.hasOwn(edits, key)) scaler[key] = edits[key];
      delete edits[key];
    }
    form.scaler = scaler;
    if (!Object.keys(edits).length) delete layers.edit.scaler;
    if (!Object.keys(layers.edit).length) delete layers.edit;
    plan = { ...plan, layers };
  }
  if (!live?.found && (!plan.layers.edit?.sloRequirement || record(planValues(plan).sloRequirement).enabled === false))
    return plan;
  return withSpec(plan, managedSpec(plan, live));
}

export async function readSLO(namespace: string, release: string) {
  const status = await api.status(namespace, release);
  const [plan, objects] = await Promise.all([
    api.releasePlan(namespace, release), api.objects(namespace, release),
  ]);
  if (plan.release.namespace !== namespace || plan.release.name !== release)
    throw new Error("Release changed. Reopen the SLO editor.");
  const live = liveSLO(objects) ?? await deployApi.slo(namespace, release);
  const config: SLOConfig = { ...live, ...managedSpec(plan, live) };
  return { plan, status, live, config };
}

type Snapshot = Awaited<ReturnType<typeof readSLO>>;

export function sloChange(snapshot: Snapshot, edit: SLOEdit | null) {
  const { plan, live, status } = snapshot;
  let spec = managedSpec(plan, live);
  const previous = extraSpec(planValues(plan));
  // Helm keeps live-only fields omitted from both manifests. Adopt those
  // fields in a reviewed revision before asking Helm to remove them.
  const adopt = !edit && status.backend !== "llmsvc" &&
    (["maximumDeployment", "ttft", "otps"] as const).some(k => live[k] != null && previous[k] == null);
  if (edit) {
    const { highPriority, route: _route, ...patch } = edit;
    if (highPriority != null && highPriority !== (Number(spec.priority ?? 0) >= 10))
      patch.priority = highPriority ? 10 : 0;
    spec = mergeValues(spec, patch);
    const min = record(spec.minimumDeployment);
    const max = record(spec.maximumDeployment);
    if (min.type === max.type && Number(min.value) > Number(max.value))
      throw new Error("Minimum deployment exceeds maximum deployment.");
  } else if (!adopt) {
    for (const key of [...fields, "ttftMs", "tpotMs"]) delete spec[key];
    Object.assign(spec, replicaSpec(1), { priority: 0 });
  }
  const expected = withSpec(plan, spec);
  const gpuResource = record(plan.layers.derived?.model).gpuResource;
  const gpuProducts = gpuProductsOf(expected.layers.form);
  const request: PlanRequest = {
    ...(gpuProducts.length && { gpuProducts }),
    namespace: plan.release.namespace, fromRelease: plan.release.name,
    version: plan.source.version, chartVersion: plan.chart.version,
    gpuResource: typeof gpuResource === "string" ? gpuResource : undefined,
    overrides: expected.layers.form, editsYAML: valuesYaml(expected.layers.edit ?? {}),
  };
  return { request, expected, adopt };
}

export async function previewSLO(snapshot: Snapshot, edit: SLOEdit | null) {
  const { status, live } = snapshot;
  if (!live.found || !status.exists || status.external) throw new Error("No managed SLO to update.");
  const { request, expected, adopt } = sloChange(snapshot, edit);
  const plan = await deployApi.plan(request);
  // The catalog index ref changes when unrelated recipes are published.
  // Only accept that difference when the pinned recipe digest still matches.
  if (expected.source.digest && expected.source.digest === plan.source.digest)
    expected.source = { ...expected.source, ref: plan.source.ref };
  if (!plan.hash || !samePlanBaseline(expected, plan, () => {}))
    throw new Error("The composed plan differs outside the requested SLO change. Review it in Upgrade.");
  const diff = await deployApi.diff({ planHash: plan.hash });
  if (!matchesUpgradeDiff(plan, diff, status.revision))
    throw new Error("Release changed. Reopen the SLO editor.");
  if (!diff.changed) throw new Error("No SLO changes to apply.");
  return { plan, diff, adopt, reset: !edit };
}

export function applySLO(review: Awaited<ReturnType<typeof previewSLO>>) {
  const note = review.adopt ? "Import existing SLO before reset" : review.reset ? "Reset SLO" : "Update SLO";
  return deployApi.apply(review.plan.hash, review.diff.revision, note);
}
