import type { DiffResult, Plan, PlanRequest, ReleaseStatus } from "@swiss/lib/api";

// The diff carries the optimistic lock that apply sends back as expectRevision.
// Swiss treats revision zero as an opt-out from locking, so a diff offering zero
// is not something to apply against.
export function matchesUpgradeDiff(plan: Plan, diff: DiffResult) {
  return !!plan.hash && diff.planHash === plan.hash && diff.exists === true &&
    Number.isSafeInteger(diff.revision) && diff.revision > 0;
}

// Whether the stored plan changed under a form that froze its hash.
//
// The hash covers what a release composes to, so a concurrent apply that changes any effective
// value moves it. Measured against swiss: the same values re-composed keep the hash, changing
// one (priority 0 -> 3) moves it, and moving a value between layers without changing it keeps
// it -- the server honours the new placement and hashes the same plan. So this cannot see a
// concurrent apply that only rearranges layers; that apply renders no different object, and
// overwriting it costs the layout rather than anything that runs. Every concurrent change that
// alters what runs does move the hash, and the Helm revision alone does not: a layer-only apply
// advances the LLMService generation and leaves the revision where it was.
export function storedPlanChanged(frozen: string | undefined, live: string | undefined) {
  if (!frozen || !live) return true;
  return frozen !== live;
}

// Whether the release moved under a form that froze its status when it opened.
//
// Both sides must come from api.status(). The diff's revision is swiss's own lock
// counter and tracks the LLMService generation, while status reports the Helm
// revision; the two advance together only while every apply changes the rendered
// manifest. An apply that rewrites plan layers alone -- moving a value between
// layers, or recording in the plan an SLO the deployed CR already carries --
// advances the generation and leaves the Helm revision where it was. Comparing
// them then rejects every save, with no way back: a generation cannot be lowered,
// and each later apply advances both counters and preserves the gap.
//
// uid is read alongside the revision, so a release deleted and reinstalled onto the same
// revision still reads as moved. Not knowing is not the same as knowing it stayed: a status
// that cannot be read -- the query erroring, or not having answered yet -- leaves the guard
// with nothing to compare, and answering "unchanged" there would skip it silently. Such a
// case reports moved, so the caller stops and the user reopens against a status that can
// be read.
export function releaseMoved(frozen: Pick<ReleaseStatus, "revision" | "uid"> | undefined,
                             live: Pick<ReleaseStatus, "revision" | "uid"> | undefined) {
  if (!frozen || !live) return true;
  if (frozen.uid && live.uid && frozen.uid !== live.uid) return true;
  if (!Number.isSafeInteger(frozen.revision) || !Number.isSafeInteger(live.revision)) return true;
  return frozen.revision !== live.revision;
}

export function requestFromPlan(request: PlanRequest, plan: Plan, overrides: Record<string, unknown>, catalog?: string): PlanRequest {
  return {
    ...request, fromRelease: undefined,
    catalog: plan.source.catalogName || catalog || request.catalog,
    model: plan.source.model, version: plan.source.version, variant: plan.source.variant,
    release: plan.release.name, namespace: plan.release.namespace,
    chartVersion: plan.chart.version, overrides,
  };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
  return JSON.stringify(value) ?? "undefined";
}

export function samePlanBaseline(before: Plan, after: Plan, normalize: (layers: Plan["layers"]) => void): boolean {
  const snapshot = (plan: Plan) => {
    const layers = structuredClone(plan.layers ?? {});
    normalize(layers);
    return canonical({ release: plan.release, source: plan.source, chart: plan.chart, engine: plan.engine, profile: plan.profile, additionalAnnotations: plan.additionalAnnotations ?? {}, layers });
  };
  return snapshot(before) === snapshot(after);
}
