import { gpuProductsOf } from "@swiss/lib/affinity";
import { api, deployApi, type Plan, type PlanRequest, type SLOConfig, type SLOEdit } from "@swiss/lib/api";
import { extraSpec, record, replicaSpec } from "../replicaBounds";
import { mergeValues, valuesYaml, type Values } from "./override-yaml";
import { matchesUpgradeDiff, releaseMoved, samePlanBaseline, storedPlanChanged } from "./plan-composition";
import { planValues } from "./recovery";

const fields = ["minimumDeployment", "maximumDeployment", "priority", "ttft", "otps"] as const;

// Only the user-owned layers are rewritten. Defaults stay in their original layers.
function managedSpec(plan: Plan) {
  return extraSpec(mergeValues(plan.layers.form ?? {}, plan.layers.edit ?? {}));
}

function withSpec(plan: Plan, spec: Values): Plan {
  const layers = structuredClone(plan.layers);
  const form = layers.form ??= {};
  if (layers.edit?.sloRequirement) {
    const slo = record(layers.edit.sloRequirement);
    delete slo.extraSpec;
    delete slo.enabled;
    if (!Object.keys(slo).length) delete layers.edit.sloRequirement;
  }
  form.sloRequirement = { ...record(form.sloRequirement), enabled: true, extraSpec: spec };
  if (layers.edit && !Object.keys(layers.edit).length) delete layers.edit;
  return { ...plan, layers };
}

// Make current YAML overrides editable without leaving a higher-priority
// second copy of the same SLO fields in the submitted plan.
export function upgradeSLO(plan: Plan) {
  if (!plan.layers.edit?.sloRequirement || record(planValues(plan).sloRequirement).enabled !== true)
    return plan;
  return withSpec(plan, managedSpec(plan));
}

export async function readSLO(namespace: string, release: string) {
  const status = await api.status(namespace, release);
  const plan = await api.releasePlan(namespace, release);
  if (plan.release.namespace !== namespace || plan.release.name !== release)
    throw new Error("Release changed. Reopen the SLO editor.");
  const values = planValues(plan);
  const spec = extraSpec(values);
  const config: SLOConfig = {
    found: record(values.sloRequirement).enabled === true,
    route: String(values.serviceId ?? release),
    ...Object.fromEntries(fields.filter(key => spec[key] != null).map(key => [key, spec[key]])),
  };
  return { plan, status, config };
}

type Snapshot = Awaited<ReturnType<typeof readSLO>>;

export function sloChange({ plan, config }: Snapshot, edit: SLOEdit | null) {
  let spec = structuredClone(managedSpec(plan));
  if (edit) {
    const { highPriority, route: _route, ...patch } = edit;
    if (highPriority != null && highPriority !== (Number(config.priority ?? 0) >= 10))
      patch.priority = highPriority ? 10 : 0;
    spec = mergeValues(spec, patch);
    const min = record(spec.minimumDeployment);
    const max = record(spec.maximumDeployment);
    if (min.type === max.type && Number(min.value) > Number(max.value))
      throw new Error("Minimum deployment exceeds maximum deployment.");
  } else {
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
  return { request, expected };
}

export async function previewSLO(snapshot: Snapshot, edit: SLOEdit | null) {
  const { status, config } = snapshot;
  if (!config.found || !status.exists || status.external) throw new Error("No managed SLO to update.");
  const { request, expected } = sloChange(snapshot, edit);
  const plan = await deployApi.plan(request);
  // The catalog index ref changes when unrelated recipes are published.
  // Only accept that difference when the pinned recipe digest still matches.
  if (expected.source.digest && expected.source.digest === plan.source.digest)
    expected.source = { ...expected.source, ref: plan.source.ref };
  if (!plan.hash || !samePlanBaseline(expected, plan, () => {}))
    throw new Error("The composed plan differs outside the requested SLO change. Review it in Upgrade.");
  const { namespace, name } = snapshot.plan.release;
  const [live, latest] = await Promise.all([api.status(namespace, name), api.releasePlan(namespace, name)]);
  if (releaseMoved(status, live) || storedPlanChanged(snapshot.plan.hash, latest.hash))
    throw new Error("Release changed. Reopen the SLO editor.");
  const diff = await deployApi.diff({ planHash: plan.hash });
  if (!matchesUpgradeDiff(plan, diff))
    throw new Error("Release changed. Reopen the SLO editor.");
  if (!diff.changed) throw new Error("No SLO changes to apply.");
  return { plan, diff, reset: !edit };
}

export function applySLO(review: Awaited<ReturnType<typeof previewSLO>>) {
  const note = review.reset ? "Reset SLO" : "Update SLO";
  return deployApi.apply(review.plan.hash, review.diff.revision, note);
}
