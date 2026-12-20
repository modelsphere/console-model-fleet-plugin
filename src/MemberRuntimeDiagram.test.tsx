// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { Window } from "happy-dom";
import { expect, it, vi } from "vitest";
import { MemberRuntimeDiagram } from "./MemberRuntimeDiagram";

const props = {
  values: {
    modelRoute: { enabled: true, nginx: { route: "my-model" } },
    model: { localPath: `/models/${"long-model-path".repeat(12)}` },
    cache: { enabled: true, hostPath: "/compile-cache" },
    scaler: { enabled: true },
    sloRequirement: { enabled: true },
  },
  engine: "vLLM", chart: "vllm-runtime", product: "NVIDIA H100", cards: "8", replicas: "2",
};

it.each([[390, 1, "none"], [900, 2, "none"], [1440, 4, "block"]] as const)(
  "lays out the topology at %i px using module styles alone",
  (width, columns, connectorDisplay) => {
    // The deployed stylesheet only emits namespaced Tailwind utilities. Do not
    // load host utilities here: diagram layout must survive their absence.
    const viewport = new Window({ width });
    const style = viewport.document.createElement("style");
    style.textContent = readFileSync("src/creation.css", "utf8");
    viewport.document.head.append(style);
    viewport.document.body.innerHTML = renderToStaticMarkup(<MemberRuntimeDiagram {...props} onNavigate={() => {}} />);
    const grid = viewport.document.querySelector(".fleet-runtime-grid")!;
    expect(viewport.getComputedStyle(grid).display).toBe("grid");
    expect(viewport.getComputedStyle(grid).gridTemplateColumns).toBe(columns === 1 ? "minmax(0, 1fr)" : `repeat(${columns}, minmax(0, 1fr))`);
    const connectors = [...grid.querySelectorAll(".fleet-runtime-connector")];
    expect(connectors).toHaveLength(5);
    for (const connector of connectors) {
      expect(connector.getAttribute("aria-hidden")).toBe("true");
      expect(viewport.getComputedStyle(connector).display).toBe(connectorDisplay);
      expect(viewport.getComputedStyle(connector).pointerEvents).toBe("none");
    }
    expect(grid.querySelector("svg")).toBeNull();
    if (columns === 4) {
      const cards = grid.querySelectorAll("button");
      expect(viewport.getComputedStyle(cards[4]).gridColumn).toBe("2");
      expect(viewport.getComputedStyle(cards[5]).gridColumn).toBe("3 / span 2");
      expect([...cards].map(card => [...card.querySelectorAll(".fleet-runtime-connector")].map(connector => connector.getAttribute("data-direction"))))
        .toEqual([["right"], ["right", "down"], ["right", "down"], [], [], []]);
    }
    viewport.happyDOM.abort();
  },
);

it("preserves all six navigation targets and live parameter summaries", async () => {
  const onNavigate = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(() => root.render(<MemberRuntimeDiagram {...props} onNavigate={onNavigate} />));
  for (const card of container.querySelectorAll("button")) await act(() => card.click());
  expect(onNavigate.mock.calls.map(([step]) => step)).toEqual(["operations", "operations", "runtime", "cache", "scale", "runtime"]);
  expect(container.textContent).toContain("my-model");
  expect(container.textContent).toContain("8 卡 / 2 实例");
  expect(container.textContent).toContain("自动扩缩容 · 2 副本 · SLO 要求已启用");
  expect(container.textContent).toContain(props.values.model.localPath);
  expect(container.textContent).toContain("编译缓存 /compile-cache");
  await act(() => root.unmount());
  container.remove();
});
