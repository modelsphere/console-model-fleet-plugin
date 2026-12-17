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

function repoOrgAndName(value?: string): string {
  const trimmed = (value ?? "").trim().replace(/^\/+|\/+$/g, "");
  if (!trimmed) return "";
  const parts = trimmed.split("/").filter(Boolean);
  if (parts.length < 2) return "";
  return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
}

export function matchesCatalogModel(
  file: DownloadedModelFile,
  model: Pick<WizardModel, "name" | "label" | "catalog" | "source">,
): boolean {
  if (file.matchedRecipe?.model) {
    return (
      file.matchedRecipe.model === model.name &&
      (!file.matchedRecipe.catalog || !model.catalog || file.matchedRecipe.catalog === model.catalog)
    );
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

/**
 * Stronger match check used before automatically pre-filling a weight path or
 * attaching a scheduling constraint without explicit user selection.
 * Rejects contradictory matchedRecipe identities and requires either an exact
 * matchedRecipe match or a full repo-id (`org/name`) match rather than a bare
 * directory basename match.
 */
export function matchesCatalogModelStrict(
  file: DownloadedModelFile,
  model: Pick<WizardModel, "name" | "label" | "catalog" | "source">,
): boolean {
  if (file.matchedRecipe?.model) {
    return (
      file.matchedRecipe.model === model.name &&
      (!file.matchedRecipe.catalog || !model.catalog || file.matchedRecipe.catalog === model.catalog)
    );
  }
  const hf = (model.source?.hf ?? "").trim();
  if (hf && hf.includes("/")) {
    const expected = norm(hf);
    const candidates = [file.name, file.source, repoOrgAndName(file.fullPath)]
      .filter((item) => Boolean(item && item.includes("/")))
      .map(norm)
      .filter(Boolean);
    return candidates.includes(expected);
  }
  const exactModel = norm(model.name);
  if (!exactModel) return false;
  return [file.name, file.source].map(norm).filter(Boolean).includes(exactModel);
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
  strictMatchesModel?: boolean;
}

export interface ResolvedModelWeightLabel {
  modelKey: string;
  labelPrefix: string;
  fullPath: string;
  nodes: string[];
}

export function normalizeModelPath(path?: string): string {
  const trimmed = (path ?? "").trim();
  if (!trimmed) return "";
  return trimmed.replace(/\/+$/, "") || "/";
}

function validLabelKey(key?: string): string {
  const trimmed = (key ?? "").trim();
  if (!trimmed || trimmed.includes("/")) return "";
  return trimmed;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function groupDownloadedPaths(
  files: readonly DownloadedModelFile[],
  model?: Pick<WizardModel, "name" | "label" | "catalog" | "source">,
): GroupedDownloadedPath[] {
  const byIdentity = new Map<string, GroupedDownloadedPath>();
  for (const file of files) {
    const normalizedPath = normalizeModelPath(file.fullPath);
    if (!normalizedPath) continue;
    const matched = model ? matchesCatalogModel(file, model) : false;
    const strictMatched = model ? matchesCatalogModelStrict(file, model) : false;
    const eligible = file.eligible !== false;
    const key = validLabelKey(file.key);
    const labelPrefix = (file.labelPrefix ?? "").trim().replace(/\/+$/, "") || DEFAULT_MODEL_LABEL_PREFIX;
    const groupKey = `${normalizedPath}\0${labelPrefix}\0${key}`;
    const existing = byIdentity.get(groupKey);
    if (existing) {
      if (file.node && !existing.nodes.includes(file.node)) existing.nodes.push(file.node);
      if (eligible) {
        existing.eligible = true;
        if (file.node && !existing.eligibleNodes.includes(file.node)) existing.eligibleNodes.push(file.node);
      }
      existing.matchesModel = existing.matchesModel || matched;
      existing.strictMatchesModel = Boolean(existing.strictMatchesModel || strictMatched);
      if (!existing.sizeBytes && file.sizeBytes) existing.sizeBytes = file.sizeBytes;
      continue;
    }
    byIdentity.set(groupKey, {
      key,
      labelPrefix,
      eligible,
      eligibleNodes: eligible && file.node ? [file.node] : [],
      fullPath: file.fullPath.trim(),
      name: file.name || repoTail(file.fullPath),
      source: file.source || "",
      nodes: file.node ? [file.node] : [],
      sizeBytes: file.sizeBytes,
      matchesModel: matched,
      strictMatchesModel: strictMatched,
    });
  }
  return [...byIdentity.values()].sort(
    (a, b) =>
      Number(b.matchesModel) - Number(a.matchesModel) ||
      a.name.localeCompare(b.name) ||
      a.key.localeCompare(b.key),
  );
}

function toResolvedWeightLabel(item: GroupedDownloadedPath): ResolvedModelWeightLabel {
  return {
    modelKey: item.key,
    labelPrefix: item.labelPrefix,
    fullPath: item.fullPath,
    nodes: item.eligibleNodes.length ? item.eligibleNodes : item.nodes,
  };
}

export function resolveModelWeightLabel(
  files: readonly DownloadedModelFile[],
  model?: Pick<WizardModel, "name" | "label" | "catalog" | "source">,
  options?: { localPath?: string; preferredNodes?: ReadonlySet<string> },
): ResolvedModelWeightLabel | undefined {
  if (!files.length) return undefined;
  const grouped = groupDownloadedPaths(files, model);
  const normalizedPath = normalizeModelPath(options?.localPath);
  const preferred = options?.preferredNodes;

  if (normalizedPath) {
    const pathMatches = grouped.filter((item) => normalizeModelPath(item.fullPath) === normalizedPath);
    if (!pathMatches.length) return undefined;
    const modelPathMatches = model ? pathMatches.filter((item) => item.matchesModel) : [];
    const candidates = modelPathMatches.length > 0 ? modelPathMatches : pathMatches;
    const eligible = candidates.filter((item) => item.key && item.eligible);
    if (!eligible.length) return undefined;
    if (eligible.length === 1) return toResolvedWeightLabel(eligible[0]);
    if (preferred && preferred.size > 0) {
      const scored = eligible
        .map((item) => ({
          item,
          hits: item.eligibleNodes.filter((node) => preferred.has(node)).length,
        }))
        .filter((entry) => entry.hits > 0)
        .sort((a, b) => b.hits - a.hits || a.item.key.localeCompare(b.item.key));
      if (scored.length === 1 || (scored.length > 1 && scored[0].hits > scored[1].hits)) {
        return toResolvedWeightLabel(scored[0].item);
      }
    }
    return undefined;
  }

  if (!model) return undefined;
  const eligibleMatches = grouped.filter((item) => item.strictMatchesModel && item.key && item.eligible);
  if (!eligibleMatches.length) return undefined;

  if (preferred && preferred.size > 0) {
    const onPreferred = eligibleMatches
      .map((item) => ({
        item,
        hits: item.eligibleNodes.filter((node) => preferred.has(node)).length,
      }))
      .filter((entry) => entry.hits > 0)
      .sort((a, b) => b.hits - a.hits || a.item.fullPath.localeCompare(b.item.fullPath) || a.item.key.localeCompare(b.item.key));
    if (!onPreferred.length) return undefined;
    if (onPreferred.length > 1 && onPreferred[0].hits === onPreferred[1].hits && onPreferred[0].item.key !== onPreferred[1].item.key) {
      return undefined;
    }
    return toResolvedWeightLabel(onPreferred[0].item);
  }

  if (eligibleMatches.length > 1 && new Set(eligibleMatches.map((item) => item.key)).size > 1) {
    return undefined;
  }
  return toResolvedWeightLabel(eligibleMatches[0]);
}

const PD_AFFINITY_ROLES = ["prefill", "decode"] as const;

function applyModelLabelToAffinity(
  rawAffinity: unknown,
  trimmedKey: string,
  prefix: string,
  labelValue: string,
): Record<string, unknown> {
  const expr = { key: trimmedKey, operator: "In", values: [labelValue] };
  const affinity = isPlainRecord(rawAffinity) ? { ...rawAffinity } : {};
  const nodeAffinity = isPlainRecord(affinity.nodeAffinity) ? { ...affinity.nodeAffinity } : {};
  const required = isPlainRecord(nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution)
    ? { ...nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution }
    : {};
  const rawTerms = Array.isArray(required.nodeSelectorTerms) ? required.nodeSelectorTerms : [];

  const applyToTerm = (term: unknown) => {
    const obj = isPlainRecord(term) ? { ...term } : {};
    const rawExprs = Array.isArray(obj.matchExpressions) ? obj.matchExpressions : [];
    const kept = rawExprs.filter((item) => {
      if (!isPlainRecord(item)) return true;
      const k = item.key;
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
  return affinity;
}

function removeModelLabelFromAffinity(
  rawAffinity: unknown,
  trimmedKey: string,
  labelValue: string,
): Record<string, unknown> | undefined {
  if (!isPlainRecord(rawAffinity)) return undefined;
  const affinity = { ...rawAffinity };
  if (!isPlainRecord(affinity.nodeAffinity)) return affinity;
  const nodeAffinity = { ...affinity.nodeAffinity };
  if (!isPlainRecord(nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution)) return affinity;
  const required = { ...nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution };
  if (!Array.isArray(required.nodeSelectorTerms)) return affinity;

  const isTrackedExpr = (item: unknown) => {
    if (!isPlainRecord(item)) return false;
    return (
      item.key === trimmedKey &&
      item.operator === "In" &&
      Array.isArray(item.values) &&
      item.values.length === 1 &&
      item.values[0] === labelValue
    );
  };

  let changed = false;
  const nextTerms: unknown[] = [];
  for (const term of required.nodeSelectorTerms) {
    if (!isPlainRecord(term) || !Array.isArray(term.matchExpressions)) {
      nextTerms.push(term);
      continue;
    }
    const kept = term.matchExpressions.filter((item) => {
      const drop = isTrackedExpr(item);
      if (drop) changed = true;
      return !drop;
    });
    const nextTerm: Record<string, unknown> = { ...term };
    if (kept.length > 0) {
      nextTerm.matchExpressions = kept;
    } else {
      delete nextTerm.matchExpressions;
    }
    const hasFields = Array.isArray(nextTerm.matchFields) && nextTerm.matchFields.length > 0;
    if (kept.length > 0 || hasFields || Object.keys(nextTerm).length > 0) {
      nextTerms.push(nextTerm);
    }
  }
  if (!changed) return rawAffinity;

  if (nextTerms.length > 0) {
    required.nodeSelectorTerms = nextTerms;
    nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution = required;
  } else {
    delete nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution;
  }
  if (Object.keys(nodeAffinity).length > 0) {
    affinity.nodeAffinity = nodeAffinity;
  } else {
    delete affinity.nodeAffinity;
  }
  return Object.keys(affinity).length > 0 ? affinity : undefined;
}

function hasRequiredNodeSelectorTerms(rawAffinity: unknown): boolean {
  if (!isPlainRecord(rawAffinity)) return false;
  const na = rawAffinity.nodeAffinity;
  if (!isPlainRecord(na)) return false;
  const req = na.requiredDuringSchedulingIgnoredDuringExecution;
  if (!isPlainRecord(req)) return false;
  return Array.isArray(req.nodeSelectorTerms) && req.nodeSelectorTerms.length > 0;
}

/**
 * Injects a required nodeAffinity matchExpression (`<labelKey> In [<labelValue>]`)
 * into overrides.affinity (and any effective pd.<role>.affinityReplace),
 * replacing any previous expression sharing the same label prefix. Using
 * affinity.nodeAffinity (instead of top-level nodeSelector) works uniformly
 * across every inference chart (sglang, vllm, minimax-h3, etc.) and composes
 * with Swiss's GPU product nodeAffinity via AndTerms.
 */
export function withModelLabelNodeAffinity(
  overrides: Record<string, unknown> | undefined,
  labelKey: string,
  labelValue = "ready",
  options?: { baseValues?: Record<string, unknown>; pdOnly?: boolean; existingOnly?: boolean },
): Record<string, unknown> {
  const next = isPlainRecord(overrides) ? structuredClone(overrides) : {};
  const trimmedKey = labelKey.trim();
  if (!trimmedKey) return next;
  const slash = trimmedKey.indexOf("/");
  const prefix = slash > 0 ? trimmedKey.slice(0, slash + 1) : "";

  if (!options?.pdOnly && (!options?.existingOnly || hasRequiredNodeSelectorTerms(next.affinity))) {
    next.affinity = applyModelLabelToAffinity(next.affinity, trimmedKey, prefix, labelValue);
  }

  const nextPd = isPlainRecord(next.pd) ? { ...next.pd } : undefined;
  const basePd = isPlainRecord(options?.baseValues?.pd) ? options.baseValues.pd : undefined;
  let pdChanged = false;
  const updatedPd: Record<string, unknown> = nextPd ? { ...nextPd } : {};

  for (const role of PD_AFFINITY_ROLES) {
    const overrideRole = isPlainRecord(nextPd?.[role]) ? nextPd[role] : undefined;
    const baseRole = isPlainRecord(basePd?.[role]) ? basePd[role] : undefined;
    const effectiveReplace = isPlainRecord(overrideRole?.affinityReplace)
      ? overrideRole.affinityReplace
      : overrideRole?.affinityReplace === undefined && isPlainRecord(baseRole?.affinityReplace)
        ? baseRole.affinityReplace
        : undefined;
    if (!effectiveReplace) continue;
    updatedPd[role] = {
      ...(overrideRole ?? {}),
      affinityReplace: applyModelLabelToAffinity(effectiveReplace, trimmedKey, prefix, labelValue),
    };
    pdChanged = true;
  }

  if (pdChanged) {
    next.pd = updatedPd;
  }
  return next;
}

/**
 * Removes a previously auto-injected required nodeAffinity matchExpression
 * (`<labelKey> In [<labelValue>]`) from overrides.affinity and any
 * pd.<role>.affinityReplace, preserving all unrelated user and GPU affinity.
 */
export function withoutModelLabelNodeAffinity(
  overrides: Record<string, unknown> | undefined,
  labelKey: string,
  labelValue = "ready",
): Record<string, unknown> {
  const next = isPlainRecord(overrides) ? structuredClone(overrides) : {};
  const trimmedKey = labelKey.trim();
  if (!trimmedKey) return next;

  if (isPlainRecord(next.affinity)) {
    const cleaned = removeModelLabelFromAffinity(next.affinity, trimmedKey, labelValue);
    if (cleaned) next.affinity = cleaned;
    else delete next.affinity;
  }

  if (isPlainRecord(next.pd)) {
    const nextPd = { ...next.pd };
    for (const role of PD_AFFINITY_ROLES) {
      const roleCfg = nextPd[role];
      if (!isPlainRecord(roleCfg) || !isPlainRecord(roleCfg.affinityReplace)) continue;
      const cleaned = removeModelLabelFromAffinity(roleCfg.affinityReplace, trimmedKey, labelValue);
      const nextRole = { ...roleCfg };
      if (cleaned) nextRole.affinityReplace = cleaned;
      else delete nextRole.affinityReplace;
      if (Object.keys(nextRole).length > 0) nextPd[role] = nextRole;
      else delete nextPd[role];
    }
    if (Object.keys(nextPd).length > 0) next.pd = nextPd;
    else delete next.pd;
  }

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

// Synchronous SHA-256 matching Go's crypto/sha256 for deterministic model-store labelkey encoding.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, "0")).join("");
}

function cleanPosixPath(raw: string): string {
  const normalized = raw.trim().replace(/\\/g, "/");
  if (!normalized) return "";
  const isAbs = normalized.startsWith("/");
  const stack: string[] = [];
  for (const part of normalized.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length && stack[stack.length - 1] !== "..") stack.pop();
      else if (!isAbs) stack.push("..");
      continue;
    }
    stack.push(part);
  }
  return (isAbs ? "/" : "") + stack.join("/");
}

function cleanRelPath(relPath: string): string {
  const stripped = relPath.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  const cleaned = cleanPosixPath(stripped);
  if (!cleaned || cleaned === "." || cleaned === "/" || cleaned === ".." || cleaned.startsWith("../")) {
    return "";
  }
  return cleaned.replace(/^\/+|\/+$/g, "");
}

function isAlnumChar(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || (code >= 48 && code <= 57);
}

function isValidK8sLabelName(s: string): boolean {
  if (!s || s.length > 63) return false;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    const alnum = isAlnumChar(code);
    const allowed = alnum || code === 45 || code === 95 || code === 46; // - _ .
    if (!allowed) return false;
    if ((i === 0 || i === s.length - 1) && !alnum) return false;
  }
  return true;
}

function trimNonAlnum(s: string): string {
  let start = 0;
  while (start < s.length && !isAlnumChar(s.charCodeAt(start))) start++;
  let end = s.length;
  while (end > start && !isAlnumChar(s.charCodeAt(end - 1))) end--;
  return s.slice(start, end);
}

/**
 * Byte-for-byte port of model-store/pkg/labelkey.Encode(relPath).
 */
export function encodeModelLabelKey(relPath: string): string {
  const cleaned = cleanRelPath(relPath);
  if (!cleaned) return "";
  if (!cleaned.includes("/") && isValidK8sLabelName(cleaned)) {
    return cleaned;
  }
  const suffix = sha256Hex(cleaned).slice(0, 8);
  let out = "";
  let prevDash = false;
  for (let i = 0; i < cleaned.length; i++) {
    const code = cleaned.charCodeAt(i);
    if (isAlnumChar(code) || code === 95 || code === 46) {
      out += cleaned[i];
      prevDash = false;
    } else if (!prevDash) {
      out += "-";
      prevDash = true;
    }
  }
  let sanitized = trimNonAlnum(out);
  const maxPrefix = 63 - 1 - 8; // 54
  if (sanitized.length > maxPrefix) {
    sanitized = trimNonAlnum(sanitized.slice(0, maxPrefix));
  }
  if (!sanitized) return `m-${suffix}`;
  return `${sanitized}-${suffix}`;
}

export interface DerivedLocalModelLabel {
  key: string;
  labelPrefix: string;
  fullLabel: string;
  relPath: string;
  rootDir: string;
}

/**
 * Derives the deterministic model-store Node label from an absolute mount path
 * when it lies strictly inside one of the configured modelDirs (preferring the
 * longest matching root). In strict org/name mode, requires at least 2 segments
 * (`<org>/<name>`) when `strictDepth` is true.
 */
export function deriveModelLabelFromLocalPath(
  localPath: string | undefined,
  modelDirs: readonly string[] | undefined,
  labelPrefix = DEFAULT_MODEL_LABEL_PREFIX,
  options?: { strictOrgName?: boolean },
): DerivedLocalModelLabel | undefined {
  if (!localPath || !modelDirs?.length) return undefined;
  const cleanLocal = cleanPosixPath(localPath);
  if (!cleanLocal.startsWith("/")) return undefined;

  let bestRoot = "";
  let bestRel = "";
  for (const dir of modelDirs) {
    const cleanRoot = cleanPosixPath(dir);
    if (!cleanRoot || !cleanRoot.startsWith("/")) continue;
    const prefixWithSlash = cleanRoot === "/" ? "/" : `${cleanRoot}/`;
    if (!cleanLocal.startsWith(prefixWithSlash)) continue;
    const rel = cleanRelPath(cleanLocal.slice(prefixWithSlash.length));
    if (!rel) continue;
    if (cleanRoot.length > bestRoot.length) {
      bestRoot = cleanRoot;
      bestRel = rel;
    }
  }
  if (!bestRoot || !bestRel) return undefined;
  if (options?.strictOrgName && bestRel.split("/").filter(Boolean).length < 2) {
    return undefined;
  }
  const key = encodeModelLabelKey(bestRel);
  if (!key) return undefined;
  const cleanPrefix = labelPrefix.trim().replace(/\/+$/, "") || DEFAULT_MODEL_LABEL_PREFIX;
  return {
    key,
    labelPrefix: cleanPrefix,
    fullLabel: `${cleanPrefix}/${key}`,
    relPath: bestRel,
    rootDir: bestRoot,
  };
}

export interface WeightCandidateNode {
  name: string;
  gpus: number;
  freeGpus?: number;
}

export interface MemberWeightAvailability {
  status: "ready" | "downloading" | "missing" | "insufficient";
  localPath: string;
  rootDir: string;
  relPath: string;
  labelKey: string;
  readyNodes: string[];
  downloadingNodes: string[];
  incompleteNodes: string[];
  /** Candidate compatible GPU nodes that do not yet have ready/downloading weights, sorted by free GPUs descending. */
  missingNodes: string[];
  /** Minimum nodes needed to satisfy the member's minCards / topology. */
  neededNodes: number;
  /** Recommended nodes to download weights onto to satisfy neededNodes and usable GPU capacity. */
  recommendedDownloadNodes: string[];
}

export interface HostnameConstraint {
  /** Finite allowlist (empty Set = unsatisfiable). Mutually exclusive with `excluded`. */
  allowed?: Set<string>;
  /** Non-empty denylist (all other named hostnames allowed). Mutually exclusive with `allowed`. */
  excluded?: Set<string>;
}

/** True when a hostname satisfies a pod's optional allowlist or denylist. */
export function matchesHostnameConstraint(
  hostname: string | undefined,
  constraint: { allowedHostnames?: ReadonlySet<string>; excludedHostnames?: ReadonlySet<string> },
): boolean {
  if (constraint.allowedHostnames !== undefined) {
    return Boolean(hostname) && constraint.allowedHostnames.has(hostname!);
  }
  if (constraint.excludedHostnames !== undefined && constraint.excludedHostnames.size > 0) {
    return Boolean(hostname) && !constraint.excludedHostnames.has(hostname!);
  }
  return true;
}

type HostnameSet =
  | { kind: "allow"; values: Set<string> }
  | { kind: "deny"; values: Set<string> };

const unrestrictedHosts = (): HostnameSet => ({ kind: "deny", values: new Set() });
const emptyHosts = (): HostnameSet => ({ kind: "allow", values: new Set() });

function intersectHostnameSets(a: HostnameSet, b: HostnameSet): HostnameSet {
  if (a.kind === "allow" && b.kind === "allow") {
    return { kind: "allow", values: new Set([...a.values].filter((h) => b.values.has(h))) };
  }
  if (a.kind === "allow" && b.kind === "deny") {
    return { kind: "allow", values: new Set([...a.values].filter((h) => !b.values.has(h))) };
  }
  if (a.kind === "deny" && b.kind === "allow") {
    return { kind: "allow", values: new Set([...b.values].filter((h) => !a.values.has(h))) };
  }
  return { kind: "deny", values: new Set([...a.values, ...b.values]) };
}

function unionHostnameSets(a: HostnameSet, b: HostnameSet): HostnameSet {
  if (a.kind === "allow" && b.kind === "allow") {
    return { kind: "allow", values: new Set([...a.values, ...b.values]) };
  }
  if (a.kind === "allow" && b.kind === "deny") {
    return { kind: "deny", values: new Set([...b.values].filter((h) => !a.values.has(h))) };
  }
  if (a.kind === "deny" && b.kind === "allow") {
    return { kind: "deny", values: new Set([...a.values].filter((h) => !b.values.has(h))) };
  }
  return { kind: "deny", values: new Set([...a.values].filter((h) => b.values.has(h))) };
}

function trimmedStringSet(raw: unknown[]): Set<string> {
  return new Set(
    raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim()),
  );
}

function hostnameSetFromSelectorExprs(raw: unknown, key: string): HostnameSet {
  if (!Array.isArray(raw)) return unrestrictedHosts();
  // Multiple expressions within one nodeSelectorTerm are ANDed.
  let result = unrestrictedHosts();
  for (const expr of raw) {
    if (!isPlainRecord(expr) || expr.key !== key) continue;
    if (expr.operator === "In" && Array.isArray(expr.values)) {
      result = intersectHostnameSets(result, { kind: "allow", values: trimmedStringSet(expr.values) });
    } else if (expr.operator === "NotIn" && Array.isArray(expr.values)) {
      result = intersectHostnameSets(result, { kind: "deny", values: trimmedStringSet(expr.values) });
    } else if (expr.operator === "DoesNotExist" && key === "kubernetes.io/hostname") {
      result = intersectHostnameSets(result, emptyHosts());
    }
  }
  return result;
}

function hostnameSetFromAffinity(rawAffinity: unknown): HostnameSet {
  if (!isPlainRecord(rawAffinity) || !isPlainRecord(rawAffinity.nodeAffinity)) return unrestrictedHosts();
  const req = rawAffinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution;
  if (!isPlainRecord(req) || !Array.isArray(req.nodeSelectorTerms) || req.nodeSelectorTerms.length === 0) {
    return unrestrictedHosts();
  }
  // Multiple nodeSelectorTerms are ORed; an empty term matches no node in Kubernetes.
  let union = emptyHosts();
  for (const term of req.nodeSelectorTerms) {
    if (!isPlainRecord(term)) return unrestrictedHosts();
    const hasExprs = Array.isArray(term.matchExpressions) && term.matchExpressions.length > 0;
    const hasFields = Array.isArray(term.matchFields) && term.matchFields.length > 0;
    if (!hasExprs && !hasFields) continue;
    const termSet = intersectHostnameSets(
      hostnameSetFromSelectorExprs(term.matchExpressions, "kubernetes.io/hostname"),
      hostnameSetFromSelectorExprs(term.matchFields, "metadata.name"),
    );
    union = unionHostnameSets(union, termSet);
    if (union.kind === "deny" && union.values.size === 0) return union;
  }
  return union;
}

/**
 * Extracts effective hostname constraints (`kubernetes.io/hostname` and `metadata.name`
 * `matchFields`) from rendered plan values (top-level `nodeSelector` and effective
 * required `nodeAffinity`, supporting `In`, `NotIn`, and `DoesNotExist` across ANDed
 * expressions and ORed terms). When a PD role is provided, a non-empty
 * `pd.<role>.affinityReplace` replaces the top-level `affinity` (matching the inference
 * charts' `_pod.tpl`), while `nodeSelector` remains shared.
 * Returns `undefined` when unrestricted, `{ allowed: Set() }` when contradictory, or a
 * non-empty `{ excluded }` denylist when only exclusions remain.
 */
export function hostnameConstraintFromPlanValues(
  values: Record<string, unknown> | undefined,
  role?: "prefill" | "decode",
): HostnameConstraint | undefined {
  if (!isPlainRecord(values)) return undefined;
  let result = unrestrictedHosts();

  if (isPlainRecord(values.nodeSelector)) {
    const pinned = values.nodeSelector["kubernetes.io/hostname"];
    if (typeof pinned === "string" && pinned.trim()) {
      result = intersectHostnameSets(result, { kind: "allow", values: new Set([pinned.trim()]) });
    }
  }

  let effectiveAffinity: unknown = values.affinity;
  if (role && isPlainRecord(values.pd)) {
    const roleCfg = values.pd[role];
    if (isPlainRecord(roleCfg) && isPlainRecord(roleCfg.affinityReplace) && Object.keys(roleCfg.affinityReplace).length > 0) {
      effectiveAffinity = roleCfg.affinityReplace;
    }
  }

  result = intersectHostnameSets(result, hostnameSetFromAffinity(effectiveAffinity));
  if (result.kind === "allow") return { allowed: result.values };
  return result.values.size > 0 ? { excluded: result.values } : undefined;
}

/**
 * Extracts a finite `kubernetes.io/hostname` allowlist from rendered plan values,
 * returning `undefined` when no finite allowlist applies (including exclusion-only
 * constraints — use `hostnameConstraintFromPlanValues` when enforcing `NotIn`).
 */
export function allowedHostnamesFromPlanValues(
  values: Record<string, unknown> | undefined,
  role?: "prefill" | "decode",
): Set<string> | undefined {
  return hostnameConstraintFromPlanValues(values, role)?.allowed;
}

export function assessMemberWeightAvailability(input: {
  localPath: string;
  modelDirs: readonly string[];
  labelPrefix?: string;
  files: readonly DownloadedModelFile[];
  compatibleNodes: readonly WeightCandidateNode[];
  neededNodes?: number;
  minFreeGpusPerNode?: number;
  minTotalFreeGpus?: number;
  canSatisfyNodes?: (nodes: readonly WeightCandidateNode[]) => boolean;
}): MemberWeightAvailability | undefined {
  const derived = deriveModelLabelFromLocalPath(input.localPath, input.modelDirs, input.labelPrefix, { strictOrgName: true });
  if (!derived) return undefined;
  const normPath = normalizeModelPath(input.localPath);
  const byNode = new Map<string, DownloadedModelFile>();
  for (const file of input.files) {
    if (!file.node) continue;
    // Require an exact fullPath match: multiple configured modelDirs can share the
    // same relative path and derived label key, so a file under /disk0/... must not
    // satisfy a deployment mounting /disk1/....
    if (normalizeModelPath(file.fullPath) !== normPath) continue;
    const prev = byNode.get(file.node);
    // Prefer ready over downloading over incomplete/failed if duplicate records exist.
    if (!prev || (file.state === "ready" && prev.state !== "ready")) {
      byNode.set(file.node, file);
    }
  }

  const readyNodeObjs: WeightCandidateNode[] = [];
  const downloadingNodeObjs: WeightCandidateNode[] = [];
  const incompleteNodes: string[] = [];
  const missingNodeObjs: WeightCandidateNode[] = [];

  for (const node of input.compatibleNodes) {
    const rec = byNode.get(node.name);
    const state = (rec?.state ?? "").toLowerCase();
    if (rec && state === "ready" && rec.eligible !== false) {
      readyNodeObjs.push(node);
    } else if (rec && (state === "downloading" || state === "queued" || state === "verifying" || state === "pending")) {
      downloadingNodeObjs.push(node);
    } else {
      if (rec && (state === "incomplete" || state === "failed")) {
        incompleteNodes.push(node.name);
      }
      missingNodeObjs.push(node);
    }
  }

  const freeOf = (node: WeightCandidateNode) => node.freeGpus ?? node.gpus;
  missingNodeObjs.sort((a, b) => freeOf(b) - freeOf(a) || b.gpus - a.gpus || a.name.localeCompare(b.name));

  const readyNodes = readyNodeObjs.map((n) => n.name);
  const downloadingNodes = downloadingNodeObjs.map((n) => n.name);
  const missingNodes = missingNodeObjs.map((n) => n.name);
  const needed = Math.max(1, input.neededNodes ?? 1);
  const minPerNode = Math.max(1, input.minFreeGpusPerNode ?? 1);
  const minTotal = Math.max(needed * minPerNode, input.minTotalFreeGpus ?? needed);

  const satisfies =
    input.canSatisfyNodes ??
    ((subset: readonly WeightCandidateNode[]) => {
      const usable = subset.filter((n) => freeOf(n) >= minPerNode);
      const totalFree = usable.reduce((sum, n) => sum + freeOf(n), 0);
      return usable.length >= needed && totalFree >= minTotal;
    });

  let status: MemberWeightAvailability["status"];
  const recommendedDownloadNodes: string[] = [];

  if (satisfies(readyNodeObjs)) {
    status = "ready";
  } else if (satisfies([...readyNodeObjs, ...downloadingNodeObjs])) {
    status = "downloading";
  } else {
    status = readyNodeObjs.length > 0 || downloadingNodeObjs.length > 0 ? "insufficient" : "missing";
    const candidatePool = missingNodeObjs.filter((n) => freeOf(n) > 0);
    const fallbackPool = candidatePool.length > 0 ? candidatePool : missingNodeObjs;
    const accumulated: WeightCandidateNode[] = [...readyNodeObjs, ...downloadingNodeObjs];
    let satisfied = false;
    for (const candidate of fallbackPool) {
      accumulated.push(candidate);
      recommendedDownloadNodes.push(candidate.name);
      if (satisfies(accumulated)) {
        satisfied = true;
        break;
      }
    }
    // Prune redundant picks in reverse order (preserving highest-free-GPU nodes)
    // so an earlier unconstrained candidate is dropped once a pinned role's node
    // already satisfies the whole topology.
    if (satisfied && recommendedDownloadNodes.length > 1) {
      for (let i = recommendedDownloadNodes.length - 1; i >= 0; i--) {
        const candidateName = recommendedDownloadNodes[i];
        const without = accumulated.filter((n) => n.name !== candidateName);
        if (satisfies(without)) {
          recommendedDownloadNodes.splice(i, 1);
          const idx = accumulated.findIndex((n) => n.name === candidateName);
          if (idx >= 0) accumulated.splice(idx, 1);
        }
      }
    }
  }

  return {
    status,
    localPath: normPath,
    rootDir: derived.rootDir,
    relPath: derived.relPath,
    labelKey: derived.fullLabel,
    readyNodes,
    downloadingNodes,
    incompleteNodes,
    missingNodes,
    neededNodes: needed,
    recommendedDownloadNodes,
  };
}
