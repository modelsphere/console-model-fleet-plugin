// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModuleProvider, type ConsoleModule } from "@inferences/test-support/module";
import { api, deployApi, type Plan } from "@swiss/lib/api";
import * as routeApi from "@inferences/api";
import { curate } from "@inferences/routeOptions";
import en from "@inferences/locales/en-US.json";
import zh from "@inferences/locales/zh-CN.json";
import { DeploySheet } from "./DeploySheet";

const testModule = {
  id: "inferences",
  basePath: "/inferences",
  pages: [],
} as unknown as ConsoleModule;

const samplePlan = {
  hash: "plan-hash-1",
  release: { name: "qwen3-8b", namespace: "models" },
  source: { model: "Qwen3-8B", version: "1.0.0", variant: "vllm-tp1", catalogName: "default", digest: "sha256:0123456789abcdef" },
  chart: { name: "vllm", version: "0.9.0" },
  engine: "vllm",
  profile: "site",
  layers: { catalog: {}, site: {}, form: {} },
  helmfile: "",
  values: {},
} as unknown as Plan;

let container: HTMLDivElement;
let root: Root;

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function findButton(labels: string[]): HTMLButtonElement {
  const button = [...document.querySelectorAll("button")].find((el) =>
    labels.some((label) => el.textContent?.includes(label)),
  );
  if (!button) throw new Error(`Button not found: ${labels.join(" / ")}`);
  return button;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  vi.spyOn(api, "cluster").mockResolvedValue({
    allowDeploy: true,
    namespace: "models",
    catalogs: [{ name: "default", schema: "v2" }],
  } as never);
  vi.spyOn(api, "nodes").mockResolvedValue({ nodes: [] } as never);
  vi.spyOn(api, "profile").mockResolvedValue({
    source: "console/swissd-profile",
    profile: { name: "site", model: { pathTemplate: "/models/{{name}}" }, route: { enabled: true, nginxService: "llm/openresty" } },
  } as never);
  vi.spyOn(api, "catalog").mockResolvedValue({
    name: "default",
    models: [{ name: "Qwen3-8B", defaultVariant: "vllm-tp1", source: { hf: "Qwen/Qwen3-8B" }, variants: [{ id: "vllm-tp1", engine: "vllm", version: "1.0.0", requires: { gpus: 1 } }] }],
  } as never);
  vi.spyOn(api, "history").mockResolvedValue({ revisions: [{ version: "1.0.0" }] } as never);
  vi.spyOn(api, "model").mockResolvedValue({
    schema: "v2",
    model: { name: "Qwen3-8B", displayName: "Qwen3-8B", source: { hf: "Qwen/Qwen3-8B" } },
    variant: { id: "vllm-tp1", engine: "vllm", chart: { name: "vllm", version: "0.9.0" }, requires: { gpus: 1 }, values: {} },
  } as never);
  vi.spyOn(deployApi, "helmValues").mockResolvedValue({ defaults: "image: vllm:latest\n", overrides: "{}\n" });
  vi.spyOn(routeApi, "readRouteOptions").mockResolvedValue(curate({ route: "default", directives: [], advanced: [] }));
});

afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

async function mountSheet(upgrade = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ModuleProvider module={testModule}>
            <DeploySheet target={upgrade ? { kind: "upgrade", namespace: samplePlan.release.namespace, release: samplePlan.release.name } : { kind: "deploy", model: "Qwen3-8B", catalog: "default" }} onClose={() => {}} />
          </ModuleProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(
    async () => {
      await act(async () => {
        await Promise.resolve();
      });
      expect(findButton([en.deploy.review.compose, zh.deploy.review.compose]).disabled).toBe(false);
    },
    { timeout: 8000 },
  );
}

