import { describe, expect, it } from "vitest";
import type { GPUSpec, Plan, PlanRequest, Variant } from "@swiss/lib/api";
import {
  memberLockedRequest,
  validateMemberPlan,
  type MemberConfigBinding,
} from "./member-config";

const ascendSpecs: GPUSpec[] = [
  {
    vendor: "ascend",
    resource: "huawei.com/Ascend910",
    labelKey: "accelerator/huawei-ascend910",
    products: [{ product: "Ascend-910B4", values: ["Ascend910B4-1"] }],
  },
];

const ascendBinding: MemberConfigBinding = {
  release: "ascend-member",
  namespace: "models",
  serviceModelName: "qwen-ascend",
  gpuGroup: {
    id: "ascend-910b4",
    vendor: "ascend",
    product: "Ascend-910B4",
    resource: "huawei.com/Ascend910",
    cardsByNode: [8],
    freeCards: 8,
  },
};

function ascendFixture(variantValues: Record<string, unknown> = {}) {
  const variant: Variant = {
    id: "ascend-tp2",
    version: "1.0.0",
    digest: "sha256:ascend",
    engine: "vllm",
    chart: { name: "vllm", version: "0.9.0" },
    requires: { gpus: 2, vendor: "ascend" },
    servedName: "qwen",
    image: { repository: "registry.example/vllm-ascend", tag: "1" },
    values: {
      model: { gpus: 2 },
      replicaCount: 1,
      ...variantValues,
    },
  };
  const request: PlanRequest = {
    model: "Qwen3-8B",
    variant: variant.id,
    version: variant.version,
    release: ascendBinding.release,
    namespace: ascendBinding.namespace,
    serviceId: ascendBinding.release,
    gpuProducts: [ascendBinding.gpuGroup.product],
    gpuResource: "huawei.com/Ascend910",
    overrides: {},
    editsYAML: "",
  };
  const makePlan = (form: Record<string, unknown> = {}): Plan => ({
    apiVersion: "v1",
    hash: "ascend-plan",
    release: { name: ascendBinding.release, namespace: ascendBinding.namespace },
    source: { model: "Qwen3-8B", variant: variant.id, version: variant.version },
    chart: variant.chart,
    engine: "vllm",
    profile: "site",
    layers: {
      catalog: variant.values ?? {},
      form: {
        serviceId: ascendBinding.release,
        model: {
          name: ascendBinding.serviceModelName,
          gpus: 2,
          gpuResource: "huawei.com/Ascend910",
        },
        modelRoute: { enabled: true },
        pd: { enabled: false },
        lws: { enabled: false },
        ...form,
      },
    },
  });
  return { variant, request, makePlan };
}

