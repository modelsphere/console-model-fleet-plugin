import { describe, expect, it } from "vitest";
import type { Deployment, Variant } from "@swiss/lib/api";
import { deploymentCount, recipeFacts, recipeOrigin } from "./recipe-summary";

const variant: Variant = {
  id: "fast", version: "1.0.0", digest: "abc", engine: "vllm", servedName: "qwen",
  chart: { name: "vllm", version: ">=0.7.6" }, requires: { gpus: 1 },
};

describe("recipe facts", () => {
  it("uses explicit vLLM arguments, including split and joined forms", () => {
    expect(Object.fromEntries(recipeFacts({ ...variant, values: {
      model: { contextLength: "18432" },
      extraArgs: ["--tensor-parallel-size=1", "--max-num-seqs", 16, "--dtype bfloat16", "--gpu-memory-utilization=0.9",
        "--enable-prefix-caching", "--no-enable-prefix-caching", "--enable-chunked-prefill"],
    } }))).toEqual({ context: "18,432 tokens", parallel: "TP1", sequences: "16", precision: "BF16", memory: "90%", prefill: "on" });
  });
  it("keeps SGLang limits distinct from vLLM", () => {
    expect(Object.fromEntries(recipeFacts({ ...variant, engine: "sglang", values: {
      extraArgs: ["--tp-size=2", "--mem-fraction-static=0.85", "--max-running-requests=128", "--quantization=fp8"],
    } }))).toEqual({ parallel: "TP2", staticMemory: "85%", requests: "128", quant: "fp8" });
  });
  it("does not guess defaults or characteristics from names", () => {
    expect(recipeFacts({ ...variant, description: "fast model", values: { model: { contextLength: "" } } })).toEqual([]);
  });
  it("attributes a source only to the recorded version", () => {
    const metadata = { origins: [{ variant: { id: variant.id, version: variant.version }, tool: "manual" }] };
    expect(recipeOrigin(metadata, variant)).toBe("manual");
    expect(recipeOrigin(metadata, { ...variant, version: "2.0.0" })).toBeUndefined();
  });
  it("only counts known deployments of this version", () => {
    const row: Deployment = { catalog: "inner", model: "qwen", release: "a", namespace: "b", version: "1.0.0", variant: "fast" };
    expect(deploymentCount([row, { ...row, catalog: "other" }, { ...row, version: "1.1.0" },
      { ...row, editedInPlace: true }, { ...row, phase: "uninstalling" }], "inner", "qwen", variant)).toBe(1);
  });
});
