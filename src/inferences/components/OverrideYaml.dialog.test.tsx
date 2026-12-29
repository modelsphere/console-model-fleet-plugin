// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { setLocale } from "../test-support/i18n";
import { OverrideYaml, OverrideYamlButton } from "./OverrideYaml";
import { YamlTextarea } from "./YamlTextarea";

it("keeps the YAML highlight aligned at the end of both axes without a second scrolling layer", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const onChange = vi.fn();
  const value = Array.from({ length: 100 }, (_, i) => `key${i}: ${"x".repeat(80)}\n`).join("");
  try {
    await act(async () => root.render(<YamlTextarea lineNumbers value={value} onChange={onChange} />));
    const ta = container.querySelector("textarea")!;
    const pre = container.querySelector("pre")!;
    const lines = pre.firstElementChild as HTMLElement;
    const numbers = container.querySelector<HTMLElement>(".ms-yaml-line-numbers > div")!;
    expect(numbers.textContent?.split("\n").at(-1)).toBe("101");
    expect(ta.value).toBe(value);
    expect(ta.style.color).toBe("transparent");
    expect(ta.style.padding).toBe(lines.style.padding);
    expect(lines.children.length).toBe(101);
    for (const top of [100, 1727, 1727, 1727, 8]) {
      ta.scrollTop = top;
      ta.scrollLeft = 37;
      ta.dispatchEvent(new Event("scroll"));
      expect(lines.style.transform).toBe(`translate(-37px, -${top}px)`);
      expect(numbers.style.transform).toBe(`translateY(-${top}px)`);
      expect([pre.scrollLeft, pre.scrollTop]).toEqual([0, 0]);
      expect(ta.scrollTop).toBe(top);
    }
    ta.scrollLeft = ta.scrollTop = 0;
    await act(async () => root.render(<YamlTextarea lineNumbers value="short: true" onChange={onChange} />));
    expect(numbers.textContent).toBe("1");
    expect(numbers.style.transform).toBe("translateY(0px)");
    expect(lines.style.transform).toBe("translate(0px, 0px)");
    expect(onChange).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps the field summary read-only and opens the editor directly from Edit YAML", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  setLocale("zh-CN");
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const onChange = vi.fn();
  const source = {
    data: { defaults: "replicas: 1", overrides: "replicas: 2" },
    loading: false,
    load: async () => undefined,
  };
  const click = async (label: string) => {
    const button = [...document.querySelectorAll("button")].find(b => b.textContent?.trim() === label);
    expect(button, label).toBeDefined();
    await act(async () => button!.click());
  };
  try {
    await act(async () => root.render(<OverrideYaml value="" source={source} onChange={onChange} />));
    const view = () => act(async () => container.querySelector("input")!.click());
    const editor = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="edit.yaml"]');
    await view();
    const final = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="最终 values"]');
    expect(final()?.readOnly).toBe(true);
    expect(final()?.value).toContain("replicas: 2");
    expect(document.querySelector('textarea[aria-label="edit.yaml"]')).toBeNull();
    await click("编辑 YAML");
    expect(editor()?.readOnly).toBe(false);
    await click("取消");
    await view();
    expect(final()?.readOnly).toBe(true);
    await click("关闭");
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="编辑 YAML"]')!.click());
    expect(editor()?.readOnly).toBe(false);
    await click("取消");
    await act(async () => root.render(<OverrideYamlButton value="" source={source} onChange={onChange} />));
    await click("编辑 YAML");
    expect(editor()?.readOnly).toBe(false);
    expect(document.body.textContent).not.toContain("高级编辑");
    await click("取消");
    expect(onChange).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("sizes the Edit YAML dialog and resize handle using module styles without host arbitrary utilities", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  setLocale("zh-CN");
  // Simulate Console's shipped stylesheet: host DialogContent defaults exist in
  // @layer utilities, while plugin-only unprefixed arbitrary utilities do not.
  const hostStyle = document.createElement("style");
  hostStyle.textContent = `
    @layer utilities {
      .flex { display: flex; }
      .flex-col { flex-direction: column; }
      .grid { display: grid; }
      .w-full { width: 100%; }
      .max-w-\\[calc\\(100\\%-2rem\\)\\] { max-width: calc(100% - 2rem); }
      .sm\\:max-w-sm { max-width: 24rem; }
    }
  `;
  const pluginStyle = document.createElement("style");
  pluginStyle.textContent = readFileSync("src/creation.css", "utf8");
  document.head.append(hostStyle, pluginStyle);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const source = {
    data: { defaults: "replicas: 1\n", overrides: "replicas: 2\n" },
    loading: false,
    load: async () => ({ defaults: "replicas: 1\n", overrides: "replicas: 2\n" }),
  };
  try {
    await act(async () => root.render(<OverrideYamlButton value="" source={source} onChange={() => {}} />));
    const trigger = [...document.querySelectorAll("button")].find(b => b.textContent?.trim() === "编辑 YAML");
    expect(trigger).toBeDefined();
    await act(async () => trigger!.click());

    const dialog = document.querySelector<HTMLElement>('[data-slot="dialog-content"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.classList.contains("fleet-override-yaml-dialog")).toBe(true);
    const dialogStyle = window.getComputedStyle(dialog);
    expect(dialogStyle.display).toBe("flex");
    expect(dialogStyle.flexDirection).toBe("column");
    expect(parseFloat(dialogStyle.height)).toBeCloseTo(window.innerHeight * 0.85, 1);
    expect(dialogStyle.maxHeight).toBe(`calc(${window.innerHeight}px - 32px)`);
    expect(dialogStyle.maxWidth).toBe(`calc(${window.innerWidth}px - 32px)`);
    // happy-dom drops CSS min() values from computedStyle; assert the declaration directly.
    expect(pluginStyle.textContent).toMatch(/\.fleet-override-yaml-dialog\s*\{[^}]*width:\s*min\(92vw,\s*80rem\);/);

    const handle = dialog.querySelector<HTMLElement>(".fleet-override-yaml-resize");
    expect(handle).not.toBeNull();
    const handleStyle = window.getComputedStyle(handle!);
    expect(handleStyle.position).toBe("absolute");
    expect(handleStyle.right).toBe("2px");
    expect(handleStyle.bottom).toBe("2px");
    expect(handleStyle.cursor).toBe("se-resize");
    expect(handleStyle.touchAction).toBe("none");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    hostStyle.remove();
    pluginStyle.remove();
  }
});
