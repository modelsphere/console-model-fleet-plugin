import type { Deployment, ModelVariant, Variant } from "@swiss/lib/api";

interface Origin {
  variant: { id: string; version?: string };
  tool: "manual" | "baseline-hub";
}

export function recipeOrigin(metadata: unknown, v: ModelVariant) {
  const origins = (metadata as { origins?: Origin[] } | null)?.origins;
  if (!Array.isArray(origins)) return;
  return origins.find((item) => item?.variant?.id === v.id && item.variant.version === v.version &&
    ["manual", "baseline-hub"].includes(item.tool))?.tool;
}

function text(value: unknown) {
  return typeof value === "number" || typeof value === "string" ? String(value).trim() : "";
}

function positive(value: string) {
  return /^[1-9]\d*$/.test(value) ? value : "";
}

function fraction(value: string) {
  return Number(value) > 0 && Number(value) <= 1 ? `${+(Number(value) * 100).toFixed(2)}%` : "";
}

// Read explicit chart values and CLI options only. Engine defaults vary across releases.
export function recipeFacts(variant: Variant) {
  const values = variant.values ?? {};
  const model = values.model as Record<string, unknown> | undefined;
  const argv = Array.isArray(values.extraArgs) ? values.extraArgs.map(text) : [];
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const match = /^--?([\w-]+)(?:[=\s]+(.*))?$/.exec(argv[i]);
    if (!match) continue;
    const arg = match[2] ?? (argv[i + 1] && !argv[i + 1].startsWith("-") ? argv[++i] : "true");
    flags.set(match[1].replaceAll("_", "-"), arg);
  }
  const get = (...keys: string[]) => keys.map((k) => flags.get(k)).find((v) => v != null) ?? "";
  const sg = variant.engine === "sglang";
  const supported = sg || variant.engine === "vllm";
  const context = get("max-model-len", "context-length") || text(sg ? model?.contextLength : model?.maxLen ?? model?.contextLength);
  const parallel = [
    ["TP", get("tensor-parallel-size", "tp-size", "tp")],
    ["PP", get("pipeline-parallel-size", "pp-size", "pp")],
    ["DP", get("data-parallel-size", "dp-size", "dp")],
  ].filter(([, size]) => positive(size)).map(([kind, size]) => kind + size).join(" · ");
  const dtype = get("dtype").toLowerCase();
  const precision = new Map([["bfloat16", "BF16"], ["float16", "FP16"], ["half", "FP16"], ["float32", "FP32"]]);
  const speculative = get("speculative-config", "speculative-model", "speculative-algorithm");
  const options = [
    ["context", positive(context) && Number(context).toLocaleString("en-US") + " tokens"],
    ["parallel", parallel],
    ["precision", precision.get(dtype) ?? dtype],
    [sg ? "requests" : "sequences", positive(get(sg ? "max-running-requests" : "max-num-seqs"))],
    [sg ? "staticMemory" : "memory", fraction(get(sg ? "mem-fraction-static" : "gpu-memory-utilization"))],
    ["quant", get("quantization", "q")],
    ["kv", get("kv-cache-dtype")],
    ["batch", positive(get("max-num-batched-tokens"))],
    ["prefix", get("enable-prefix-caching") === "true" && !flags.has("no-enable-prefix-caching") ? "on" : ""],
    ["prefill", get("enable-chunked-prefill") === "true" && !flags.has("no-enable-chunked-prefill") ? "on" : ""],
    ["speculative", speculative && !/^(false|null|none|0)$/i.test(speculative) && !/[$`]/.test(speculative) ? "on" : ""],
  ];
  return supported ? options.filter(([, value]) => value && value !== "true" && !/[$`]/.test(value)) : [];
}

export function deploymentCount(rows: Deployment[], catalog: string, model: string, v: ModelVariant) {
  return rows.filter((d) => d.catalog === catalog && d.model === model && d.variant === v.id &&
    d.version === v.version && !d.external && !d.editedInPlace && d.phase !== "uninstalling").length;
}
