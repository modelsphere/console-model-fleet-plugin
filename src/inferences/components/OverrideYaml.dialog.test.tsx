// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { setLocale } from "../test-support/i18n";
import { OverrideYamlButton } from "./OverrideYaml";

it("opens final values read-only and requires advanced editing on every open", async () => {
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
    await act(async () => root.render(<OverrideYamlButton value="" source={source} onChange={onChange} />));
    await click("编辑 YAML");
    const final = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="最终 values"]');
    expect(final()?.readOnly).toBe(true);
    expect(final()?.value).toContain("replicas: 2");
    expect(document.querySelector('textarea[aria-label="edit.yaml"]')).toBeNull();
    await click("高级编辑");
    expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="edit.yaml"]')?.readOnly).toBe(false);
    await click("取消");
    await click("编辑 YAML");
    expect(final()?.readOnly).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
