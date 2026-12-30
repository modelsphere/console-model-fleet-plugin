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
  // Swiss derives serviceId and returns it in the form layer even when the stored plan does
  // not carry it, so a plan composed from a release's own stored layers does not come back
  // as those layers. The editor cannot send what it was never given, and cannot tell that
  // key from a concurrent change, so a release whose stored form layer lacks it could never
  // be saved. Adopt it only when the editor held none; one it did hold is still compared,
  // and a server that answers with a different id still fails the baseline.
  const derivedServiceId = record(plan.layers.form).serviceId;
  if (derivedServiceId !== undefined && record(expected.layers.form).serviceId === undefined)
    expected.layers.form = { ...record(expected.layers.form), serviceId: derivedServiceId };
  if (!plan.hash || !samePlanBaseline(expected, plan, () => {}))
    throw new Error("The composed plan differs outside the requested SLO change. Review it in Upgrade.");
  // The diff is read first, then the release is read again, so that every interval is
  // covered by one check or the other. Reading the release before the diff leaves the
  // gap between them uncovered: a concurrent save lands there, these reads still hold
  // the state they opened on, and the diff comes back carrying the lock for the save
  // that just happened -- a lock matchesUpgradeDiff accepts, since it no longer
  // compares against a frozen revision. applySLO would then submit a plan composed
  // before that save, with a lock valid after it, and undo it. Reading afterwards puts
  // the gap behind the checks, and expectRevision guards what follows. DeploySheet's
  // dry run is ordered the same way.
  const diff = await deployApi.diff({ planHash: plan.hash });
  const { namespace, name } = snapshot.plan.release;
  const [live, latest] = await Promise.all([api.status(namespace, name), api.releasePlan(namespace, name)]);
  if (!matchesUpgradeDiff(plan, diff) || releaseMoved(status, live) ||
      storedPlanChanged(snapshot.plan.hash, latest.hash))
    throw new Error("Release changed. Reopen the SLO editor.");
  if (!diff.changed) throw new Error("No SLO changes to apply.");
  return { plan, diff, reset: !edit };
}

export function applySLO(review: Awaited<ReturnType<typeof previewSLO>>) {
  const note = review.reset ? "Reset SLO" : "Update SLO";
  return deployApi.apply(review.plan.hash, review.diff.revision, note);
}
