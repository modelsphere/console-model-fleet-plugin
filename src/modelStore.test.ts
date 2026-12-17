import { describe, expect, it } from "vitest";
import {
  allowedHostnamesFromPlanValues,
  assessMemberWeightAvailability,
  deriveModelLabelFromLocalPath,
  encodeModelLabelKey,
  groupDownloadedPaths,
  hostnameConstraintFromPlanValues,
  matchesHostnameConstraint,
  resolveModelWeightLabel,
  withModelLabelNodeAffinity,
  withoutModelLabelNodeAffinity,
} from "./modelStore";
import type { DownloadedModelFile } from "./api";
import { canPlacePlanWeightTopology, derivePlanWeightTopology } from "./memberConfig";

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

  it("keeps distinct model keys separate when different nodes share the same absolute local path", () => {
    const sharedPathFiles: DownloadedModelFile[] = [
      {
        key: "Model-A-11111111",
        name: "Org/Model-A",
        source: "Local",
        node: "node-a",
        state: "ready",
        eligible: true,
        labelPrefix: "model.modelsphere.dev",
        fullPath: "/weights/current",
        matchedRecipe: { catalog: "upstreamv2", model: "model-a" },
      },
      {
        key: "Model-B-22222222",
        name: "Org/Model-B",
        source: "Local",
        node: "node-b",
        state: "ready",
        eligible: true,
        labelPrefix: "model.modelsphere.dev",
        fullPath: "/weights/current",
        matchedRecipe: { catalog: "upstreamv2", model: "model-b" },
      },
    ];
    const modelB = {
      name: "model-b",
      label: "Model-B",
      catalog: "upstreamv2",
      source: { hf: "Org/Model-B" },
    };

    const grouped = groupDownloadedPaths(sharedPathFiles, modelB);
    expect(grouped).toHaveLength(2);
    expect(grouped[0]).toMatchObject({
      key: "Model-B-22222222",
      nodes: ["node-b"],
      eligibleNodes: ["node-b"],
      matchesModel: true,
    });
    expect(grouped[1]).toMatchObject({
      key: "Model-A-11111111",
      nodes: ["node-a"],
      eligibleNodes: ["node-a"],
      matchesModel: false,
    });

    expect(
      resolveModelWeightLabel(sharedPathFiles, modelB, {
        preferredNodes: new Set(["node-b"]),
      }),
    ).toEqual({
      modelKey: "Model-B-22222222",
      labelPrefix: "model.modelsphere.dev",
      fullPath: "/weights/current",
      nodes: ["node-b"],
    });

    expect(
      resolveModelWeightLabel(sharedPathFiles, modelB, {
        localPath: "/weights/current",
        preferredNodes: new Set(["node-b"]),
      }),
    ).toEqual({
      modelKey: "Model-B-22222222",
      labelPrefix: "model.modelsphere.dev",
      fullPath: "/weights/current",
      nodes: ["node-b"],
    });

    // If model B at the shared path is ineligible, never fall back to model A's eligible key at the same path.
    const ineligibleB = [sharedPathFiles[0], { ...sharedPathFiles[1], eligible: false }];
    expect(
      resolveModelWeightLabel(ineligibleB, modelB, {
        localPath: "/weights/current",
        preferredNodes: new Set(["node-b"]),
      }),
    ).toBeUndefined();

    // When neither entry matches the catalog model, preferredNodes can disambiguate; otherwise return undefined.
    const unrelatedModel = { name: "model-c", label: "Model-C", catalog: "upstreamv2", source: { hf: "Org/Model-C" } };
    expect(
      resolveModelWeightLabel(sharedPathFiles, unrelatedModel, {
        localPath: "/weights/current",
        preferredNodes: new Set(["node-b"]),
      }),
    ).toMatchObject({ modelKey: "Model-B-22222222", nodes: ["node-b"] });
    expect(
      resolveModelWeightLabel(sharedPathFiles, unrelatedModel, {
        localPath: "/weights/current",
      }),
    ).toBeUndefined();
  });

  it("injects model label into effective PD role affinityReplace while preserving GPU constraints", () => {
    const withPd = withModelLabelNodeAffinity(
      {
        pd: {
          prefill: {
            affinityReplace: {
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
          decode: {
            affinityReplace: {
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
        },
      },
      "model.modelsphere.dev/Qwen-Qwen3-8B-a82fd547",
      "ready",
    );

    const readRoleExprs = (target: Record<string, unknown>, role: "prefill" | "decode") =>
      (
        (target.pd as Record<string, { affinityReplace?: { nodeAffinity?: { requiredDuringSchedulingIgnoredDuringExecution?: { nodeSelectorTerms?: { matchExpressions?: unknown[] }[] } } } }>)[role]
          .affinityReplace?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms?.[0]?.matchExpressions
      );

    expect(readRoleExprs(withPd, "prefill")).toEqual([
      { key: "nvidia.com/gpu.product", operator: "In", values: ["NVIDIA-H800"] },
      { key: "model.modelsphere.dev/Qwen-Qwen3-8B-a82fd547", operator: "In", values: ["ready"] },
    ]);
    expect(readRoleExprs(withPd, "decode")).toEqual([
      { key: "nvidia.com/gpu.product", operator: "In", values: ["NVIDIA-H800"] },
      { key: "model.modelsphere.dev/Qwen-Qwen3-8B-a82fd547", operator: "In", values: ["ready"] },
    ]);

    // Also propagates to PD affinityReplace defined only in baseValues (e.g. catalog defaults in previewMember).
    const fromBase = withModelLabelNodeAffinity(
      {},
      "model.modelsphere.dev/Qwen-Qwen3-8B-a82fd547",
      "ready",
      {
        baseValues: {
          pd: {
            prefill: {
              affinityReplace: {
                nodeAffinity: {
                  requiredDuringSchedulingIgnoredDuringExecution: {
                    nodeSelectorTerms: [
                      { matchExpressions: [{ key: "nvidia.com/gpu.product", operator: "In", values: ["NVIDIA-H100"] }] },
                    ],
                  },
                },
              },
            },
          },
        },
      },
    );
    expect(readRoleExprs(fromBase, "prefill")).toEqual([
      { key: "nvidia.com/gpu.product", operator: "In", values: ["NVIDIA-H100"] },
      { key: "model.modelsphere.dev/Qwen-Qwen3-8B-a82fd547", operator: "In", values: ["ready"] },
    ]);
  });

  it("removes only the tracked automatic model label while preserving unrelated user and GPU affinity", () => {
    const initial = {
      affinity: {
        podAntiAffinity: { preferredDuringSchedulingIgnoredDuringExecution: [{ weight: 10 }] },
        nodeAffinity: {
          requiredDuringSchedulingIgnoredDuringExecution: {
            nodeSelectorTerms: [
              {
                matchExpressions: [
                  { key: "topology.kubernetes.io/zone", operator: "In", values: ["az-1"] },
                  { key: "nvidia.com/gpu.product", operator: "In", values: ["NVIDIA-H800"] },
                  { key: "model.modelsphere.dev/Qwen-Qwen3-8B-a82fd547", operator: "In", values: ["ready"] },
                ],
              },
            ],
          },
        },
      },
      pd: {
        prefill: {
          affinityReplace: {
            nodeAffinity: {
              requiredDuringSchedulingIgnoredDuringExecution: {
                nodeSelectorTerms: [
                  {
                    matchExpressions: [
                      { key: "nvidia.com/gpu.product", operator: "In", values: ["NVIDIA-H800"] },
                      { key: "model.modelsphere.dev/Qwen-Qwen3-8B-a82fd547", operator: "In", values: ["ready"] },
                    ],
                  },
                ],
              },
            },
          },
        },
      },
    };

    const cleaned = withoutModelLabelNodeAffinity(
      initial,
      "model.modelsphere.dev/Qwen-Qwen3-8B-a82fd547",
      "ready",
    );
    expect(
      (cleaned.affinity as { podAntiAffinity?: unknown }).podAntiAffinity,
    ).toEqual({ preferredDuringSchedulingIgnoredDuringExecution: [{ weight: 10 }] });
    expect(
      (cleaned.affinity as { nodeAffinity: { requiredDuringSchedulingIgnoredDuringExecution: { nodeSelectorTerms: { matchExpressions: unknown[] }[] } } })
        .nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions,
    ).toEqual([
      { key: "topology.kubernetes.io/zone", operator: "In", values: ["az-1"] },
      { key: "nvidia.com/gpu.product", operator: "In", values: ["NVIDIA-H800"] },
    ]);
    expect(
      (cleaned.pd as { prefill: { affinityReplace: { nodeAffinity: { requiredDuringSchedulingIgnoredDuringExecution: { nodeSelectorTerms: { matchExpressions: unknown[] }[] } } } } })
        .prefill.affinityReplace.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions,
    ).toEqual([
      { key: "nvidia.com/gpu.product", operator: "In", values: ["NVIDIA-H800"] },
    ]);

    // When the removed expression was the sole term, clean up empty affinity objects completely.
    const onlyAuto = withModelLabelNodeAffinity({}, "model.modelsphere.dev/Qwen-Qwen3-8B-a82fd547", "ready");
    expect(
      withoutModelLabelNodeAffinity(onlyAuto, "model.modelsphere.dev/Qwen-Qwen3-8B-a82fd547", "ready"),
    ).toEqual({});
  });

  it("rejects contradictory matchedRecipe and bare basename-only matches when auto-resolving weights", () => {
    const contradictoryAndBasename: DownloadedModelFile[] = [
      {
        key: "QuantizedOrg-Qwen3-8B-deadbeef",
        name: "QuantizedOrg/Qwen3-8B",
        source: "Local",
        node: "h800-36",
        state: "ready",
        eligible: true,
        labelPrefix: "model.modelsphere.dev",
        fullPath: "/weights/QuantizedOrg/Qwen3-8B",
        matchedRecipe: { catalog: "quantized", model: "qwen3-8b-quantized" },
      },
      {
        key: "OtherOrg-Qwen3-8B-cafebabe",
        name: "OtherOrg/Qwen3-8B",
        source: "Local",
        node: "h800-36",
        state: "ready",
        eligible: true,
        labelPrefix: "model.modelsphere.dev",
        fullPath: "/weights/OtherOrg/Qwen3-8B",
      },
    ];
    expect(
      resolveModelWeightLabel(contradictoryAndBasename, model, {
        preferredNodes: new Set(["h800-36"]),
      }),
    ).toBeUndefined();

    // Full org/name match without matchedRecipe still resolves cleanly when unambiguous.
    const exactOrgMatch: DownloadedModelFile[] = [
      ...contradictoryAndBasename,
      {
        key: "Qwen-Qwen3-8B-a82fd547",
        name: "Qwen/Qwen3-8B",
        source: "Local",
        node: "h800-36",
        state: "ready",
        eligible: true,
        labelPrefix: "model.modelsphere.dev",
        fullPath: "/weights/Qwen/Qwen3-8B",
      },
    ];
    expect(
      resolveModelWeightLabel(exactOrgMatch, model, {
        preferredNodes: new Set(["h800-36"]),
      }),
    ).toMatchObject({
      modelKey: "Qwen-Qwen3-8B-a82fd547",
      fullPath: "/weights/Qwen/Qwen3-8B",
    });
  });

  it("existingOnly mode updates top-level required nodeAffinity YAML edits without creating affinity where absent", () => {
    const withoutAffinity = withModelLabelNodeAffinity(
      { env: [{ name: "FOO", value: "bar" }] },
      "model.modelsphere.dev/Qwen-Qwen3-8B-a82fd547",
      "ready",
      { existingOnly: true },
    );
    expect(withoutAffinity).toEqual({ env: [{ name: "FOO", value: "bar" }] });

    const withZoneAffinity = withModelLabelNodeAffinity(
      {
        affinity: {
          nodeAffinity: {
            requiredDuringSchedulingIgnoredDuringExecution: {
              nodeSelectorTerms: [
                {
                  matchExpressions: [
                    { key: "topology.kubernetes.io/zone", operator: "In", values: ["az-1"] },
                  ],
                },
              ],
            },
          },
        },
      },
      "model.modelsphere.dev/Qwen-Qwen3-8B-a82fd547",
      "ready",
      { existingOnly: true },
    );
    expect(
      (withZoneAffinity.affinity as { nodeAffinity: { requiredDuringSchedulingIgnoredDuringExecution: { nodeSelectorTerms: { matchExpressions: unknown[] }[] } } })
        .nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions,
    ).toEqual([
      { key: "topology.kubernetes.io/zone", operator: "In", values: ["az-1"] },
      { key: "model.modelsphere.dev/Qwen-Qwen3-8B-a82fd547", operator: "In", values: ["ready"] },
    ]);
  });

  it("matches model-store pkg/labelkey encoding byte-for-byte and enforces strict org/name under modelDirs", () => {
    expect(encodeModelLabelKey("Qwen/Qwen3.6-35B-A3B")).toBe("Qwen-Qwen3.6-35B-A3B-1bd979b4");
    expect(encodeModelLabelKey("MiniMaxAI/MiniMax-H3")).toBe("MiniMaxAI-MiniMax-H3-cd6293c0");
    expect(encodeModelLabelKey("qwen32")).toBe("qwen32");
    expect(encodeModelLabelKey("a/".repeat(40) + "model").length).toBeLessThanOrEqual(63);

    // Strict <org>/<name> mode accepts depth >= 2 under configured modelDirs and rejects flat depth-1 or outside paths.
    expect(
      deriveModelLabelFromLocalPath("/mnt/disk0/models/Qwen/Qwen3.6-35B-A3B", ["/mnt/disk0/models"], "model.modelsphere.dev", {
        strictOrgName: true,
      }),
    ).toEqual({
      key: "Qwen-Qwen3.6-35B-A3B-1bd979b4",
      labelPrefix: "model.modelsphere.dev",
      fullLabel: "model.modelsphere.dev/Qwen-Qwen3.6-35B-A3B-1bd979b4",
      relPath: "Qwen/Qwen3.6-35B-A3B",
      rootDir: "/mnt/disk0/models",
    });
    expect(
      deriveModelLabelFromLocalPath("/mnt/disk0/models/Qwen3.6-35B-A3B", ["/mnt/disk0/models"], "model.modelsphere.dev", {
        strictOrgName: true,
      }),
    ).toBeUndefined();
    expect(
      deriveModelLabelFromLocalPath("/nfs/external/Qwen/Qwen3.6-35B-A3B", ["/mnt/disk0/models"], "model.modelsphere.dev", {
        strictOrgName: true,
      }),
    ).toBeUndefined();
  });

  it("assesses member weight availability across ready, downloading, insufficient, and missing states", () => {
    const baseInput = {
      localPath: "/mnt/disk0/models/Qwen/Qwen3.6-35B-A3B",
      modelDirs: ["/mnt/disk0/models"],
      labelPrefix: "model.modelsphere.dev",
      compatibleNodes: [
        { name: "h100-1", gpus: 8, freeGpus: 4 },
        { name: "h100-2", gpus: 8, freeGpus: 8 },
      ],
    };

    // Missing -> recommends the GPU node with most free GPUs first (h100-2).
    const missing = assessMemberWeightAvailability({ ...baseInput, files: [], neededNodes: 1 });
    expect(missing).toMatchObject({
      status: "missing",
      labelKey: "model.modelsphere.dev/Qwen-Qwen3.6-35B-A3B-1bd979b4",
      rootDir: "/mnt/disk0/models",
      relPath: "Qwen/Qwen3.6-35B-A3B",
      recommendedDownloadNodes: ["h100-2"],
    });

    // Downloading -> non-blocking downloading state, no extra downloads needed.
    const downloading = assessMemberWeightAvailability({
      ...baseInput,
      files: [
        {
          key: "Qwen-Qwen3.6-35B-A3B-1bd979b4",
          name: "Qwen/Qwen3.6-35B-A3B",
          source: "modelscope",
          node: "h100-1",
          state: "downloading",
          fullPath: "/mnt/disk0/models/Qwen/Qwen3.6-35B-A3B",
        },
      ],
      neededNodes: 1,
    });
    expect(downloading).toMatchObject({
      status: "downloading",
      downloadingNodes: ["h100-1"],
      recommendedDownloadNodes: [],
    });

    // Insufficient for 2-node recipe when only 1 node is ready -> recommends downloading to the remaining node.
    const insufficient = assessMemberWeightAvailability({
      ...baseInput,
      files: [
        {
          key: "Qwen-Qwen3.6-35B-A3B-1bd979b4",
          name: "Qwen/Qwen3.6-35B-A3B",
          source: "Local",
          node: "h100-1",
          state: "ready",
          eligible: true,
          fullPath: "/mnt/disk0/models/Qwen/Qwen3.6-35B-A3B",
        },
      ],
      neededNodes: 2,
    });
    expect(insufficient).toMatchObject({
      status: "insufficient",
      readyNodes: ["h100-1"],
      recommendedDownloadNodes: ["h100-2"],
    });

    // Fully occupied ready node (0 free GPUs) + empty node without weights -> must NOT report ready; recommends empty node.
    const occupiedReady = assessMemberWeightAvailability({
      localPath: "/mnt/disk0/models/Qwen/Qwen3.6-35B-A3B",
      modelDirs: ["/mnt/disk0/models"],
      labelPrefix: "model.modelsphere.dev",
      compatibleNodes: [
        { name: "h100-occupied", gpus: 8, freeGpus: 0 },
        { name: "h100-empty", gpus: 8, freeGpus: 8 },
      ],
      files: [
        {
          key: "Qwen-Qwen3.6-35B-A3B-1bd979b4",
          name: "Qwen/Qwen3.6-35B-A3B",
          source: "Local",
          node: "h100-occupied",
          state: "ready",
          eligible: true,
          fullPath: "/mnt/disk0/models/Qwen/Qwen3.6-35B-A3B",
        },
      ],
      neededNodes: 1,
      minFreeGpusPerNode: 8,
      minTotalFreeGpus: 8,
    });
    expect(occupiedReady).toMatchObject({
      status: "insufficient",
      readyNodes: ["h100-occupied"],
      recommendedDownloadNodes: ["h100-empty"],
    });
  });

  it("extracts pinned hostnames from plan nodeSelector and required nodeAffinity", () => {
    expect(allowedHostnamesFromPlanValues({})).toBeUndefined();
    expect([
      ...(allowedHostnamesFromPlanValues({
        nodeSelector: { "kubernetes.io/hostname": "gpu-h800-0" },
      }) ?? []),
    ]).toEqual(["gpu-h800-0"]);
    expect([
      ...(allowedHostnamesFromPlanValues({
        affinity: {
          nodeAffinity: {
            requiredDuringSchedulingIgnoredDuringExecution: {
              nodeSelectorTerms: [
                {
                  matchExpressions: [
                    { key: "kubernetes.io/hostname", operator: "In", values: ["gpu-h800-0", "gpu-h800-1"] },
                  ],
                },
              ],
            },
          },
        },
      }) ?? []),
    ]).toEqual(["gpu-h800-0", "gpu-h800-1"]);
  });

  it("requires matching fullPath across multiple modelDirs even when derived label keys match", () => {
    const assessment = assessMemberWeightAvailability({
      localPath: "/disk1/models/Qwen/Qwen3-8B",
      modelDirs: ["/disk0/models", "/disk1/models"],
      labelPrefix: "model.modelsphere.dev",
      compatibleNodes: [{ name: "h100-1", gpus: 8, freeGpus: 8 }],
      files: [
        {
          key: "Qwen-Qwen3-8B-a82fd547",
          name: "Qwen/Qwen3-8B",
          source: "Local",
          node: "h100-1",
          state: "ready",
          eligible: true,
          fullPath: "/disk0/models/Qwen/Qwen3-8B",
        },
      ],
      neededNodes: 1,
    });
    expect(assessment).toMatchObject({
      status: "missing",
      rootDir: "/disk1/models",
      relPath: "Qwen/Qwen3-8B",
      readyNodes: [],
      recommendedDownloadNodes: ["h100-1"],
    });
  });

  it("derives weight capacity from final plan topology overrides (e.g. LWS 2-node override on single-node recipe)", () => {
    const topology = derivePlanWeightTopology(
      {
        model: { gpus: 2 },
        lws: { enabled: true, size: 2, replicas: 1 },
      },
      { gpusPerNode: 2, nodes: 1 },
    );
    expect(topology).toMatchObject({
      minReplicas: 1,
      minCards: 4,
      minNodes: 2,
      minCardsPerNode: 2,
    });

    const nodes = [
      { name: "h100-1", gpus: 8, freeGpus: 8 },
      { name: "h100-2", gpus: 8, freeGpus: 8 },
    ];
    // One 8-GPU node cannot satisfy a 2-node LWS topology.
    expect(canPlacePlanWeightTopology(topology, [nodes[0]])).toBe(false);
    expect(canPlacePlanWeightTopology(topology, nodes)).toBe(true);

    const assessment = assessMemberWeightAvailability({
      localPath: "/mnt/disk0/models/Qwen/Qwen3-8B",
      modelDirs: ["/mnt/disk0/models"],
      labelPrefix: "model.modelsphere.dev",
      compatibleNodes: nodes,
      files: [
        {
          key: "Qwen-Qwen3-8B-a82fd547",
          name: "Qwen/Qwen3-8B",
          source: "Local",
          node: "h100-1",
          state: "ready",
          eligible: true,
          fullPath: "/mnt/disk0/models/Qwen/Qwen3-8B",
        },
      ],
      neededNodes: topology.minNodes,
      minFreeGpusPerNode: topology.minCardsPerNode,
      minTotalFreeGpus: topology.minCards,
      canSatisfyNodes: (subset) => canPlacePlanWeightTopology(topology, subset),
    });
    expect(assessment).toMatchObject({
      status: "insufficient",
      readyNodes: ["h100-1"],
      recommendedDownloadNodes: ["h100-2"],
    });
  });

  it("preserves per-role PD hostname constraints when assessing capacity and selecting download nodes", () => {
    const pinHost = (host: string | string[]) => ({
      nodeAffinity: {
        requiredDuringSchedulingIgnoredDuringExecution: {
          nodeSelectorTerms: [
            {
              matchExpressions: [
                { key: "kubernetes.io/hostname", operator: "In", values: Array.isArray(host) ? host : [host] },
              ],
            },
          ],
        },
      },
    });

    // Disjoint non-colocated PD roles: prefill on host-a, decode on host-b (2 GPUs each, 8 free per node).
    const disjointPlan = {
      model: { gpus: 2 },
      pd: {
        enabled: true,
        colocate: false,
        prefill: { gpus: 2, size: 1, replicas: 1, affinityReplace: pinHost("host-a") },
        decode: { gpus: 2, size: 1, replicas: 1, affinityReplace: pinHost("host-b") },
      },
    };
    const disjointTopology = derivePlanWeightTopology(disjointPlan, { gpusPerNode: 2, nodes: 1 });
    expect(disjointTopology.minNodes).toBe(2);
    expect([...(disjointTopology.pods[0].allowedHostnames ?? [])]).toEqual(["host-a"]);
    expect([...(disjointTopology.pods[1].allowedHostnames ?? [])]).toEqual(["host-b"]);

    const allNodes = [
      { name: "host-a", gpus: 8, freeGpus: 8 },
      { name: "host-b", gpus: 8, freeGpus: 8 },
      { name: "host-c", gpus: 8, freeGpus: 8 },
    ];
    expect(canPlacePlanWeightTopology(disjointTopology, [allNodes[0]])).toBe(false);
    expect(canPlacePlanWeightTopology(disjointTopology, [allNodes[0], allNodes[1]])).toBe(true);

    const eligibleNodes = allNodes.filter((node) =>
      disjointTopology.pods.some((pod) => pod.allowedHostnames === undefined || pod.allowedHostnames.has(node.name)),
    );
    const missingBoth = assessMemberWeightAvailability({
      localPath: "/mnt/disk0/models/Qwen/Qwen3-8B",
      modelDirs: ["/mnt/disk0/models"],
      files: [],
      compatibleNodes: eligibleNodes,
      neededNodes: disjointTopology.minNodes,
      canSatisfyNodes: (subset) => canPlacePlanWeightTopology(disjointTopology, subset),
    });
    expect(missingBoth).toMatchObject({
      status: "missing",
      recommendedDownloadNodes: ["host-a", "host-b"],
    });

    const hostAReady = assessMemberWeightAvailability({
      localPath: "/mnt/disk0/models/Qwen/Qwen3-8B",
      modelDirs: ["/mnt/disk0/models"],
      files: [
        {
          key: "Qwen-Qwen3-8B-a82fd547",
          name: "Qwen/Qwen3-8B",
          source: "Local",
          node: "host-a",
          state: "ready",
          eligible: true,
          fullPath: "/mnt/disk0/models/Qwen/Qwen3-8B",
        },
      ],
      compatibleNodes: eligibleNodes,
      neededNodes: disjointTopology.minNodes,
      canSatisfyNodes: (subset) => canPlacePlanWeightTopology(disjointTopology, subset),
    });
    expect(hostAReady).toMatchObject({
      status: "insufficient",
      readyNodes: ["host-a"],
      recommendedDownloadNodes: ["host-b"],
    });

    // Non-empty affinityReplace replaces top-level affinity (does not intersect); null/empty inherits top-level.
    const replaced = {
      affinity: pinHost("host-a"),
      pd: {
        enabled: true,
        colocate: false,
        prefill: { gpus: 2, affinityReplace: null },
        decode: { gpus: 2, affinityReplace: pinHost("host-b") },
      },
    };
    expect([...(allowedHostnamesFromPlanValues(replaced, "prefill") ?? [])]).toEqual(["host-a"]);
    expect([...(allowedHostnamesFromPlanValues(replaced, "decode") ?? [])]).toEqual(["host-b"]);

    // Top-level nodeSelector remains shared with affinityReplace, so a mismatch yields an empty allowlist.
    const contradictory = {
      nodeSelector: { "kubernetes.io/hostname": "host-a" },
      pd: {
        enabled: true,
        colocate: false,
        prefill: { gpus: 2 },
        decode: { gpus: 2, affinityReplace: pinHost("host-b") },
      },
    };
    expect(allowedHostnamesFromPlanValues(contradictory, "decode")?.size).toBe(0);
    expect(canPlacePlanWeightTopology(derivePlanWeightTopology(contradictory, { gpusPerNode: 2, nodes: 1 }), allNodes)).toBe(false);

    // Reverse pruning drops earlier unconstrained nodes when the pinned role's node already satisfies both roles.
    const mixedTopology = derivePlanWeightTopology(
      {
        model: { gpus: 2 },
        pd: {
          enabled: true,
          colocate: false,
          prefill: { gpus: 4 },
          decode: { gpus: 2, affinityReplace: pinHost("host-c") },
        },
      },
      { gpusPerNode: 2, nodes: 1 },
    );
    const mixedNodes = [
      { name: "host-a", gpus: 8, freeGpus: 8 },
      { name: "host-b", gpus: 8, freeGpus: 4 },
      { name: "host-c", gpus: 8, freeGpus: 6 },
    ];
    const mixedAssessment = assessMemberWeightAvailability({
      localPath: "/mnt/disk0/models/Qwen/Qwen3-8B",
      modelDirs: ["/mnt/disk0/models"],
      files: [],
      compatibleNodes: mixedNodes,
      canSatisfyNodes: (subset) => canPlacePlanWeightTopology(mixedTopology, subset),
    });
    expect(mixedAssessment?.recommendedDownloadNodes).toEqual(["host-c"]);

    // Overlapping constrained roles require MRV placement ordering (decode on host-b, prefill on host-a).
    const overlapTopology = derivePlanWeightTopology(
      {
        model: { gpus: 4 },
        pd: {
          enabled: true,
          colocate: false,
          prefill: { gpus: 4, affinityReplace: pinHost(["host-a", "host-b"]) },
          decode: { gpus: 4, affinityReplace: pinHost(["host-b", "host-c"]) },
        },
      },
      { gpusPerNode: 4, nodes: 1 },
    );
    expect(
      canPlacePlanWeightTopology(overlapTopology, [
        { name: "host-a", gpus: 4, freeGpus: 4 },
        { name: "host-b", gpus: 4, freeGpus: 4 },
      ]),
    ).toBe(true);
    // Unnamed node cannot satisfy a hostname-constrained pod.
    expect(canPlacePlanWeightTopology(overlapTopology, [{ gpus: 8, freeGpus: 8 }])).toBe(false);
  });

  it("honors hostname exclusions (NotIn, DoesNotExist, matchFields) across terms and PD roles", () => {
    const affinityOf = (nodeSelectorTerms: unknown[]) => ({
      nodeAffinity: {
        requiredDuringSchedulingIgnoredDuringExecution: { nodeSelectorTerms },
      },
    });
    const notInHost = (hosts: string[]) =>
      affinityOf([{ matchExpressions: [{ key: "kubernetes.io/hostname", operator: "NotIn", values: hosts }] }]);
    const inHost = (hosts: string[]) =>
      affinityOf([{ matchExpressions: [{ key: "kubernetes.io/hostname", operator: "In", values: hosts }] }]);

    // Single NotIn exclusion: host-a has 8 free GPUs, host-b has 4, 2-GPU deploy must download only to host-b.
    const excludedPlan = { model: { gpus: 2 }, affinity: notInHost(["host-a"]) };
    const excludedConstraint = hostnameConstraintFromPlanValues(excludedPlan);
    expect(excludedConstraint?.allowed).toBeUndefined();
    expect([...(excludedConstraint?.excluded ?? [])]).toEqual(["host-a"]);
    expect(allowedHostnamesFromPlanValues(excludedPlan)).toBeUndefined();

    const excludedTopology = derivePlanWeightTopology(excludedPlan, { gpusPerNode: 2, nodes: 1 });
    expect([...(excludedTopology.pods[0].excludedHostnames ?? [])]).toEqual(["host-a"]);
    const nodes = [
      { name: "host-a", gpus: 8, freeGpus: 8 },
      { name: "host-b", gpus: 8, freeGpus: 4 },
    ];
    expect(canPlacePlanWeightTopology(excludedTopology, [nodes[0]])).toBe(false);
    expect(canPlacePlanWeightTopology(excludedTopology, [nodes[1]])).toBe(true);
    expect(canPlacePlanWeightTopology(excludedTopology, [{ gpus: 8, freeGpus: 8 }])).toBe(false);

    const eligible = nodes.filter((node) =>
      excludedTopology.pods.some((pod) => matchesHostnameConstraint(node.name, pod)),
    );
    expect(eligible.map((n) => n.name)).toEqual(["host-b"]);
    const assessment = assessMemberWeightAvailability({
      localPath: "/mnt/disk0/models/Qwen/Qwen3-8B",
      modelDirs: ["/mnt/disk0/models"],
      files: [],
      compatibleNodes: eligible,
      neededNodes: excludedTopology.minNodes,
      canSatisfyNodes: (subset) => canPlacePlanWeightTopology(excludedTopology, subset),
    });
    expect(assessment).toMatchObject({
      status: "missing",
      recommendedDownloadNodes: ["host-b"],
    });
    // Even if all nodes are passed directly, canPlacePlanWeightTopology + reverse pruning avoids host-a.
    const directAssessment = assessMemberWeightAvailability({
      localPath: "/mnt/disk0/models/Qwen/Qwen3-8B",
      modelDirs: ["/mnt/disk0/models"],
      files: [],
      compatibleNodes: nodes,
      neededNodes: excludedTopology.minNodes,
      canSatisfyNodes: (subset) => canPlacePlanWeightTopology(excludedTopology, subset),
    });
    expect(directAssessment?.recommendedDownloadNodes).toEqual(["host-b"]);

    // Ready weights only on excluded host-a must not satisfy placement when host-b is missing weights.
    const readyOnExcluded = assessMemberWeightAvailability({
      localPath: "/mnt/disk0/models/Qwen/Qwen3-8B",
      modelDirs: ["/mnt/disk0/models"],
      files: [
        {
          key: "Qwen-Qwen3-8B-a82fd547",
          name: "Qwen/Qwen3-8B",
          source: "Local",
          node: "host-a",
          state: "ready",
          eligible: true,
          fullPath: "/mnt/disk0/models/Qwen/Qwen3-8B",
        },
      ],
      compatibleNodes: nodes,
      neededNodes: excludedTopology.minNodes,
      canSatisfyNodes: (subset) => canPlacePlanWeightTopology(excludedTopology, subset),
    });
    expect(readyOnExcluded).toMatchObject({
      status: "insufficient",
      recommendedDownloadNodes: ["host-b"],
    });

    // AND within a term: In [a, b] + NotIn [a] => allow [b].
    expect([
      ...(allowedHostnamesFromPlanValues({
        affinity: affinityOf([
          {
            matchExpressions: [
              { key: "kubernetes.io/hostname", operator: "In", values: ["host-a", "host-b"] },
              { key: "kubernetes.io/hostname", operator: "NotIn", values: ["host-a"] },
            ],
          },
        ]),
      }) ?? []),
    ]).toEqual(["host-b"]);

    // nodeSelector contradicting NotIn yields an empty allowlist.
    expect(
      allowedHostnamesFromPlanValues({
        nodeSelector: { "kubernetes.io/hostname": "host-a" },
        affinity: notInHost(["host-a"]),
      })?.size,
    ).toBe(0);

    // OR across terms: NotIn [a, b] OR NotIn [b, c] => exclude only [b]; NotIn [a, b] OR In [a] => exclude [b].
    expect([
      ...(hostnameConstraintFromPlanValues({
        affinity: affinityOf([
          { matchExpressions: [{ key: "kubernetes.io/hostname", operator: "NotIn", values: ["host-a", "host-b"] }] },
          { matchExpressions: [{ key: "kubernetes.io/hostname", operator: "NotIn", values: ["host-b", "host-c"] }] },
        ]),
      })?.excluded ?? []),
    ]).toEqual(["host-b"]);
    expect([
      ...(hostnameConstraintFromPlanValues({
        affinity: affinityOf([
          { matchExpressions: [{ key: "kubernetes.io/hostname", operator: "NotIn", values: ["host-a", "host-b"] }] },
          { matchExpressions: [{ key: "kubernetes.io/hostname", operator: "In", values: ["host-a"] }] },
        ]),
      })?.excluded ?? []),
    ]).toEqual(["host-b"]);
    // NotIn OR unrestricted term => unrestricted.
    expect(
      hostnameConstraintFromPlanValues({
        affinity: affinityOf([
          { matchExpressions: [{ key: "kubernetes.io/hostname", operator: "NotIn", values: ["host-a"] }] },
          { matchExpressions: [{ key: "nvidia.com/gpu.product", operator: "In", values: ["H100"] }] },
        ]),
      }),
    ).toBeUndefined();

    // DoesNotExist and empty term match no nodes; metadata.name matchFields NotIn excludes the named host.
    expect(
      allowedHostnamesFromPlanValues({
        affinity: affinityOf([{ matchExpressions: [{ key: "kubernetes.io/hostname", operator: "DoesNotExist" }] }]),
      })?.size,
    ).toBe(0);
    expect(allowedHostnamesFromPlanValues({ affinity: affinityOf([{}]) })?.size).toBe(0);
    expect([
      ...(hostnameConstraintFromPlanValues({
        affinity: affinityOf([{ matchFields: [{ key: "metadata.name", operator: "NotIn", values: ["host-a"] }] }]),
      })?.excluded ?? []),
    ]).toEqual(["host-a"]);

    // PD roles: prefill pinned to host-a, decode excludes host-a => disjoint minNodes = 2.
    const pdDisjoint = derivePlanWeightTopology(
      {
        model: { gpus: 2 },
        pd: {
          enabled: true,
          colocate: false,
          prefill: { gpus: 2, affinityReplace: inHost(["host-a"]) },
          decode: { gpus: 2, affinityReplace: notInHost(["host-a"]) },
        },
      },
      { gpusPerNode: 2, nodes: 1 },
    );
    expect(pdDisjoint.minNodes).toBe(2);
    expect(canPlacePlanWeightTopology(pdDisjoint, [nodes[0]])).toBe(false);
    expect(canPlacePlanWeightTopology(pdDisjoint, nodes)).toBe(true);

    // PD roles: prefill allows [host-a, host-b], decode excludes [host-a] => can share host-b (minNodes = 1).
    const pdOverlap = derivePlanWeightTopology(
      {
        model: { gpus: 2 },
        pd: {
          enabled: true,
          colocate: false,
          prefill: { gpus: 2, affinityReplace: inHost(["host-a", "host-b"]) },
          decode: { gpus: 2, affinityReplace: notInHost(["host-a"]) },
        },
      },
      { gpusPerNode: 2, nodes: 1 },
    );
    expect(pdOverlap.minNodes).toBe(1);
    expect(canPlacePlanWeightTopology(pdOverlap, [nodes[1]])).toBe(true);
  });
});
