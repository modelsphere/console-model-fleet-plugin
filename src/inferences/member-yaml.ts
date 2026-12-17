import type { Form } from "@swiss/components/DeploySettings";
import type { GPUSpec, Plan, Variant } from "@swiss/lib/api";
import { answerAt } from "@swiss/lib/inputs";
import { formFromPlan } from "./deployment-settings";
import { mergeValues, sameValue, valuesYaml, type Values } from "./override-yaml";
import { recoverySettings, type RecoverySettings } from "./recovery";

const map = (value: unknown): value is Values => !!value && typeof value === "object" && !Array.isArray(value);

// Only explicit keys belong in the YAML. An omitted optional form field
// inherits its default, whereas writing null would delete that default.
export function explicitChanges(base: Values, values: Values): Values {
  return Object.fromEntries(Object.entries(values).flatMap(([key, value]) => {
    const old = base[key];
    if (sameValue(old, value)) return [];
    if (map(old) && map(value)) {
      const delta = explicitChanges(old, value);
      return Object.keys(delta).length ? [[key, delta]] : [];
    }
    return [[key, value]];
  }));
}

// Show the full form layer even before the first edit. Keep the raw text
// while YAML is invalid so the operator can finish typing or fix it.
export function customYaml(current: Values, edits: string, parsed?: Values) {
  return parsed ? valuesYaml(mergeValues(current, parsed)) : edits;
}

// Use the same inverse as the deployment form. Compare two projections so
// unrelated fields (including empty inputs and UI-only flags) stay untouched.
export function syncMemberYaml(
  text: string, values: Values, base: Values, previous: Values, form: Form,
  recovery: RecoverySettings, variant: Variant, gpuSpecs: GPUSpec[] | undefined,
  project: (form: Form, recovery: RecoverySettings) => Values,
) {
  const decode = (layer: Values) => {
    const decoded = formFromPlan({
      release: { name: form.serviceId, namespace: form.namespace },
      layers: { catalog: variant.values ?? {}, form: layer },
    } as unknown as Plan, gpuSpecs, variant);
    // The upgrade decoder normally needs release annotations for patched inputs.
    // A draft has no release, so read these directly from its current values.
    for (const input of variant.inputs ?? []) {
      const value = answerAt(layer, input.key, input.patcher);
      if (value !== undefined) decoded.inputs[input.key] = value;
    }
    return decoded;
  };
  const effective = mergeValues(base, values);
  const before = decode(previous);
  const after = decode(effective);
  const next = { ...form };
  const locked = new Set(["edits", "namespace", "serviceId", "modelRoute", "route", "gpuProducts", "gpuResource", "pd"]);
  for (const key of Object.keys(after) as (keyof Form)[]) {
    if (!locked.has(key) && !sameValue(before[key], after[key])) Object.assign(next, { [key]: after[key] });
  }
  if (map(values.lws) && values.lws.replicas != null) next.replicaCount = String(values.lws.replicas);
  const nextRecovery = sameValue(previous.continuationGateway, effective.continuationGateway)
    ? recovery : recoverySettings(effective);

  // A field the form can reproduce stays in the form layer. Only manual
  // extras need edit.yaml's higher precedence.
  const represented = project(next, nextRecovery);
  const remaining = explicitChanges(represented, values);
  next.edits = sameValue(remaining, values) ? text : valuesYaml(remaining);
  return { form: next, recovery: nextRecovery };
}
