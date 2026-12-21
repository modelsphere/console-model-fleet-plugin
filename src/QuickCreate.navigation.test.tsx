// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApi, planValues, type Transport } from "./api";
import { QuickCreate } from "./QuickCreate";
import { mockTransport, newMockState } from "../preview/data";
import { setLocale } from "./inferences/test-support/i18n";
import { parseValues } from "./inferences/override-yaml";

let root: Root;
let container: HTMLDivElement;
const actor = { origin: "https://console.example", username: "wizard-test" };

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  setLocale("zh-CN");
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

function control<T extends HTMLElement>(selector: string, label: string) {
  const found = [...container.querySelectorAll<T>(selector)].find(element =>
    !element.closest("[hidden]") && (element.textContent?.trim() === label || element.getAttribute("aria-label") === label));
  if (!found) throw new Error(`Missing ${selector} ${label}: ${container.textContent}`);
  return found;
}
function button(label: string) {
  return control<HTMLButtonElement>("button", label);
}
async function ready(check: () => void) {
  await vi.waitFor(async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    check();
  }, { timeout: 3000, interval: 15 });
}
async function click(label: string) {
  await act(() => control('button, [role="switch"]', label).click());
}
function field(label: string) {
  return [...container.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input,textarea")]
    .find(element => !element.closest("[hidden]") && (element.getAttribute("aria-label") === label || element.labels?.[0]?.textContent?.includes(label)));
}
async function input(label: string, value: string) {
  const element = field(label);
  if (!element) throw new Error(`Missing input ${label}`);
  await act(() => {
    Object.getOwnPropertyDescriptor(element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function harness(seed = false, wrapBackend?: (base: Transport) => Transport) {
  let state = newMockState(seed ? undefined : []);
  const calls: { path: string; method?: string; body?: Record<string, unknown> }[] = [];
  const rawBackend = mockTransport(() => state, next => { state = next; });
  const backend = wrapBackend ? wrapBackend(rawBackend) : rawBackend;
  const transport: Transport = async (path, init) => {
    calls.push({ path, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (path.endsWith("/fleet-targets")) {
      return Response.json({
        defaultTarget: "default",
        items: [{ id: "default", label: "当前集群", swissPrefix: "/api/deploy", canDeploy: true, canShutdown: true, canDelete: true }],
      });
    }
    const response = await backend(path, init);
    // The preview data omits node names; add stable identities for legacy node hints.
    if (path.endsWith("/nodes")) {
      const payload = await response.json();
      payload.nodes = payload.nodes.map((node: { GPUProduct: string }, index: number) => ({ ...node, Name: `gpu-${node.GPUProduct.toLowerCase()}-${index}` }));
      return Response.json(payload);
    }
    if (path.includes("/catalog/") && !path.includes("/history")) {
      const payload = await response.json();
      payload.variant.values = { model: { gpus: payload.variant.requires.gpus }, replicaCount: 1, image: { repository: "registry.example/engine", tag: "1" } };
      return Response.json(payload);
    }
    return response;
  };
  const api = createApi(transport);
  const completed = vi.fn();
  const back = vi.fn();
  return { api, calls, completed, back, state: () => state };
}
async function mount(test: ReturnType<typeof harness>, prefill?: ComponentProps<typeof QuickCreate>["prefill"], canCreate = true) {
  await act(() => root.render(
    <QueryClientProvider client={new QueryClient()}>
      <QuickCreate api={test.api} actor={actor} canCreate={canCreate}
        recoveryKey="wizard-test" onBack={test.back} onComplete={test.completed} prefill={prefill} />
    </QueryClientProvider>,
  ));
}
async function configure() {
  await ready(() => expect(button("下一步：配置参数").disabled).toBe(false));
  await click("下一步：配置参数");
  await ready(() => expect(container.querySelector('[aria-label="GPU 用量"]'), container.textContent ?? "").not.toBeNull());
}
function usage() {
  return [...container.querySelectorAll('[aria-label="GPU 用量"]')].find(element => !element.closest("[hidden]"))?.textContent;
}
function scalingSwitch() {
  const control = [...container.querySelectorAll<HTMLElement>('[role="switch"][aria-label="开启扩缩容"]')]
    .find(element => !element.closest("[hidden]"));
  if (!control) throw new Error("Missing autoscaling switch");
  return control;
}
async function review() {
  await ready(() => expect(button("下一步：检查并创建").disabled).toBe(false));
  await click("下一步：检查并创建");
  await ready(() => expect(button("创建模型服务").disabled).toBe(false));
}

it("loads inventory in step one and completes all three steps through real compose, Diff, install and Fleet publication", async () => {
  const test = harness();
  await mount(test);
  await ready(() => expect(container.querySelector('[aria-label="选择 H800"]')).not.toBeNull());
  expect(test.calls.some(call => call.path.endsWith("/nodes"))).toBe(true);
  expect(test.calls.some(call => call.path.endsWith("/plans"))).toBe(false);
  expect(container.querySelector('[data-slot="sheet-content"]')).toBeNull();
  await configure();
  expect(test.calls.some(call => call.path.endsWith("/install"))).toBe(false);
  await review();
  expect(test.calls.some(call => call.path.endsWith("/diff"))).toBe(true);
  await click("创建模型服务");
  await ready(() => {
    const list = container.querySelector('ol[aria-label="创建执行步骤"]');
    expect(list).not.toBeNull();
    const items = [...list!.querySelectorAll("li.fleet-exec-step")];
    expect(items.length).toBeGreaterThanOrEqual(4);
    expect(items.every((item) => item.getAttribute("data-state") === "done")).toBe(true);
  });
  await ready(() => expect(test.completed).toHaveBeenCalledOnce());
  expect(test.state().fleets).toHaveLength(1);
  expect(test.state().fleets[0].creation?.request.members).toHaveLength(1);
  expect(test.calls.filter(call => call.path.endsWith("/install"))).toHaveLength(1);
  expect(localStorage.getItem("wizard-test")).toBeNull();
});

it("honors an explicit recipe over the automatic model default", async () => {
  const test = harness();
  await mount(test, { catalog: "models", model: "qwen3-8b", variant: "sglang-tp2-h800" });
  await ready(() => expect(container.querySelector<HTMLInputElement>('[aria-label="选择 H800"]')?.checked).toBe(true));
  expect(container.querySelector<HTMLInputElement>('[aria-label="选择 A100"]')?.checked).toBe(false);
  await configure();
  await review();
  const compositions = test.calls.filter(call => call.path.endsWith("/plans"));
  expect(compositions.length).toBeGreaterThan(0);
  expect(compositions.every(call => call.body?.variant === "sglang-tp2-h800")).toBe(true);
});

it("blocks creation without permission and performs no bootstrap or write requests", async () => {
  const test = harness();
  await mount(test, undefined, false);
  expect(container.textContent).toContain("权限");
  expect(test.calls).toEqual([]);
});

it("switches between fixed and automatic replicas in basics without losing the configured range", async () => {
  const test = harness();
  await mount(test);
  await configure();
  await input("固定副本数", "2");
  await act(async () => scalingSwitch().click());
  expect(field("最少副本")?.value).toBe("2");
  await input("最多副本", "3");
  await input("最少副本", "1");
  await act(async () => scalingSwitch().click());
  expect(field("固定副本数")?.value).toBe("1");
  expect(field("最多副本")).toBeUndefined();
  await act(async () => scalingSwitch().click());
  expect(field("最多副本")?.value).toBe("3");
  await act(async () => scalingSwitch().click());
  await review();
  const plan = test.calls.filter(call => call.path.endsWith("/plans")).at(-1)?.body;
  expect(plan?.overrides).toMatchObject({ scaler: { enabled: false }, replicaCount: 1 });
  expect(plan?.overrides).not.toHaveProperty("sloRequirement.extraSpec.maximumDeployment");
});

it("converts replicas to read-only GPU totals and leaves a cleared maximum out of the SLO", async () => {
  const test = harness();
  await mount(test, { catalog: "models", model: "qwen3-8b", variant: "sglang-tp2-h800" });
  await configure();
  expect(field("GPU 卡数")).toBeUndefined();
  expect(field("最大 GPU 卡数")).toBeUndefined();
  expect(usage()).toContain("2 卡");
  expect(scalingSwitch().getAttribute("aria-checked")).toBe("false");
  expect(field("固定副本数")?.value).toBe("1");
  await act(async () => scalingSwitch().click());
  expect(field("固定副本数")).toBeUndefined();
  expect(field("最少副本")?.value).toBe("1");
  expect(field("最小卡数")).toBeUndefined();
  expect(field("最大卡数")).toBeUndefined();
  expect(field("最多副本")?.value).toBe("");
  expect(usage()).toContain("≥2 卡");
  await input("最多副本", "2");
  expect(usage()).toContain("2–4 卡");
  await click("弹性与 SLO");
  expect(field("最多副本")?.value).toBe("2");
  expect(container.textContent).toContain("GPU 用量：2–4 卡");
  await click("基础配置");
  expect(usage()).toContain("2–4 卡");
  await click("弹性与 SLO");
  await input("最多副本", "");
  await click("基础配置");
  expect(field("最多副本")?.value).toBe("");
  expect(usage()).toContain("≥2 卡");
  await review();
  const plan = test.calls.filter(call => call.path.endsWith("/plans")).at(-1)?.body;
  expect(plan?.overrides).toMatchObject({
    scaler: { enabled: true },
    sloRequirement: { extraSpec: { minimumDeployment: { type: "replica", value: 1 } } },
  });
  expect(plan?.overrides).not.toHaveProperty("sloRequirement.extraSpec.maximumDeployment");
});

it("keeps independent member replica drafts when switching, returning from review and renaming", async () => {
  const test = harness();
  await mount(test);
  await ready(() => expect(container.querySelector('[aria-label="选择 H800"]')).not.toBeNull());
  await act(() => container.querySelector<HTMLInputElement>('[aria-label="选择 H800"]')!.click());
  await configure();
  await click("配置 A100");
  await ready(() => expect(usage()).toContain("1 卡"));
  await input("固定副本数", "2");
  await click("配置 H800");
  await ready(() => expect(usage()).toContain("2 卡"));
  await input("固定副本数", "2");
  await click("配置 A100");
  await ready(() => expect(usage()).toContain("2 卡"));
  await review();
  await input("服务名称", "renamed-service");
  await ready(() => expect(button("创建模型服务").disabled).toBe(false));
  await click("返回第 2 步调整");
  await click("配置 H800");
  await ready(() => expect(usage()).toContain("4 卡"));
  await click("配置 A100");
  await ready(() => expect(usage()).toContain("2 卡"));
  await review();
  await click("创建模型服务");
  await ready(() => {
    const list = container.querySelector('ol[aria-label="创建执行步骤"]');
    expect(list).not.toBeNull();
    const items = [...list!.querySelectorAll("li.fleet-exec-step")];
    expect(items.length).toBeGreaterThanOrEqual(4);
    expect(items.every((item) => item.getAttribute("data-state") === "done")).toBe(true);
  });
  await ready(() => expect(test.completed).toHaveBeenCalledOnce());
  const plans = Object.values(test.state().releases).map(release => release.plan);
  expect(plans).toHaveLength(2);
  expect(plans.every(plan => plan.release.namespace === "renamed-service")).toBe(true);
  expect(Object.fromEntries(plans.map(plan => [(planValues(plan).model as { gpuProduct: string }).gpuProduct, planValues(plan).replicaCount]))).toEqual({ A100: 2, H800: 2 });
});

it("submits append from the review after changing to an existing service name", async () => {
  const test = harness();
  await mount(test);
  await configure();
  await review();
  await input("服务名称", "existing-service");
  await ready(() => expect(button("创建模型服务").disabled).toBe(false));
  await click("创建模型服务");
  await ready(() => {
    const list = container.querySelector('ol[aria-label="创建执行步骤"]');
    expect(list).not.toBeNull();
    const items = [...list!.querySelectorAll("li.fleet-exec-step")];
    expect(items.length).toBeGreaterThanOrEqual(4);
    expect(items.every((item) => item.getAttribute("data-state") === "done")).toBe(true);
  });
  await ready(() => expect(test.completed).toHaveBeenCalledOnce());
  await act(() => root.unmount());
  root = createRoot(container);
  test.completed.mockClear();
  const before = test.calls.length;
  await mount(test);
  await configure();
  await input("固定副本数", "2");
  await review();
  await input("服务名称", "existing-service");
  await ready(() => expect(button("确认合入模型服务").disabled).toBe(false));
  const rename = [...container.querySelectorAll("button")].find(element => element.textContent?.startsWith("改名新建 ("))!;
  await act(() => rename.click());
  await ready(() => expect(button("创建模型服务").disabled).toBe(false));
  const append = [...container.querySelectorAll("button")].find(element => element.textContent?.startsWith("改为合入已有 ("))!;
  await act(() => append.click());
  await ready(() => expect(button("确认合入模型服务").disabled).toBe(false));
  await click("确认合入模型服务");
  await ready(() => expect(test.completed).toHaveBeenCalledOnce());
  expect(test.state().fleets).toHaveLength(1);
  expect(test.state().fleets[0].spec.members).toHaveLength(2);
  expect(planValues(test.state().releases["existing-service/existing-service-02"].plan).replicaCount).toBe(2);
  expect(test.calls.slice(before).filter(call => call.method === "POST" && call.path.endsWith("/members"))).toHaveLength(1);
  expect(test.calls.slice(before).filter(call => call.method === "POST" && call.path.endsWith("/model-fleets"))).toHaveLength(0);
}, 15_000);

function requiredNodeExpressions(values: Record<string, unknown> | undefined) {
  const affinity = values?.affinity as {
    nodeAffinity?: {
      requiredDuringSchedulingIgnoredDuringExecution?: {
        nodeSelectorTerms?: { matchExpressions?: { key: string; operator: string; values?: string[] }[] }[];
      };
    };
  } | undefined;
  return affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms?.flatMap(
    (term) => term.matchExpressions ?? [],
  ) ?? [];
}

it("resolves catalog/model/recipe and retains legacy path, node and model-label hints in the final plan", async () => {
  const test = harness();
  await mount(test, { catalog: "models", model: "qwen3-8b", variant: "sglang-tp2-h800", localPath: "/weights/prefilled", node: "gpu-h800-0", modelKey: "qwen-ready", labelPrefix: "models.example" });
  await configure();
  await review();
  await click("创建模型服务");
  await ready(() => {
    const list = container.querySelector('ol[aria-label="创建执行步骤"]');
    expect(list).not.toBeNull();
    const items = [...list!.querySelectorAll("li.fleet-exec-step")];
    expect(items.length).toBeGreaterThanOrEqual(4);
    expect(items.every((item) => item.getAttribute("data-state") === "done")).toBe(true);
  });
  await ready(() => expect(test.completed).toHaveBeenCalledOnce());
  const plan = Object.values(test.state().releases)[0].plan;
  expect(plan.source).toMatchObject({ catalogName: "models", model: "qwen3-8b", variant: "sglang-tp2-h800" });
  const values = planValues(plan);
  expect(values.model).toMatchObject({ localPath: "/weights/prefilled" });
  expect(values.nodeSelector).toMatchObject({ "kubernetes.io/hostname": "gpu-h800-0" });
  expect(requiredNodeExpressions(values)).toContainEqual({ key: "models.example/qwen-ready", operator: "In", values: ["ready"] });
});

it("schedules via model ready label without node-pinning text when prefill omits node", async () => {
  const test = harness();
  await mount(test, { catalog: "models", model: "qwen3-8b", variant: "sglang-tp2-h800", localPath: "/weights/prefilled", modelKey: "qwen-ready", labelPrefix: "models.example" });
  expect(container.textContent).not.toContain("指定节点");
  expect(container.textContent).not.toContain("锁定节点");
  expect(container.textContent).toContain("models.example/qwen-ready=ready");
  await configure();
  await review();
  await click("创建模型服务");
  await ready(() => expect(test.completed).toHaveBeenCalledOnce());
  const plan = Object.values(test.state().releases)[0].plan;
  const values = planValues(plan);
  expect(values.model).toMatchObject({ localPath: "/weights/prefilled" });
  expect(values.nodeSelector).toBeUndefined();
  expect(requiredNodeExpressions(values)).toContainEqual({ key: "models.example/qwen-ready", operator: "In", values: ["ready"] });
});

it("shows a conflicting node hint, disables next until resolved, and allows unbinding the pinned node", async () => {
  const test = harness();
  await mount(test, { catalog: "models", model: "qwen3-8b", variant: "sglang-tp2-h800", node: "gpu-a100-4", localPath: "/weights/prefilled" });
  await ready(() => expect(container.textContent).toContain("已关联本地模型预填"));
  await ready(() => expect(button("下一步：配置参数").disabled).toBe(false));
  await click("下一步：配置参数");
  await ready(() => expect(container.textContent).toContain("指定节点 gpu-a100-4 不满足 H800"));
  expect(button("下一步：检查并创建").disabled).toBe(true);
  expect(test.calls.some(call => call.path.endsWith("/plans") || call.path.endsWith("/install"))).toBe(false);

  // Unbinding the incompatible node immediately reloads the form and unblocks review while keeping localPath.
  await click("解除节点绑定，改为自动调度");
  await ready(() => expect(button("下一步：检查并创建").disabled).toBe(false));
  await review();
  const plan = test.calls.filter(call => call.path.endsWith("/plans")).at(-1)?.body;
  expect(plan?.localPath).toBe("/weights/prefilled");
  expect((plan?.overrides as { nodeSelector?: Record<string, unknown> } | undefined)?.nodeSelector?.["kubernetes.io/hostname"]).toBeUndefined();
});

it("clears stale node and localPath prefill when switching to another model in step one", async () => {
  const test = harness();
  await mount(test, { catalog: "models", model: "deepseek-v4-flash", node: "gpu-a100-4", localPath: "/weights/deepseek" });
  await ready(() => expect(container.textContent).toContain("指定节点"));
  const otherModel = [...container.querySelectorAll("button")].find(btn => btn.textContent?.includes("Qwen3-8B"))!;
  await act(() => otherModel.click());
  expect(container.textContent).not.toContain("gpu-a100-4");
  expect(container.textContent).not.toContain("/weights/deepseek");
  await configure();
  await ready(() => expect(button("下一步：检查并创建").disabled).toBe(false));
  expect(container.textContent).not.toContain("指定节点 gpu-a100-4");
});

it.each([
  ["A100", "H800", "每引擎主机缓存预算", "32GB", "主机内存缓存预算（GB）", "96"],
  ["H800", "A100", "主机内存缓存预算（GB）", "32", "每引擎主机缓存预算", "96GB"],
])("keeps %s and %s host KV budgets and GPU allocations independent when switching members", async (source, target, sourceBudget, sourceValue, targetBudget, targetValue) => {
  const test = harness();
  await mount(test);
  await ready(() => expect(container.querySelector('[aria-label="选择 H800"]')).not.toBeNull());
  await act(() => container.querySelector<HTMLInputElement>('[aria-label="选择 H800"]')!.click());
  await configure();
  await click(`配置 ${target}`);
  await input("固定副本数", "2");
  await click("KV 缓存加速");
  const host = [...container.querySelectorAll("button")].find(element => !element.closest("[hidden]") && element.textContent?.startsWith("本机内存"))!;
  await act(() => host.click());
  await input(targetBudget, targetValue);
  await click(`配置 ${source}`);
  await click("KV 缓存加速");
  const sourceHost = [...container.querySelectorAll("button")].find(element => !element.closest("[hidden]") && element.textContent?.startsWith("本机内存"))!;
  await act(() => sourceHost.click());
  await input(sourceBudget, sourceValue);
  expect(container.textContent).not.toContain("同步通用配置");
  await click(`配置 ${target}`);
  expect(button("KV 缓存加速").getAttribute("aria-current")).toBe("step");
  await ready(() => expect(field(targetBudget)?.value).toBe(targetValue));
  const targetHost = [...container.querySelectorAll("button")].find(element => !element.closest("[hidden]") && element.textContent?.startsWith("本机内存"))!;
  expect(targetHost.getAttribute("aria-pressed")).toBe("true");
  await click("基础配置");
  await ready(() => expect(usage()).toContain(target === "H800" ? "4 卡" : "2 卡"));
  await review();
  await click("创建模型服务");
  await ready(() => {
    const list = container.querySelector('ol[aria-label="创建执行步骤"]');
    expect(list).not.toBeNull();
    const items = [...list!.querySelectorAll("li.fleet-exec-step")];
    expect(items.length).toBeGreaterThanOrEqual(4);
    expect(items.every((item) => item.getAttribute("data-state") === "done")).toBe(true);
  });
  await ready(() => expect(test.completed).toHaveBeenCalledOnce());
  const plan = Object.values(test.state().releases).map(release => release.plan).find(plan => (planValues(plan).model as { gpuProduct: string }).gpuProduct === target)!;
  expect(plan.source.variant).toBe(target === "H800" ? "sglang-tp2-h800" : "vllm-tp1-a100");
  expect(planValues(plan).replicaCount).toBe(2);
  expect(planValues(plan).localKVOffload).toMatchObject({ enabled: true, ...(target === "H800" ? { hicache: { size: 96 } } : { mooncakeStore: { globalSegmentSize: "96GB" } }) });
});

it("places YAML guidance in one toolbar and follows native fullscreen and Escape without remounting the editor", async () => {
  await mount(harness());
  await configure();
  await click("编辑 YAML");
  const editor = field("自定义配置") as HTMLTextAreaElement;
  const panel = editor.closest<HTMLElement>('[aria-label="编辑服务配置"]')!;
  const toolbar = panel.querySelector(".fleet-member-toolbar")!;
  expect(panel.textContent?.match(/YAML 配置/g)).toHaveLength(1);
  expect(toolbar.textContent).toContain("单击字段在其他栏定位");
  expect(toolbar.textContent).toContain("覆盖值优先于表单");
  expect(panel.querySelector(".ms-wizard-yaml-workspace")?.firstElementChild?.querySelector('[role="combobox"]')).not.toBeNull();
  await input("自定义配置", "engine:\n\n  port: 80\n");
  expect(panel.querySelector(".ms-yaml-line-numbers")?.textContent).toBe("1\n2\n3\n4");
  editor.setSelectionRange(3, 5);
  const request = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Fullscreen disabled"));
  Object.defineProperty(panel, "requestFullscreen", { value: request });
  await click("全屏");
  expect(request).toHaveBeenCalledOnce();
  expect(button("退出全屏").getAttribute("aria-pressed")).toBe("true");
  await act(() => { document.dispatchEvent(new Event("fullscreenchange")); });
  expect(button("全屏").getAttribute("aria-pressed")).toBe("false");

  await click("全屏");
  expect(panel.classList.contains("ms-wizard-yaml-fullscreen")).toBe(true);
  await act(() => { editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(panel.classList.contains("ms-wizard-yaml-fullscreen")).toBe(false);
  expect(field("自定义配置")).toBe(editor);
  expect([editor.selectionStart, editor.selectionEnd]).toEqual([3, 5]);
  expect(editor.value).toBe("engine:\n\n  port: 80\n");
});

it("preserves invalid YAML across member switches and step remounts, restores layout, and blocks review until corrected", async () => {
  const test = harness();
  await mount(test);
  await ready(() => expect(container.querySelector('[aria-label="选择 H800"]')).not.toBeNull());
  await act(() => container.querySelector<HTMLInputElement>('[aria-label="选择 H800"]')!.click());
  await configure();
  await click("配置 H800");
  await click("编辑 YAML");
  expect(container.querySelector('.fleet-member-editor-instance:not([hidden]) [aria-label="配置章节"]')).toBeNull();
  expect(container.textContent).not.toContain("高级编辑");
  expect(field("自定义配置")?.readOnly).toBe(false);
  await input("自定义配置", "model: [");
  await click("全屏");
  expect(container.querySelector(".ms-wizard-yaml-fullscreen")).not.toBeNull();
  await click("退出全屏");
  expect(container.querySelector(".ms-wizard-yaml-fullscreen")).toBeNull();
  await click("全屏");
  await click("编辑 YAML");
  expect(container.querySelector(".ms-wizard-yaml-fullscreen")).toBeNull();
  await click("配置 A100");
  await click("编辑 YAML");
  await input("自定义配置", "env:\n  - name: ONLY_A100\n    value: kept\n");
  await click("配置 H800");
  await click("编辑 YAML");
  expect(field("自定义配置")?.value).toBe("model: [");
  await click("上一步");
  await configure();
  await click("配置 H800");
  await click("编辑 YAML");
  expect(field("自定义配置")?.value).toBe("model: [");
  await ready(() => expect(button("下一步：检查并创建").disabled).toBe(true));
  expect(test.calls.some(call => call.path.endsWith("/plans"))).toBe(false);
  await input("自定义配置", "extraArgs:\n  - --only-h800\n");
  await review();
  await click("创建模型服务");
  await ready(() => {
    const list = container.querySelector('ol[aria-label="创建执行步骤"]');
    expect(list).not.toBeNull();
    const items = [...list!.querySelectorAll("li.fleet-exec-step")];
    expect(items.length).toBeGreaterThanOrEqual(4);
    expect(items.every((item) => item.getAttribute("data-state") === "done")).toBe(true);
  });
  await ready(() => expect(test.completed).toHaveBeenCalledOnce());
  const plans = Object.values(test.state().releases).map(release => release.plan);
  const a100 = plans.find(plan => plan.source.variant === "vllm-tp1-a100")!;
  const h800 = plans.find(plan => plan.source.variant === "sglang-tp2-h800")!;
  expect(planValues(a100).env).toEqual([{ name: "ONLY_A100", value: "kept" }]);
  expect(planValues(h800).extraArgs).toEqual(["--only-h800"]);
  expect(planValues(h800).env).toBeUndefined();
});

it("opens each runtime topology box's corresponding real configuration tab", async () => {
  const test = harness();
  await mount(test);
  await configure();
  const workspace = container.querySelector('.fleet-member-editor-instance:not([hidden])')!;
  expect(workspace.querySelector('[aria-label="切换部署配方"]')).toBeNull();
  const toolbar = workspace.querySelector('.fleet-member-toolbar')!;
  expect(toolbar.querySelectorAll('[aria-label="配置章节"] button')).toHaveLength(5);
  expect(toolbar.textContent).toContain("编辑 YAML");
  const memberCard = container.querySelector('.fleet-member-rail > button')!;
  expect(memberCard.querySelectorAll('.fleet-member-card-row')).toHaveLength(2);
  expect(memberCard.textContent).not.toMatch(/预计|个可选配方/);
  for (const [box, tab] of [
    ["访问与运行保障", "访问与运行保障"], ["并发控制与队列", "访问与运行保障"],
    ["运行与资源（核心引擎）", "运行与资源"], ["KV 缓存加速", "KV 缓存加速"],
    ["弹性与 SLO（LLMScaler）", "弹性与 SLO"], ["底层算力与编译缓存", "运行与资源"],
  ]) {
    await click("基础配置");
    const diagram = [...container.querySelectorAll('[aria-label="推理服务运行时拓扑与参数概览"]')].find(element => !element.closest("[hidden]"))!;
    const destination = [...diagram.querySelectorAll("button")].find(element => element.querySelector("strong")?.textContent?.startsWith(box))!;
    await act(() => destination.click());
    const active = [...container.querySelectorAll('[aria-label="配置章节"] button[aria-current="step"]')].find(element => !element.closest("[hidden]"));
    expect(active?.textContent).toBe(tab);
    expect(diagram.isConnected).toBe(false);
  }
});

it("keeps member YAML edits separate without showing common configuration sync actions", async () => {
  const test = harness();
  await mount(test);
  await ready(() => expect(container.querySelector('[aria-label="选择 H800"]')).not.toBeNull());
  await act(() => container.querySelector<HTMLInputElement>('[aria-label="选择 H800"]')!.click());
  await configure();
  await click("配置 A100");
  await input("固定副本数", "2");
  await click("编辑 YAML");
  const targetYaml = field("自定义配置")!.value + "env:\n  - name: TARGET_ONLY\n    value: retained\n";
  await input("自定义配置", targetYaml);
  await click("配置 H800");
  await click("编辑 YAML");
  const sourceYaml = field("自定义配置")!.value + "storageKVOffload:\n  enabled: true\n  storage_backend: mooncake\n  mooncake:\n    master: mooncake:50051\n";
  await input("自定义配置", sourceYaml);
  await click("编辑 YAML");
  expect(container.textContent).not.toContain("同步通用配置");
  expect(container.textContent).not.toContain("修正配置错误后同步");
  await click("编辑 YAML");
  expect(field("自定义配置")?.value).toBe(sourceYaml);
  await click("配置 A100");
  expect(field("自定义配置")?.value).toBe(targetYaml);
  await click("编辑 YAML");
  expect(usage()).toContain("2 卡");
  expect(test.calls.some(call => call.path.endsWith("/plans") || call.path.endsWith("/install"))).toBe(false);
});

it("invalidates a stale non-default draft when a hardware group is unchecked and re-added with its default recipe", async () => {
  const altRecipe = {
    id: "sglang-alt-a100",
    version: "1.0.0",
    engine: "SGLang",
    servedName: "qwen3-8b",
    chart: { name: "sglang", version: "0.9.37" },
    requires: { vendor: "nvidia", gpuProduct: ["A100"], gpus: 1, nodes: 1 },
  };
  const test = harness(false, (base) => async (path, init) => {
    const url = new URL(path, "http://test");
    if (url.pathname.endsWith("/catalog")) {
      const response = await base(path, init);
      const payload = await response.json();
      payload.models = payload.models.map((model: { name: string; variants: unknown[] }) =>
        model.name === "qwen3-8b"
          ? { ...model, variants: [...model.variants, altRecipe] }
          : model,
      );
      return Response.json(payload);
    }
    if (url.pathname.includes("/catalog/qwen3-8b") && url.searchParams.get("variant") === altRecipe.id) {
      const rewritten = new URL(url.toString());
      rewritten.searchParams.set("variant", "vllm-tp1-a100");
      rewritten.searchParams.delete("version");
      const response = await base(`${rewritten.pathname}${rewritten.search}`, init);
      const payload = await response.json();
      if (url.pathname.endsWith("/history")) {
        return Response.json({
          ...payload,
          variant: altRecipe.id,
          revisions: [{ version: altRecipe.version, digest: `preview-${altRecipe.id}-${altRecipe.version}`, current: true }],
        });
      }
      return Response.json({ ...payload, variant: { ...payload.variant, ...altRecipe } });
    }
    if (url.pathname.endsWith("/plans") && init?.body) {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      if (body.variant === altRecipe.id) {
        const response = await base(path, {
          ...init,
          body: JSON.stringify({ ...body, variant: "vllm-tp1-a100", version: "1.1.0" }),
        });
        const plan = await response.json();
        return Response.json({ ...plan, source: { ...plan.source, variant: altRecipe.id, version: altRecipe.version } });
      }
    }
    return base(path, init);
  });

  await mount(test);
  await ready(() => expect(container.querySelector<HTMLInputElement>('[aria-label="选择 A100"]')?.checked).toBe(true));
  expect(container.querySelector<HTMLInputElement>('[aria-label="选择 H800"]')?.checked).toBe(false);
  // Switch A100 to the non-default recipe sglang-alt-a100.
  await act(() => container.querySelector<HTMLButtonElement>('[aria-label="查看 A100 配方"]')!.click());
  await ready(() => expect(container.textContent).toContain("sglang-alt-a100"));
  const altButton = [...container.querySelectorAll("button")].find((btn) => btn.textContent?.includes("sglang-alt-a100"))!;
  await act(() => altButton.click());
  await configure();
  // Confirm step 2 saves a customized draft tied to sglang-alt-a100, then return to step 1.
  await ready(() => expect(container.querySelector(".fleet-member-rail")?.textContent).toContain("sglang-alt-a100"));
  await ready(() => expect(button("下一步：检查并创建").disabled).toBe(false));
  await click("编辑 YAML");
  await input("自定义配置", "staleFromAlt: true\n");
  await ready(() => expect(container.querySelector(".fleet-member-rail")?.textContent).toContain("已改"));
  await click("上一步");
  await ready(() => expect(container.querySelector<HTMLInputElement>('[aria-label="选择 A100"]')?.checked).toBe(true));

  // Uncheck A100, then re-check A100 (which selects the default recipe vllm-tp1-a100).
  await act(() => container.querySelector<HTMLInputElement>('[aria-label="选择 A100"]')!.click());
  expect(container.querySelector<HTMLInputElement>('[aria-label="选择 A100"]')?.checked).toBe(false);
  await act(() => container.querySelector<HTMLInputElement>('[aria-label="选择 A100"]')!.click());
  expect(container.querySelector<HTMLInputElement>('[aria-label="选择 A100"]')?.checked).toBe(true);

  await configure();
  await ready(() => expect(container.querySelector(".fleet-member-rail")?.textContent).toContain("vllm-tp1-a100"));
  expect(container.querySelector(".fleet-member-rail")?.textContent).not.toContain("sglang-alt-a100");
  expect(container.querySelector(".fleet-member-rail")?.textContent).not.toContain("已改");
  await review();
  const planCalls = test.calls.filter((call) => call.path.endsWith("/plans"));
  expect(planCalls.length).toBeGreaterThan(0);
  expect(planCalls.at(-1)?.body?.variant).toBe("vllm-tp1-a100");
  expect(String(planCalls.at(-1)?.body?.editsYAML ?? "")).not.toContain("staleFromAlt");
}, 15_000);

it("defaults step three to a non-conflicting new service name instead of silently switching to append", async () => {
  const test = harness();
  await mount(test);
  await configure();
  await review();
  await click("创建模型服务");
  await ready(() => expect(test.completed).toHaveBeenCalledOnce());
  expect(test.state().fleets[0].metadata.name).toBe("qwen3-8b");

  // Starting a fresh creation for the same model must default to creating qwen3-8b-2 rather than silently appending.
  await act(() => root.unmount());
  root = createRoot(container);
  test.completed.mockClear();
  await mount(test);
  await configure();
  await review();
  expect(field("服务名称")?.value).toBe("qwen3-8b-2");
  expect(container.textContent).toContain("新建模型服务");
  expect(container.textContent).toContain("改为合入已有 (qwen3-8b)");
  expect(button("创建模型服务").disabled).toBe(false);
}, 15_000);

it("filters models by downloaded model-store files and lets step two pick a downloaded weight path", async () => {
  const test = harness(false, (base) => async (path, init) => {
    if (path.startsWith("/oapis/model-store.modelsphere.dev/v1alpha1/api/v1/model-files")) {
      return Response.json({
        items: [
          {
            key: "qwen3-8b",
            name: "Qwen3-8B",
            source: "Qwen/Qwen3-8B",
            node: "gpu-a100-4",
            state: "ready",
            fullPath: "/data/model/Qwen/Qwen3-8B",
            sizeBytes: 16 * 1024 * 1024 * 1024,
            matchedRecipe: { catalog: "models", model: "qwen3-8b" },
          },
        ],
      });
    }
    return base(path, init);
  });

  await mount(test);
  await ready(() => expect(container.textContent).toContain("本地已下载 (1)"));
  const qwenCard = [...container.querySelectorAll("button.fleet-wizard-choice-card")].find((btn) => btn.textContent?.includes("Qwen3-8B"))!;
  expect(qwenCard.textContent).toContain("本集群显卡可用");
  expect(qwenCard.textContent).toContain("本地已下载");
  await click("本地已下载 (1)");
  expect(container.textContent).toContain("Qwen3-8B");
  expect(container.textContent).not.toContain("GLM-5.3");

  await configure();
  // Default basics tab must stay clean without a floating weight-path banner at the top.
  expect(container.textContent).not.toContain("从「模型文件」快速填入");
  // Edit custom member YAML first and confirm selecting a downloaded path inside 运行与资源 preserves unrelated edits.
  await click("编辑 YAML");
  await input("自定义配置", "env:\n  - name: KEEP_CUSTOM_EDIT\n    value: preserved\n");
  await click("编辑 YAML");
  await click("运行与资源");
  await ready(() => expect(container.textContent).toContain("从「模型文件」快速填入"));
  const pathBtn = [...container.querySelectorAll("button")].find((btn) => btn.textContent?.includes("/data/model/Qwen/Qwen3-8B"))!;
  await act(() => pathBtn.click());
  await review();
  const plan = test.calls.filter((call) => call.path.endsWith("/plans")).at(-1)?.body;
  expect(plan?.localPath).toBe("/data/model/Qwen/Qwen3-8B");
  expect((plan?.overrides as { nodeSelector?: Record<string, unknown> } | undefined)?.nodeSelector).toBeUndefined();
  expect(requiredNodeExpressions(plan?.overrides as Record<string, unknown> | undefined)).toContainEqual({
    key: "model.modelsphere.dev/qwen3-8b",
    operator: "In",
    values: ["ready"],
  });
  expect(String(plan?.editsYAML ?? "")).toContain("KEEP_CUSTOM_EDIT");
  // Step 3 shows the configured weight path read-only with a jump back to Step 2 instead of a duplicate editor.
  expect(container.textContent).toContain("/data/model/Qwen/Qwen3-8B");
  expect(container.textContent).toContain("返回第 2 步修改参数");
  expect(container.querySelector('button[aria-label="编辑更多配置"]')).toBeNull();
}, 15_000);

it("automatically attaches model-store ready nodeSelector label by default when eligible weights exist on compatible GPU nodes", async () => {
  const test = harness(false, (base) => async (path, init) => {
    if (path.startsWith("/oapis/model-store.modelsphere.dev/v1alpha1/api/v1/config")) {
      return Response.json({ labelPrefix: "model.modelsphere.dev" });
    }
    if (path.startsWith("/oapis/model-store.modelsphere.dev/v1alpha1/api/v1/model-files")) {
      return Response.json({
        items: [
          {
            key: "Qwen-Qwen3-8B-a82fd547",
            name: "Qwen/Qwen3-8B",
            source: "Local",
            node: "gpu-a100-4",
            state: "ready",
            eligible: true,
            fullPath: "/mnt/disk0/models/Qwen/Qwen3-8B",
            sizeBytes: 16 * 1024 * 1024 * 1024,
            matchedRecipe: { catalog: "models", model: "qwen3-8b" },
          },
          {
            key: "Qwen-Qwen3-8B-ineligible",
            name: "Qwen/Qwen3-8B",
            source: "Local",
            node: "gpu-h800-0",
            state: "ready",
            eligible: false,
            fullPath: "/mnt/disk0/models/custom/Qwen3-8B",
            matchedRecipe: { catalog: "models", model: "qwen3-8b" },
          },
        ],
      });
    }
    return base(path, init);
  });

  await mount(test);
  await ready(() => expect(container.textContent).toContain("本地已下载 (1)"));
  await configure();
  await review();
  await click("创建模型服务");
  await ready(() => expect(test.completed).toHaveBeenCalledOnce());
  const plan = Object.values(test.state().releases)[0].plan;
  expect(planValues(plan).nodeSelector).toBeUndefined();
  expect(requiredNodeExpressions(planValues(plan))).toContainEqual({
    key: "model.modelsphere.dev/Qwen-Qwen3-8B-a82fd547",
    operator: "In",
    values: ["ready"],
  });
  const pdValues = (planValues(plan).pd ?? {}) as Record<string, { affinityReplace?: Record<string, unknown> }>;
  for (const role of ["prefill", "decode"] as const) {
    if (pdValues[role]?.affinityReplace) {
      expect(requiredNodeExpressions({ affinity: pdValues[role].affinityReplace })).toContainEqual({
        key: "model.modelsphere.dev/Qwen-Qwen3-8B-a82fd547",
        operator: "In",
        values: ["ready"],
      });
    }
  }
}, 15_000);

it("clears stale automatic model-store affinity when step two switches to an untracked or ineligible local path", async () => {
  const test = harness(false, (base) => async (path, init) => {
    if (path.startsWith("/oapis/model-store.modelsphere.dev/v1alpha1/api/v1/config")) {
      return Response.json({ labelPrefix: "model.modelsphere.dev" });
    }
    if (path.startsWith("/oapis/model-store.modelsphere.dev/v1alpha1/api/v1/model-files")) {
      return Response.json({
        items: [
          {
            key: "Qwen-Qwen3-8B-a82fd547",
            name: "Qwen/Qwen3-8B",
            source: "Local",
            node: "gpu-a100-4",
            state: "ready",
            eligible: true,
            fullPath: "/mnt/disk0/models/Qwen/Qwen3-8B",
            sizeBytes: 16 * 1024 * 1024 * 1024,
            matchedRecipe: { catalog: "models", model: "qwen3-8b" },
          },
          {
            key: "Qwen-Qwen3-8B-ineligible",
            name: "Qwen/Qwen3-8B",
            source: "Local",
            node: "gpu-a100-4",
            state: "ready",
            eligible: false,
            fullPath: "/mnt/disk0/models/custom/Qwen3-8B",
            matchedRecipe: { catalog: "models", model: "qwen3-8b" },
          },
        ],
      });
    }
    return base(path, init);
  });

  await mount(test);
  await ready(() => expect(container.textContent).toContain("本地已下载 (1)"));
  await configure();
  await click("运行与资源");
  await ready(() => expect(container.textContent).toContain("model.modelsphere.dev/Qwen-Qwen3-8B-a82fd547=ready"));
  await input("模型权重目录", "/mnt/untracked/manual-weights");
  await ready(() => expect(container.textContent).not.toContain("model.modelsphere.dev/Qwen-Qwen3-8B-a82fd547=ready"));
  await review();
  const plan = test.calls.filter((call) => call.path.endsWith("/plans")).at(-1)?.body;
  expect(plan?.localPath).toBe("/mnt/untracked/manual-weights");
  const overrides = (plan?.overrides ?? {}) as Record<string, unknown>;
  expect(requiredNodeExpressions(overrides).some((expr) => expr.key.startsWith("model.modelsphere.dev/"))).toBe(false);
  const pdOverrides = (overrides.pd ?? {}) as Record<string, { affinityReplace?: Record<string, unknown> }>;
  for (const role of ["prefill", "decode"] as const) {
    if (pdOverrides[role]?.affinityReplace) {
      expect(
        requiredNodeExpressions({ affinity: pdOverrides[role].affinityReplace }).some((expr) => expr.key.startsWith("model.modelsphere.dev/")),
      ).toBe(false);
    }
  }
}, 15_000);

it("skips auto-constraining and warns when weight-eligible nodes lack capacity for the member topology", async () => {
  const test = harness(false, (base) => async (path, init) => {
    if (path.startsWith("/oapis/model-store.modelsphere.dev/v1alpha1/api/v1/config")) {
      return Response.json({ labelPrefix: "model.modelsphere.dev" });
    }
    if (path.startsWith("/oapis/model-store.modelsphere.dev/v1alpha1/api/v1/model-files")) {
      return Response.json({
        items: [
          {
            key: "Qwen-Qwen3-8B-a82fd547",
            name: "Qwen/Qwen3-8B",
            source: "Local",
            node: "gpu-h800-0",
            state: "ready",
            eligible: true,
            fullPath: "/mnt/disk0/models/Qwen/Qwen3-8B",
            sizeBytes: 16 * 1024 * 1024 * 1024,
            matchedRecipe: { catalog: "models", model: "qwen3-8b" },
          },
        ],
      });
    }
    return base(path, init);
  });

  await mount(test);
  await ready(() => expect(container.textContent).toContain("本地已下载 (1)"));
  // Switch hardware from A100 to H800 (4 nodes × 8 GPUs = 32 total / 24 free; only gpu-h800-0 has weights).
  await act(() => container.querySelector<HTMLInputElement>('[aria-label="选择 A100"]')!.click());
  await act(() => container.querySelector<HTMLInputElement>('[aria-label="选择 H800"]')!.click());
  await configure();
  // gpu-h800-0 has 8 cards; scaling up to 10 cards (5 × TP2) fits the H800 group (24 free) but exceeds the single weight-eligible node.
  await input("固定副本数", "5");
  await click("运行与资源");
  await ready(() => expect(container.textContent).toContain("暂未自动绑定模型调度标签"));
  expect(container.textContent).not.toContain("默认调度标签：model.modelsphere.dev/Qwen-Qwen3-8B-a82fd547=ready");
  await review();
  const plan = test.calls.filter((call) => call.path.endsWith("/plans")).at(-1)?.body;
  const overrides = (plan?.overrides ?? {}) as Record<string, unknown>;
  expect(requiredNodeExpressions(overrides).some((expr) => expr.key.startsWith("model.modelsphere.dev/"))).toBe(false);
}, 15_000);

it("does not block creation when weights are missing, attaches deterministic labelkey affinity, and auto-triggers domestic modelscope download by default", async () => {
  localStorage.clear();
  const downloadRequests: Record<string, unknown>[] = [];
  const test = harness(false, (base) => async (path, init) => {
    if (path.startsWith("/oapis/model-store.modelsphere.dev/v1alpha1/api/v1/config")) {
      return Response.json({
        modelDirs: ["/mnt/disk0/models"],
        labelPrefix: "model.modelsphere.dev",
        downloaderEnabled: true,
      });
    }
    if (path.startsWith("/oapis/model-store.modelsphere.dev/v1alpha1/api/v1/model-files")) {
      if (init?.method === "POST") {
        downloadRequests.push(JSON.parse(String(init.body)));
        return Response.json({ key: "Qwen-Qwen3-8B-auto", status: "queued" }, { status: 201 });
      }
      return Response.json({ items: [] });
    }
    return base(path, init);
  });

  await mount(test);
  await configure();
  await click("运行与资源");
  await input("模型权重目录", "/mnt/disk0/models/Qwen/Qwen3-8B");
  await review();
  expect(container.textContent).toContain("模型权重尚未在目标 GPU 节点全部就绪（不阻塞创建）");
  expect(container.textContent).toContain("创建时自动下载模型到目标节点");
  expect(button("创建模型服务").disabled).toBe(false);

  await click("创建模型服务");
  await ready(() => expect(test.completed).toHaveBeenCalledOnce());

  // Auto-download triggered with domestic ModelScope source by default.
  expect(downloadRequests).toHaveLength(1);
  expect(downloadRequests[0]).toMatchObject({
    source: "modelscope",
    repo: "Qwen/Qwen3-8B",
    targetDir: "/mnt/disk0/models",
    targetSubdir: "Qwen/Qwen3-8B",
  });
  expect(Array.isArray(downloadRequests[0].nodes) && (downloadRequests[0].nodes as string[]).length).toBe(1);

  // Pod carries deterministic model-store ready nodeAffinity so it stays Pending until download finishes.
  const plan = Object.values(test.state().releases)[0].plan;
  expect(requiredNodeExpressions(planValues(plan)).some((expr) =>
    expr.key.startsWith("model.modelsphere.dev/Qwen-Qwen3-8B-") &&
    expr.operator === "In" &&
    expr.values?.length === 1 &&
    expr.values[0] === "ready",
  )).toBe(true);
}, 15_000);

it("guards duplicate submit while auto-download is pending and honors pinned-node constraints for download targets", async () => {
  localStorage.clear();
  const downloadRequests: Record<string, unknown>[] = [];
  let releaseDownload!: () => void;
  const downloadGate = new Promise<void>((resolve) => {
    releaseDownload = resolve;
  });

  const test = harness(false, (base) => async (path, init) => {
    if (path.endsWith("/nodes")) {
      const response = await base(path, init);
      const payload = await response.json();
      // Give gpu-h800-1 more free GPUs than pinned gpu-h800-0 so an unpinned sort would pick gpu-h800-1.
      payload.nodes = payload.nodes.map((node: { GPUProduct: string; gpusFree?: number }, index: number) => ({
        ...node,
        gpusFree: index === 0 ? 4 : index === 1 ? 8 : node.gpusFree,
      }));
      return Response.json(payload);
    }
    if (path.startsWith("/oapis/model-store.modelsphere.dev/v1alpha1/api/v1/config")) {
      return Response.json({
        modelDirs: ["/mnt/disk0/models"],
        labelPrefix: "model.modelsphere.dev",
        downloaderEnabled: true,
      });
    }
    if (path.startsWith("/oapis/model-store.modelsphere.dev/v1alpha1/api/v1/model-files")) {
      if (init?.method === "POST") {
        downloadRequests.push(JSON.parse(String(init.body)));
        await downloadGate;
        return Response.json({ key: "Qwen-Qwen3-8B-pinned", status: "queued" }, { status: 201 });
      }
      return Response.json({ items: [] });
    }
    return base(path, init);
  });

  await mount(test, {
    catalog: "models",
    model: "qwen3-8b",
    variant: "sglang-tp2-h800",
    localPath: "/mnt/disk0/models/Qwen/Qwen3-8B",
    node: "gpu-h800-0",
  });
  await configure();
  await review();

  // First click starts slow download and immediately switches the submit button to disabled "正在处理…".
  await click("创建模型服务");
  await ready(() => expect(downloadRequests).toHaveLength(1));
  expect(button("正在处理…").disabled).toBe(true);
  // Attempting a second programmatic form submit while download is pending must be ignored.
  await act(() => {
    container.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(downloadRequests).toHaveLength(1);
  // Pinned node gpu-h800-0 must be the sole download target despite gpu-h800-1 having more free GPUs.
  expect(downloadRequests[0].nodes).toEqual(["gpu-h800-0"]);

  releaseDownload();
  await ready(() => expect(test.completed).toHaveBeenCalledOnce());
}, 15_000);

it("matches GPUResource as well as GPUProduct when selecting download nodes", async () => {
  localStorage.clear();
  const downloadRequests: Record<string, unknown>[] = [];
  const test = harness(false, (base) => async (path, init) => {
    if (path.endsWith("/nodes")) {
      const response = await base(path, init);
      const payload = await response.json();
      payload.nodes = [
        { GPUProduct: "H800", GPUResource: "nvidia.com/gpu", GPUs: 8, gpusFree: 4, Ready: true, Schedulable: true },
        { GPUProduct: "H800", GPUResource: "nvidia.com/gpu.shared", GPUs: 8, gpusFree: 8, Ready: true, Schedulable: true },
        ...payload.nodes.filter((node: { GPUProduct: string }) => node.GPUProduct !== "H800"),
      ];
      return Response.json(payload);
    }
    if (path.startsWith("/oapis/model-store.modelsphere.dev/v1alpha1/api/v1/config")) {
      return Response.json({
        modelDirs: ["/mnt/disk0/models"],
        labelPrefix: "model.modelsphere.dev",
        downloaderEnabled: true,
      });
    }
    if (path.startsWith("/oapis/model-store.modelsphere.dev/v1alpha1/api/v1/model-files")) {
      if (init?.method === "POST") {
        downloadRequests.push(JSON.parse(String(init.body)));
        return Response.json({ key: "Qwen-Qwen3-8B-res", status: "queued" }, { status: 201 });
      }
      return Response.json({ items: [] });
    }
    return base(path, init);
  });

  await mount(test, {
    catalog: "models",
    model: "qwen3-8b",
    variant: "sglang-tp2-h800",
    localPath: "/mnt/disk0/models/Qwen/Qwen3-8B",
  });
  await configure();
  await review();

  await click("创建模型服务");
  await ready(() => expect(test.completed).toHaveBeenCalledOnce());
  expect(downloadRequests).toHaveLength(1);
  // gpu-h800-1 has more free GPUs (8 vs 4) but exposes nvidia.com/gpu.shared instead of nvidia.com/gpu.
  expect(downloadRequests[0].nodes).toEqual(["gpu-h800-0"]);
}, 15_000);

it("uses ConfirmDialog instead of window.confirm when leaving after edits and hides draft-member placeholder", async () => {
  const originalConfirm = window.confirm;
  const nativeConfirm = vi.fn(() => {
    throw new Error("window.confirm must not be called");
  });
  window.confirm = nativeConfirm;
  try {
    const test = harness(false);
    await mount(test);
    await configure();
    // Step 2 operations tab must not leak the internal "draft-member" placeholder.
    const opsTab = [...container.querySelectorAll("button")].find((btn) => btn.textContent?.includes("运维") || btn.textContent?.includes("访问"));
    if (opsTab) {
      await act(() => opsTab.click());
      expect(container.innerHTML).not.toContain('placeholder="draft-member"');
    }
    await review();
    await input("服务名称", "custom-edited-name");
    await click("返回模型服务");
    expect(nativeConfirm).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("确认离开创建向导");
    expect(test.back).not.toHaveBeenCalled();
    const confirmLeave = [...document.body.querySelectorAll("button")].find((btn) => btn.textContent?.trim() === "放弃并返回")!;
    expect(confirmLeave).toBeTruthy();
    await act(() => confirmLeave.click());
    expect(test.back).toHaveBeenCalledTimes(1);
  } finally {
    window.confirm = originalConfirm;
  }
}, 15_000);

it("shows the initial form values in custom YAML without copying chart defaults or persisting form fields as edits", async () => {
  const test = harness();
  await mount(test);
  await configure();
  expect(field("固定副本数")?.value).toBe("1");
  await click("编辑 YAML");
  const initial = field("自定义配置")!.value;
  expect(parseValues(initial)).toMatchObject({
    replicaCount: 1,
    scaler: { enabled: false },
    serviceMonitor: { enabled: false },
    modelRoute: { enabled: true },
    model: { localPath: "/models/qwen3-8b" },
  });
  expect(initial).not.toContain("imagePullSecrets");
  expect(initial).not.toContain("draft-member");
  const finalLines = container.querySelectorAll('section[aria-label="最终配置"] pre > div > span:last-child');
  const final = parseValues([...finalLines].map(line => line.textContent).join("\n"));
  expect(final).toMatchObject(parseValues(initial));
  expect(final).toHaveProperty("imagePullSecrets");
  await input("自定义配置", initial.replace("replicaCount: 1", "replicaCount: 2") + "extraFlag: true\n");
  await click("编辑 YAML");
  expect(field("固定副本数")?.value).toBe("2");
  await input("固定副本数", "1");
  await click("编辑 YAML");
  expect(parseValues(field("自定义配置")!.value)).toEqual({ ...parseValues(initial), extraFlag: true });
  await review();
  const request = test.calls.filter(call => call.path.endsWith("/plans")).at(-1)?.body;
  expect(request?.overrides).toMatchObject({ replicaCount: 1, scaler: { enabled: false } });
  const edits = parseValues(String(request?.editsYAML));
  expect(edits.extraFlag).toBe(true);
  expect(edits).not.toHaveProperty("replicaCount");
  expect(edits).not.toHaveProperty("scaler");
  expect(edits).not.toHaveProperty("serviceMonitor");
});

it("loads chart defaults on step two and round-trips form values without persisting them as manual overrides", async () => {
  const endpoint = "/api/deploy/v2/compose?dryRun=true&dumpHelmValues=true";
  const test = harness(false, base => async (path, init) => path === endpoint
    ? Response.json({ helmValues: { defaults: "# from chart\nhangWatcher:\n  threshold: 45\n", overrides: "chartOverlay: from-site\n" } })
    : base(path, init));
  await mount(test);
  await configure();
  const requests = () => test.calls.filter(call => call.path === endpoint);
  await ready(() => expect(requests()).toHaveLength(1));
  expect(requests()[0]).toMatchObject({ method: "POST", body: { model: "qwen3-8b", variant: "vllm-tp1-a100" } });
  await input("固定副本数", "2");
  await click("运行与资源");
  await input("模型权重目录", "/weights/custom");
  const yamlMode = control('[role="switch"]', "编辑 YAML");
  expect(yamlMode.closest(".fleet-member-toolbar")).not.toBeNull();
  expect(yamlMode.getAttribute("aria-checked")).toBe("false");
  expect(container.querySelector('button[aria-label="编辑 YAML"]')).toBeNull();
  expect(field("自定义配置")).toBeUndefined();
  await click("编辑 YAML");
  expect(yamlMode.getAttribute("aria-checked")).toBe("true");
  expect(field("自定义配置")?.readOnly).toBe(false);
  const pane = (name: string) => container.querySelector(`section[aria-label="${name}"]`)?.textContent;
  expect(pane("默认配置")).toContain("# from chart");
  expect(pane("最终配置")).toContain("from-site");
  expect(pane("默认配置")).toContain("只读");
  expect(pane("自定义配置")).toContain("可编辑");
  expect(pane("最终配置")).toContain("只读");
  expect(field("自定义配置")?.value).toContain("replicaCount: 2");
  expect(field("自定义配置")?.value).toContain("localPath: /weights/custom");
  expect(field("自定义配置")?.value).not.toContain("hangWatcher");
  await input("自定义配置", "replicaCount: 3\nmodel:\n  localPath: /weights/new\nserviceMonitor:\n  enabled: true\nhangWatcher:\n  threshold: 90\n");
  await click("编辑 YAML");
  expect(yamlMode.getAttribute("aria-checked")).toBe("false");
  expect(field("模型权重目录")?.value).toBe("/weights/new");
  await click("基础配置");
  expect(field("固定副本数")?.value).toBe("3");
  await input("固定副本数", "2");
  await click("编辑 YAML");
  expect(field("自定义配置")?.value).toContain("replicaCount: 2");
  expect(field("自定义配置")?.value).toContain("threshold: 90");
  expect(requests()).toHaveLength(1);
  await click("编辑 YAML");
  await review();
  const request = test.calls.filter(call => call.path.endsWith("/plans")).at(-1)?.body;
  expect(request?.overrides).toMatchObject({ replicaCount: 2, serviceMonitor: { enabled: true } });
  expect(request?.editsYAML).toContain("threshold: 90");
  expect(request?.editsYAML).not.toContain("serviceMonitor");
  expect(request?.editsYAML).not.toContain("replicaCount");
});

it("keeps the form usable when Helm defaults fail and restores the baseline when YAML keys are removed", async () => {
  let attempts = 0;
  const test = harness(false, base => async (path, init) => {
    if (path.includes("/v2/compose?") && ++attempts === 1)
      return Response.json({ error: "chart unavailable" }, { status: 502 });
    return base(path, init);
  });
  await mount(test);
  await configure();
  await act(async () => scalingSwitch().click());
  await input("最多副本", "3");
  await click("编辑 YAML");
  await ready(() => expect(container.textContent).toContain("chart unavailable"));
  expect(field("自定义配置")?.value).toContain("maximumDeployment");
  await click("加载 chart values");
  await ready(() => expect(container.querySelector('section[aria-label="默认配置"]')?.textContent).toContain("serviceMonitor"));
  expect(attempts).toBe(2);
  await input("自定义配置", field("自定义配置")!.value.replace("value: 3", "value: 2"));
  await click("编辑 YAML");
  expect(field("最多副本")?.value).toBe("2");
  await click("编辑 YAML");
  await input("自定义配置", "");
  await click("编辑 YAML");
  expect(field("固定副本数")?.value).toBe("1");
  expect(scalingSwitch().getAttribute("aria-checked")).toBe("false");
  await click("编辑 YAML");
  expect(parseValues(field("自定义配置")!.value)).toMatchObject({ replicaCount: 1, scaler: { enabled: false } });
});

it("keeps replica changes visible in custom YAML after returning to step two", async () => {
  const test = harness();
  await mount(test);
  await configure();
  await input("固定副本数", "2");
  await click("上一步");
  await configure();
  expect(field("固定副本数")?.value).toBe("2");
  await click("编辑 YAML");
  expect(field("自定义配置")?.value).toContain("replicaCount: 2");
});

it("replaces default arrays verbatim in the YAML preview and Swiss request", async () => {
  const defaults = [
    "engine:", "  flags: [--base, --shared, --base]",
    "  env:", "    - name: MODE", "      value: old-mode", "    - name: KEEP", "      value: keep-mode",
    "tolerations:", "  - key: inherited", "    operator: Exists",
    "untouched: [left, left]",
  ].join("\n");
  const test = harness(false, base => async (path, init) => path.includes("/v2/compose?")
    ? Response.json({ helmValues: { defaults, overrides: "untouched: [from-site]\n" } })
    : base(path, init));
  await mount(test);
  await configure();
  await click("编辑 YAML");
  const text = [
    "engine:", "  flags: [--shared, --mine, --mine]",
    "  env:", "    - name: MODE", "      value: new-mode", "    - name: ADD", "      value: add-mode",
    "tolerations:", "  - key: custom", "    operator: Exists",
    "  - operator: Exists", "    key: inherited",
  ].join("\n");
  await input("自定义配置", text);
  const preview = () => container.querySelector('section[aria-label="最终配置"]')?.textContent ?? "";
  await ready(() => expect(preview()).toContain("--mine"));
  expect(preview().match(/--base|--shared|--mine/g)).toEqual(["--shared", "--mine", "--mine"]);
  expect(preview().match(/inherited|custom/g)).toEqual(["custom", "inherited"]);
  expect(preview().match(/(?:old|new|keep|add)-mode/g)).toEqual(["new-mode", "add-mode"]);
  expect(preview()).toContain("from-site");
  expect(field("自定义配置")?.value).toBe(text);
  await click("编辑 YAML");
  await click("编辑 YAML");
  expect(field("自定义配置")?.value).not.toContain("--base");
  expect(field("自定义配置")?.value).not.toContain("keep-mode");
  expect(preview().match(/--base|--shared|--mine/g)).toEqual(["--shared", "--mine", "--mine"]);
  await click("编辑 YAML");
  await review();
  const request = test.calls.filter(call => call.path.endsWith("/plans")).at(-1)?.body;
  const manual = parseValues(String(request?.editsYAML));
  expect(manual.engine).toEqual({
    flags: ["--shared", "--mine", "--mine"],
    env: [{ name: "MODE", value: "new-mode" }, { name: "ADD", value: "add-mode" }],
  });
  expect(manual).not.toHaveProperty("untouched");
  expect(manual).not.toHaveProperty("tolerations");
  expect(request?.overrides).toMatchObject({ tolerations: [
    { key: "custom", operator: "Exists" }, { key: "inherited", operator: "Exists" },
  ] });
});

it("keeps one copy icon in each YAML header and copies only that pane's visible YAML", async () => {
  const defaults = "# chart\nreplicaCount: 1\n";
  const test = harness(false, base => async (path, init) => path.includes("/v2/compose?")
    ? Response.json({ helmValues: { defaults, overrides: "" } })
    : base(path, init));
  await mount(test);
  await configure();
  await click("编辑 YAML");
  const draft = "# custom\nreplicaCount: 2\n\nextra: true\n";
  await input("自定义配置", draft);
  const workspace = container.querySelector(".ms-wizard-yaml-workspace")!;
  expect(workspace.textContent).not.toContain("复制自定义配置");
  const icons = workspace.querySelectorAll<HTMLButtonElement>('section [role="toolbar"] button');
  expect(icons).toHaveLength(3);
  for (const icon of icons) {
    expect(icon.querySelector("svg")).not.toBeNull();
    expect(icon.getAttribute("aria-label")).toBe(icons[0].getAttribute("aria-label"));
    expect(icon.closest(".ms-wizard-yaml-head")).not.toBeNull();
  }
  const clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  for (const icon of icons) await act(async () => icon.click());
  const preview = clipboard.mock.calls[2][0];
  expect(clipboard.mock.calls[0][0]).toBe(defaults);
  expect(clipboard.mock.calls[1][0]).toBe(draft);
  expect(preview).toContain("# chart\n");
  expect(parseValues(preview)).toMatchObject({ replicaCount: 2, serviceId: "draft-member", extra: true });
  for (const icon of [icons[0], icons[2]]) {
    await act(() => icon.closest("section")!.querySelector<HTMLElement>('[role="switch"]')!.click());
    await act(async () => icon.click());
  }
  expect(clipboard.mock.calls.slice(3).map(([yaml]) => yaml)).toEqual(["replicaCount: 1\n", preview.replace("# chart\n", "")]);
  expect(field("自定义配置")?.value).toBe(draft);
});

it("hides comments independently in the two read-only YAML panes and uses visible lines for navigation and copy", async () => {
  const defaults = "# chart\nengine:\n  # listener\n  port: 20 # default port\n";
  const test = harness(false, base => async (path, init) => path.includes("/v2/compose?")
    ? Response.json({ helmValues: { defaults, overrides: "" } })
    : base(path, init));
  await mount(test);
  await configure();
  await click("编辑 YAML");
  const draft = "# keep me\nengine:\n  port: 30\n";
  await input("自定义配置", draft);
  const pane = (name: string) => container.querySelector<HTMLElement>(`section[aria-label="${name}"]`)!;
  const toggle = (name: string) => act(() => pane(name).querySelector<HTMLElement>('[role="switch"]')!.click());
  const left = pane("默认配置").querySelector("pre")!;
  const right = pane("最终配置").querySelector("pre")!;
  expect(pane("自定义配置").querySelector('[role="switch"]')).toBeNull();
  expect(left.textContent).toContain("# listener");
  expect(right.textContent).toContain("# listener");
  await toggle("默认配置");
  expect(left.textContent).not.toContain("#");
  expect(right.textContent).toContain("# listener");
  const rightPort = [...right.children].find(row => row.textContent?.includes("port: 30"))!;
  vi.spyOn(rightPort, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 60, 100, 20));
  left.children[1].lastElementChild!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  await ready(() => expect(right.scrollTop).toBe(60));
  await toggle("最终配置");
  await toggle("默认配置");
  expect(left.textContent).toContain("# default port");
  expect(right.textContent).not.toContain("#");
  const clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await act(async () => {
    right.children[1].lastElementChild!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(parseValues(clipboard.mock.calls[0][0])).toEqual({ engine: { port: 30 } });
  await toggle("最终配置");
  expect(right.textContent).toContain("# listener");
  expect(field("自定义配置")?.value).toBe(draft);
});

function mockYamlLayout() {
  const block = (name: string) => container.querySelector<HTMLPreElement>(`section[aria-label="${name}"] pre`)!;
  const left = block("默认配置");
  const right = block("最终配置");
  const editor = field("自定义配置") as HTMLTextAreaElement;
  const rows = block("自定义配置").firstElementChild!;
  // Simulate the line layout that happy-dom does not calculate.
  for (const pre of [left, right]) {
    [...pre.children].forEach((row, i) => {
      vi.spyOn(row, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, i * 20 - pre.scrollTop, 100, 20));
    });
  }
  [...rows.children].forEach((row, i) => Object.defineProperty(row, "offsetTop", { value: i * 20 }));
  const scrolls = () => [left.scrollTop, editor.scrollTop, right.scrollTop];
  return { left, editor, right, scrolls };
}

it("searches all visible YAML keys once and jumps only in panes containing the selected path", async () => {
  const defaults = "# chart\nsidecar:\n  port: 10\nengine:\n  # listener\n  port: 20\nchartOnly: true\n";
  const overrides = "chartOnly: null\nsiteOnly: true\n";
  const test = harness(false, base => async (path, init) => path.includes("/v2/compose?")
    ? Response.json({ helmValues: { defaults, overrides } })
    : base(path, init));
  await mount(test);
  await configure();
  await click("编辑 YAML");
  const draft = "# note\nengine:\n  port: 30\ndraftOnly: null\n";
  await input("自定义配置", draft);
  const workspace = container.querySelector(".ms-wizard-yaml-workspace")!;
  await act(() => workspace.querySelector<HTMLElement>('section[aria-label="默认配置"] [role="switch"]')!.click());
  const { editor, scrolls } = mockYamlLayout();
  const results = () => [...workspace.querySelectorAll<HTMLElement>('[role="option"]')];
  const pick = (path: string) => act(() => results().find(option => option.textContent === path)!.click());

  await input("搜索 key", "port");
  expect(results().map(option => option.textContent)).toEqual(["sidecar.port", "engine.port"]);
  await pick("engine.port");
  expect(scrolls()).toEqual([60, 40, 100]);
  expect(results()).toHaveLength(0);

  await input("搜索 key", "only");
  expect(results().map(option => option.textContent).sort()).toEqual(["chartOnly", "draftOnly", "siteOnly"]);
  await pick("chartOnly");
  expect(scrolls()).toEqual([80, 40, 100]);
  await input("搜索 key", "draftOnly");
  await pick("draftOnly");
  expect(scrolls()).toEqual([80, 60, 100]);
  await input("搜索 key", "siteOnly");
  await act(() => { field("搜索 key")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  expect(scrolls()).toEqual([80, 60, 120]);
  expect(editor.value).toBe(draft);
});

it("locates YAML on single click and copies the clicked pane's branch on double click", async () => {
  const defaults = [
    "sidecar:", "  port: 10", "engine:", "  port: 20", "  onlyHere: true",
    "env:", "  - name: A", "    value: one", "  - name: B", "    value: two",
  ].join("\n");
  const test = harness(false, base => async (path, init) => path.includes("/v2/compose?")
    ? Response.json({ helmValues: { defaults, overrides: "" } })
    : base(path, init));
  await mount(test);
  await configure();
  await click("编辑 YAML");
  const text = "# note\nengine:\n  port: 30\nenv:\n  - name: B\n    value: changed\nextra: true\n";
  await input("自定义配置", text);
  const { left, editor, right, scrolls } = mockYamlLayout();
  const clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const singleClick = (element: Element) => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    vi.advanceTimersByTime(300);
  };
  const doubleClick = (element: Element) => act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
    element.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 }));
    vi.advanceTimersByTime(300);
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    editor.scrollTop = 7;
    editor.setSelectionRange(text.indexOf("port"), text.indexOf("port"));
    singleClick(editor);
    expect(scrolls()).toEqual([60, 7, 60]); // engine.port, not sidecar.port
    singleClick(left.children[9].lastElementChild!); // env[name=B].value
    expect(scrolls()).toEqual([60, 100, 140]);
    expect(editor.selectionStart).toBe(text.indexOf("port"));
    singleClick(right.children[4].lastElementChild!); // onlyHere is absent from the draft
    expect(scrolls()).toEqual([80, 100, 140]);
    const extra = [...right.children].find(row => row.textContent?.includes("extra: true"));
    singleClick(extra!.lastElementChild!); // extra is absent from defaults
    expect(scrolls()).toEqual([80, 120, 140]);
    expect(clipboard).not.toHaveBeenCalled();

    await doubleClick(left.children[3].lastElementChild!);
    await doubleClick(editor);
    await doubleClick(right.children[7].lastElementChild!);
    editor.setSelectionRange(2, 2);
    await doubleClick(editor); // comment
    expect(clipboard.mock.calls.map(([yaml]) => parseValues(yaml))).toEqual([
      { engine: { port: 20 } },
      { engine: { port: 30 } },
      { env: [{ name: "B", value: "changed" }] },
    ]);
    expect(container.textContent).toContain("已复制字段值和父级结构");
    expect(scrolls()).toEqual([80, 120, 140]);
    expect(editor.value).toBe(text);
  } finally {
    vi.useRealTimers();
  }
});

it("accepts custom arrays even when chart defaults are unavailable", async () => {
  const test = harness(false, base => async (path, init) => path.includes("/v2/compose?")
    ? Response.json({ error: "chart unavailable" }, { status: 502 })
    : base(path, init));
  await mount(test);
  await configure();
  await click("编辑 YAML");
  await ready(() => expect(container.textContent).toContain("chart unavailable"));
  await input("自定义配置", "extraArgs: [--mine, --mine]");
  await ready(() => expect(button("下一步：检查并创建").disabled).toBe(false));
  await review();
  const request = test.calls.filter(call => call.path.endsWith("/plans")).at(-1)?.body;
  expect(parseValues(String(request?.editsYAML)).extraArgs).toEqual(["--mine", "--mine"]);
});

it("does not append default peers to a form-generated list when editing another YAML key", async () => {
  const defaults = "modelRoute:\n  nginx:\n    peers:\n      - use: chart-peer\n";
  const test = harness(false, base => async (path, init) => path.includes("/v2/compose?")
    ? Response.json({ helmValues: { defaults, overrides: "" } })
    : base(path, init));
  await mount(test);
  await configure();
  await click("访问与运行保障");
  await input("后端并发上限", "24");
  await click("编辑 YAML");
  const generated = field("自定义配置")!.value;
  expect(generated).toContain("maxConcurrency: 24");
  await input("自定义配置", generated + "extraArgs: [--custom]\n");
  const final = container.querySelector('section[aria-label="最终配置"]')!.textContent;
  expect(final).toContain("maxConcurrency");
  expect(final).not.toContain("chart-peer");
  await review();
  const request = test.calls.filter(call => call.path.endsWith("/plans")).at(-1)?.body;
  expect(request?.overrides).toMatchObject({ modelRoute: { nginx: { peers: [
    { use: "backend", maxConcurrency: 24 }, { use: "backend-svc" },
  ] } } });
});