describe("DeploySheet max_body_size", () => {
  it("blocks compose on invalid max_body_size and submits valid values in modelRoute.nginx.values", async () => {
    const planSpy = vi.spyOn(deployApi, "plan").mockResolvedValue(samplePlan);
    vi.spyOn(deployApi, "diff").mockResolvedValue({ planHash: samplePlan.hash, changed: true, output: "", revision: 0, exists: false });

    await mountSheet();

    const routingSection = findButton([en.deploy.sections.routing, zh.deploy.sections.routing]);
    await act(async () => routingSection.click());

    const input = await vi.waitFor(() => {
      const el = [...document.querySelectorAll<HTMLInputElement>("input")].find((node) =>
        [en.deploy.routeOptions.options.max_body_size.label, zh.deploy.routeOptions.options.max_body_size.label].includes(node.getAttribute("aria-label") ?? ""),
      );
      expect(el).toBeDefined();
      return el!;
    });

    const composeBtn = () => findButton([en.deploy.review.compose, zh.deploy.review.compose]);

    await act(async () => setInputValue(input, "10mb"));
    expect(composeBtn().disabled).toBe(true);
    expect([en.deploy.fields.bodySizeFormat, zh.deploy.fields.bodySizeFormat].some((msg) => document.body.textContent?.includes(msg))).toBe(true);

    await act(async () => setInputValue(input, "64m"));
    expect(composeBtn().disabled).toBe(false);

    await act(async () => composeBtn().click());
    await vi.waitFor(() => expect(planSpy).toHaveBeenCalledTimes(1));
    expect((planSpy.mock.calls[0][0].overrides?.modelRoute as { nginx?: { values?: Record<string, string> } })?.nginx?.values?.max_body_size).toBe("64m");
  }, 15_000);
});

// The diff's revision is swiss's lock, not the Helm revision status reports, so a value of
// its own is expected rather than a reason to refuse; only an unusable lock is.
it.each([
  [true, 4, "proposed", true],
  [true, 0, "proposed", false],
  [false, 3, "proposed", false],
  [true, 3, "wrong-plan", false],
  [true, 3, "proposed", true],
] as const)("gates upgrades on a usable lock and the proposed plan (exists=%s, revision=%s, hash=%s)", async (exists, revision, planHash, accepted) => {
  vi.spyOn(api, "releasePlan").mockResolvedValue(samplePlan);
  vi.spyOn(api, "status").mockResolvedValue({ exists: true, revision: 3, backend: "helm" } as never);
  vi.spyOn(api, "objects").mockResolvedValue({ objects: [] } as never);
  vi.spyOn(deployApi, "plan").mockResolvedValue({ ...samplePlan, hash: "proposed" });
  const diff = vi.spyOn(deployApi, "diff").mockResolvedValue({ planHash, changed: true, output: "", revision, exists });
  await mountSheet(true);
  await act(async () => findButton([en.deploy.review.compose, zh.deploy.review.compose]).click());
  await vi.waitFor(async () => {
    await act(async () => { await Promise.resolve(); });
    expect(diff).toHaveBeenCalled();
    const action = [...document.querySelectorAll("button")].find(button =>
      [en.deploy.review.apply, zh.deploy.review.apply].includes(button.textContent!.trim()));
    expect(action?.disabled).toBe(!accepted);
    expect([en.slo.stale, zh.slo.stale].some(msg => document.body.textContent?.includes(msg))).toBe(!accepted);
  });
});

// The sheet's status query has no refetch interval, and InferenceDetail stops polling status
// while the sheet is open, so its cached value stays the snapshot that seeded upgradeBase.
// Reading the move from that cache compares the frozen status with itself and never reports
// one; the dry run has to ask for the status it is about to compare.
it("reads the status again at dry run, so a release that moved under the open sheet is caught", async () => {
  let revision = 3;
  const statusSpy = vi.spyOn(api, "status")
    .mockImplementation(async () => ({ exists: true, revision, backend: "helm" }) as never);
  vi.spyOn(api, "releasePlan").mockResolvedValue(samplePlan);
  vi.spyOn(api, "objects").mockResolvedValue({ objects: [] } as never);
  vi.spyOn(deployApi, "plan").mockResolvedValue({ ...samplePlan, hash: "proposed" });
  const diff = vi.spyOn(deployApi, "diff")
    .mockResolvedValue({ planHash: "proposed", changed: true, output: "", revision: 9, exists: true });
  await mountSheet(true);
  // The release moves after the sheet froze its baseline. Nothing refetches the query.
  const seeded = statusSpy.mock.calls.length;
  revision = 5;
  await act(async () => findButton([en.deploy.review.compose, zh.deploy.review.compose]).click());
  await vi.waitFor(async () => {
    await act(async () => { await Promise.resolve(); });
    expect(diff).toHaveBeenCalled();
    expect(statusSpy.mock.calls.length).toBeGreaterThan(seeded);
    const action = [...document.querySelectorAll("button")].find(button =>
      [en.deploy.review.apply, zh.deploy.review.apply].includes(button.textContent!.trim()));
    expect(action?.disabled).toBe(true);
    expect([en.slo.stale, zh.slo.stale].some(msg => document.body.textContent?.includes(msg))).toBe(true);
  });
});
