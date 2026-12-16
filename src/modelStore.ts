import type { DownloadedModelFile } from "./api";
import type { WizardModel } from "./creation";

function norm(value?: string): string {
  return (value ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function repoTail(value?: string): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return "";
  const parts = trimmed.split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : trimmed;
}

export function matchesCatalogModel(
  file: DownloadedModelFile,
  model: Pick<WizardModel, "name" | "label" | "catalog" | "source">,
): boolean {
  if (file.matchedRecipe?.model) {
    if (
      file.matchedRecipe.model === model.name &&
      (!file.matchedRecipe.catalog || !model.catalog || file.matchedRecipe.catalog === model.catalog)
    ) {
      return true;
    }
  }
  const modelKeys = new Set(
    [model.name, model.label, model.source?.hf, repoTail(model.source?.hf)]
      .map(norm)
      .filter(Boolean),
  );
  const fileKeys = [file.name, file.source, repoTail(file.source), repoTail(file.fullPath)]
    .map(norm)
    .filter(Boolean);
  return fileKeys.some((key) => modelKeys.has(key));
}

export const DEFAULT_MODEL_LABEL_PREFIX = "model.modelsphere.dev";

export interface GroupedDownloadedPath {
  key: string;
  labelPrefix: string;
  eligible: boolean;
  eligibleNodes: string[];
  fullPath: string;
  name: string;
  source: string;
  nodes: string[];
  sizeBytes?: number;
  matchesModel: boolean;
}

export interface ResolvedModelWeightLabel {
  modelKey: string;
  labelPrefix: string;
  fullPath: string;
  nodes: string[];
}

function validLabelKey(key?: string): string {
  const trimmed = (key ?? "").trim();
  if (!trimmed || trimmed.includes("/")) return "";
  return trimmed;
}

export function groupDownloadedPaths(
  files: readonly DownloadedModelFile[],
  model?: Pick<WizardModel, "name" | "label" | "catalog" | "source">,
): GroupedDownloadedPath[] {
  const byPath = new Map<string, GroupedDownloadedPath>();
  for (const file of files) {
    if (!file.fullPath) continue;
    const matched = model ? matchesCatalogModel(file, model) : false;
    const eligible = file.eligible !== false;
    const key = validLabelKey(file.key);
    const labelPrefix = (file.labelPrefix ?? "").trim().replace(/\/+$/, "") || DEFAULT_MODEL_LABEL_PREFIX;
    const existing = byPath.get(file.fullPath);
    if (existing) {
      if (file.node && !existing.nodes.includes(file.node)) existing.nodes.push(file.node);
      if (eligible) {
        existing.eligible = true;
        if (file.node && !existing.eligibleNodes.includes(file.node)) existing.eligibleNodes.push(file.node);
      }
      if (!existing.key && key) existing.key = key;
      existing.matchesModel = existing.matchesModel || matched;
      if (!existing.sizeBytes && file.sizeBytes) existing.sizeBytes = file.sizeBytes;
      continue;
    }
    byPath.set(file.fullPath, {
      key,
      labelPrefix,
      eligible,
      eligibleNodes: eligible && file.node ? [file.node] : [],
      fullPath: file.fullPath,
      name: file.name || repoTail(file.fullPath),
      source: file.source || "",
      nodes: file.node ? [file.node] : [],
      sizeBytes: file.sizeBytes,
      matchesModel: matched,
    });
  }
  return [...byPath.values()].sort((a, b) => Number(b.matchesModel) - Number(a.matchesModel) || a.name.localeCompare(b.name));
}

export function resolveModelWeightLabel(
  files: readonly DownloadedModelFile[],
  model?: Pick<WizardModel, "name" | "label" | "catalog" | "source">,
  options?: { localPath?: string; preferredNodes?: ReadonlySet<string> },
): ResolvedModelWeightLabel | undefined {
  if (!files.length) return undefined;
  const grouped = groupDownloadedPaths(files, model);
  const normalizedPath = (options?.localPath ?? "").trim().replace(/\/+$/, "");

  if (normalizedPath) {
    const exact = grouped.find((item) => item.fullPath.replace(/\/+$/, "") === normalizedPath);
    if (!exact || !exact.key || !exact.eligible) return undefined;
    return {
      modelKey: exact.key,
      labelPrefix: exact.labelPrefix,
      fullPath: exact.fullPath,
      nodes: exact.eligibleNodes.length ? exact.eligibleNodes : exact.nodes,
    };
  }

  if (!model) return undefined;
  const eligibleMatches = grouped.filter((item) => item.matchesModel && item.key && item.eligible);
  if (!eligibleMatches.length) return undefined;

  const preferred = options?.preferredNodes;
  if (preferred && preferred.size > 0) {
    const onPreferred = eligibleMatches
      .map((item) => ({
        item,
        hits: item.eligibleNodes.filter((node) => preferred.has(node)).length,
      }))
      .filter((entry) => entry.hits > 0)
      .sort((a, b) => b.hits - a.hits || a.item.fullPath.localeCompare(b.item.fullPath));
    if (!onPreferred.length) return undefined;
    const chosen = onPreferred[0].item;
    return {
      modelKey: chosen.key,
      labelPrefix: chosen.labelPrefix,
      fullPath: chosen.fullPath,
      nodes: chosen.eligibleNodes.length ? chosen.eligibleNodes : chosen.nodes,
    };
  }

  const chosen = eligibleMatches[0];
  return {
    modelKey: chosen.key,
    labelPrefix: chosen.labelPrefix,
    fullPath: chosen.fullPath,
    nodes: chosen.eligibleNodes.length ? chosen.eligibleNodes : chosen.nodes,
  };
}

/**
 * Injects a required nodeAffinity matchExpression (`<labelKey> In [<labelValue>]`)
 * into overrides.affinity, replacing any previous expression sharing the same
 * label prefix. Using affinity.nodeAffinity (instead of top-level nodeSelector)
 * works uniformly across every inference chart (sglang, vllm, minimax-h3, etc.)
 * and composes with Swiss's GPU product nodeAffinity via AndTerms.
 */
export function withModelLabelNodeAffinity(
  overrides: Record<string, unknown> | undefined,
  labelKey: string,
  labelValue = "ready",
): Record<string, unknown> {
  const next = overrides && typeof overrides === "object" ? structuredClone(overrides) : {};
  const trimmedKey = labelKey.trim();
  if (!trimmedKey) return next;
  const slash = trimmedKey.indexOf("/");
  const prefix = slash > 0 ? trimmedKey.slice(0, slash + 1) : "";
  const expr = { key: trimmedKey, operator: "In", values: [labelValue] };

  const affinity = (next.affinity && typeof next.affinity === "object" && !Array.isArray(next.affinity)
    ? { ...(next.affinity as Record<string, unknown>) }
    : {}) as Record<string, unknown>;
  const nodeAffinity = (affinity.nodeAffinity && typeof affinity.nodeAffinity === "object" && !Array.isArray(affinity.nodeAffinity)
    ? { ...(affinity.nodeAffinity as Record<string, unknown>) }
    : {}) as Record<string, unknown>;
  const required = (nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution
    && typeof nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution === "object"
    && !Array.isArray(nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution)
    ? { ...(nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution as Record<string, unknown>) }
    : {}) as Record<string, unknown>;
  const rawTerms = Array.isArray(required.nodeSelectorTerms) ? required.nodeSelectorTerms : [];

  const applyToTerm = (term: unknown) => {
    const obj = term && typeof term === "object" && !Array.isArray(term)
      ? { ...(term as Record<string, unknown>) }
      : {};
    const rawExprs = Array.isArray(obj.matchExpressions) ? obj.matchExpressions : [];
    const kept = rawExprs.filter((item) => {
      if (!item || typeof item !== "object") return true;
      const k = (item as { key?: unknown }).key;
      if (typeof k !== "string") return true;
      if (k === trimmedKey) return false;
      if (prefix && k.startsWith(prefix)) return false;
      return true;
    });
    return { ...obj, matchExpressions: [...kept, expr] };
  };

  required.nodeSelectorTerms = rawTerms.length > 0 ? rawTerms.map(applyToTerm) : [applyToTerm({})];
  nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution = required;
  affinity.nodeAffinity = nodeAffinity;
  next.affinity = affinity;
  return next;
}

export function formatModelSize(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 100 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}
