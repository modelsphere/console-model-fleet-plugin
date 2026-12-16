import { describe, expect, it } from "vitest";
import { groupDownloadedPaths, resolveModelWeightLabel, withModelLabelNodeAffinity } from "./modelStore";
import type { DownloadedModelFile } from "./api";

const model = {
  name: "qwen3-8b",
  label: "Qwen3-8B",
  catalog: "upstreamv2",
  source: { hf: "Qwen/Qwen3-8B" },
};

describe("resolveModelWeightLabel", () => {
  const files: DownloadedModelFile[] = [
    {
      key: "Qwen-Qwen3-8B-a82fd547",
      name: "Qwen/Qwen3-8B",
      source: "Local",
      node: "h800-36",
      state: "ready",
      eligible: true,
      labelPrefix: "model.modelsphere.dev",
      fullPath: "/mnt/disk0/models/Qwen/Qwen3-8B",
      matchedRecipe: { catalog: "upstreamv2", model: "qwen3-8b" },
    },
    {
      key: "Qwen-Qwen3-8B-unlabeled",
      name: "Qwen/Qwen3-8B",
      source: "Local",
      node: "h100-41",
      state: "ready",
      eligible: false,
      labelPrefix: "model.modelsphere.dev",
      fullPath: "/mnt/disk0/models/custom/Qwen3-8B",
      matchedRecipe: { catalog: "upstreamv2", model: "qwen3-8b" },
    },
  ];

  it("matches eligible downloaded model on preferred GPU nodes by default", () => {
    const resolved = resolveModelWeightLabel(files, model, {
      preferredNodes: new Set(["h800-36"]),
    });
    expect(resolved).toEqual({
      modelKey: "Qwen-Qwen3-8B-a82fd547",
      labelPrefix: "model.modelsphere.dev",
      fullPath: "/mnt/disk0/models/Qwen/Qwen3-8B",
      nodes: ["h800-36"],
    });
  });

  it("skips ineligible entries and does not attach label when preferred GPU nodes lack weights", () => {
    expect(
      resolveModelWeightLabel(files, model, {
        preferredNodes: new Set(["h100-41"]),
      }),
    ).toBeUndefined();
  });

  it("resolves exact localPath when user explicitly selects a downloaded path", () => {
    const resolved = resolveModelWeightLabel(files, model, {
      localPath: "/mnt/disk0/models/Qwen/Qwen3-8B/",
      preferredNodes: new Set(["h100-41"]),
    });
    expect(resolved?.modelKey).toBe("Qwen-Qwen3-8B-a82fd547");

    expect(
      resolveModelWeightLabel(files, model, {
        localPath: "/mnt/disk0/models/custom/Qwen3-8B",
      }),
    ).toBeUndefined();
  });

  it("preserves eligibleNodes and custom labelPrefix in groupDownloadedPaths", () => {
    const grouped = groupDownloadedPaths([
      {
        ...files[0],
        labelPrefix: "custom.example.dev",
      },
    ], model);
    expect(grouped).toHaveLength(1);
    expect(grouped[0]).toMatchObject({
      key: "Qwen-Qwen3-8B-a82fd547",
      labelPrefix: "custom.example.dev",
      eligible: true,
      eligibleNodes: ["h800-36"],
      matchesModel: true,
    });
  });

  it("injects and replaces model label expressions in required nodeAffinity without touching nodeSelector", () => {
    const first = withModelLabelNodeAffinity(
      {
        affinity: {
          nodeAffinity: {
            requiredDuringSchedulingIgnoredDuringExecution: {
              nodeSelectorTerms: [
                {
                  matchExpressions: [
                    { key: "nvidia.com/gpu.product", operator: "In", values: ["NVIDIA-H800"] },
                  ],
                },
              ],
            },
          },
        },
      },
      "model.modelsphere.dev/MiniMaxAI-MiniMax-H3-cd6293c0",
      "ready",
    );
    expect(first.nodeSelector).toBeUndefined();
    const firstTerms = (
      first.affinity as {
        nodeAffinity: {
          requiredDuringSchedulingIgnoredDuringExecution: {
            nodeSelectorTerms: { matchExpressions: { key: string; operator: string; values: string[] }[] }[];
          };
        };
      }
    ).nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms;
    expect(firstTerms[0].matchExpressions).toEqual([
      { key: "nvidia.com/gpu.product", operator: "In", values: ["NVIDIA-H800"] },
      { key: "model.modelsphere.dev/MiniMaxAI-MiniMax-H3-cd6293c0", operator: "In", values: ["ready"] },
    ]);

    // Switching to another model path replaces the old model.modelsphere.dev/* expression instead of ANDing both.
    const second = withModelLabelNodeAffinity(first, "model.modelsphere.dev/Qwen-Qwen3-8B-a82fd547", "ready");
    const secondTerms = (
      second.affinity as {
        nodeAffinity: {
          requiredDuringSchedulingIgnoredDuringExecution: {
            nodeSelectorTerms: { matchExpressions: { key: string; operator: string; values: string[] }[] }[];
          };
        };
      }
    ).nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms;
    expect(secondTerms[0].matchExpressions).toEqual([
      { key: "nvidia.com/gpu.product", operator: "In", values: ["NVIDIA-H800"] },
      { key: "model.modelsphere.dev/Qwen-Qwen3-8B-a82fd547", operator: "In", values: ["ready"] },
    ]);
  });
});