describe("member GPU value validation", () => {
  it("allows Ascend910 tolerations in catalog values, overrides, and YAML edits", () => {
    const tolerations = [
      { key: "huawei.com/Ascend910", operator: "Exists", effect: "NoSchedule" },
      { key: "huawei.com/Ascend910", operator: "Exists" },
      { key: "huawei.com/Ascend910", operator: "Equal", value: "compute-only", effect: "NoSchedule" },
      { key: "huawei.com/Ascend910" },
      { key: "accelerator/huawei-ascend910", operator: "Exists", effect: "NoSchedule" },
    ];
    const { variant, request, makePlan } = ascendFixture({
      tolerations,
      resources: { limits: { "huawei.com/Ascend910": "2" } },
    });

    const locked = memberLockedRequest(
      {
        ...request,
        overrides: {
          tolerations: [tolerations[0]],
          pd: { prefill: { tolerations: [tolerations[2]] } },
        },
        editsYAML: [
          "tolerations:",
          "  - key: huawei.com/Ascend910",
          "    operator: Exists",
          "    effect: NoSchedule",
          "  - key: nvidia.com/gpu.product",
          "    operator: Equal",
          "    value: dedicated",
          "podAnnotations:",
          "  huawei.com/Ascend910: dedicated-pool",
        ].join("\n"),
      },
      ascendBinding,
      variant,
      ascendSpecs,
    );

    expect(locked.gpuProducts).toEqual(["Ascend-910B4"]);

    const plan = makePlan({
      tolerations,
      resources: { limits: { "huawei.com/Ascend910": "2" } },
      affinity: {
        nodeAffinity: {
          requiredDuringSchedulingIgnoredDuringExecution: {
            nodeSelectorTerms: [
              {
                matchExpressions: [
                  {
                    key: "accelerator/huawei-ascend910",
                    operator: "In",
                    values: ["Ascend910B4-1"],
                  },
                ],
              },
            ],
          },
        },
      },
    });
    expect(() =>
      validateMemberPlan(plan, locked, ascendBinding, variant, ascendSpecs),
    ).not.toThrow();
  });

  it("still rejects non-In operators and other products inside affinity and affinityReplace", () => {
    const { variant, request, makePlan } = ascendFixture();

    // Exists operator on a GPU product key inside nodeAffinity must still be rejected.
    expect(() =>
      memberLockedRequest(
        {
          ...request,
          overrides: {
            affinity: {
              nodeAffinity: {
                requiredDuringSchedulingIgnoredDuringExecution: {
                  nodeSelectorTerms: [
                    {
                      matchExpressions: [
                        { key: "huawei.com/Ascend910", operator: "Exists" },
                      ],
                    },
                  ],
                },
              },
            },
          },
        },
        ascendBinding,
        variant,
        ascendSpecs,
      ),
    ).toThrow("GPU 亲和性必须保持在所选 GPU 产品内。");

    // Preferred nodeAffinity switching GPU product must still be rejected.
    expect(() =>
      validateMemberPlan(
        makePlan({
          affinity: {
            nodeAffinity: {
              preferredDuringSchedulingIgnoredDuringExecution: [
                {
                  weight: 50,
                  preference: {
                    matchExpressions: [
                      {
                        key: "accelerator/huawei-ascend910",
                        operator: "In",
                        values: ["Ascend-910B3"],
                      },
                    ],
                  },
                },
              ],
            },
          },
        }),
        request,
        ascendBinding,
        variant,
        ascendSpecs,
      ),
    ).toThrow("GPU 亲和性必须保持在所选 GPU 产品内。");

    // Empty values list with In operator inside affinityReplace must still be rejected.
    expect(() =>
      memberLockedRequest(
        {
          ...request,
          overrides: {
            pd: {
              prefill: {
                affinityReplace: {
                  nodeAffinity: {
                    requiredDuringSchedulingIgnoredDuringExecution: {
                      nodeSelectorTerms: [
                        {
                          matchExpressions: [
                            {
                              key: "accelerator/huawei-ascend910",
                              operator: "In",
                              values: [],
                            },
                          ],
                        },
                      ],
                    },
                  },
                },
              },
            },
          },
        },
        ascendBinding,
        variant,
        ascendSpecs,
      ),
    ).toThrow("GPU 亲和性必须保持在所选 GPU 产品内。");
  });

  it("still rejects GPU product switches in top-level and role nodeSelector", () => {
    const { variant, request, makePlan } = ascendFixture();

    expect(() =>
      memberLockedRequest(
        {
          ...request,
          overrides: {
            nodeSelector: { "accelerator/huawei-ascend910": "Ascend-910B3" },
          },
        },
        ascendBinding,
        variant,
        ascendSpecs,
      ),
    ).toThrow("节点选择器不能切换 GPU 产品。");

    expect(() =>
      validateMemberPlan(
        makePlan({
          pd: {
            enabled: false,
            decode: {
              nodeSelector: { "nvidia.com/gpu.product": "H100" },
            },
          },
        }),
        request,
        ascendBinding,
        variant,
        ascendSpecs,
      ),
    ).toThrow("节点选择器不能切换 GPU 产品。");

    // Matching canonical alias in nodeSelector remains valid.
    expect(() =>
      validateMemberPlan(
        makePlan({
          nodeSelector: { "accelerator/huawei-ascend910": "Ascend910B4-1" },
        }),
        request,
        ascendBinding,
        variant,
        ascendSpecs,
      ),
    ).not.toThrow();
  });
});
