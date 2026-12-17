type Values = Record<string, unknown>;

export function record(value: unknown): Values {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Values : {};
}

export function extraSpec(values: Values) {
  return record(record(values.sloRequirement).extraSpec);
}

// Only explicit replica bounds in the SLO participate in the GPU budget.
export function replicaBounds(values: Values) {
  const spec = extraSpec(values);
  const read = (bound: Values) => bound.type === "replica" ? bound.value : undefined;
  return { min: read(record(spec.minimumDeployment)), max: read(record(spec.maximumDeployment)) };
}

export function replicaSpec(min?: number, max?: number) {
  return {
    ...(min != null && { minimumDeployment: { type: "replica", value: min } }),
    ...(max != null && { maximumDeployment: { type: "replica", value: max } }),
  };
}

export function clearReplicaBounds(layer: Values) {
  const scaler = record(layer.scaler);
  delete scaler.minReplicas;
  delete scaler.maxReplicas;
  const spec = extraSpec(layer);
  for (const key of ["minimumDeployment", "maximumDeployment"]) {
    if (record(spec[key]).type === "replica") delete spec[key];
  }
}

export function usesDefaultCeiling(values: Values) {
  return record(values.scaler).enabled === true && replicaBounds(values).max == null;
}

export function countRange(min: number, max: number, defaultCeiling = false) {
  if (defaultCeiling) return `≥${min}`;
  return min === max ? String(min) : `${min}–${max}`;
}

export function validReplicaRange(min: string, max: string) {
  return [min, max].every(raw => !raw.trim() || (Number.isSafeInteger(Number(raw)) && Number(raw) > 0))
    && (!min.trim() || !max.trim() || Number(min) <= Number(max));
}
