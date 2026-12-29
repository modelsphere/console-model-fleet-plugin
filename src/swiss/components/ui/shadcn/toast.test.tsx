// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { ToastProvider, useToast, type Toaster } from "./toast";

it("stacks the toast viewport above Console topbar and Sheet overlays using module styles alone", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  // Only load the plugin stylesheet (without host unprefixed arbitrary utilities
  // like z-[60]): toast layering must survive their absence in production.
  const style = document.createElement("style");
  style.textContent = readFileSync("src/creation.css", "utf8");
  document.head.append(style);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  let api!: Toaster;
  function Probe() {
    api = useToast();
    return null;
  }
  try {
    await act(async () => root.render(<ToastProvider><Probe /></ToastProvider>));
    await act(async () => api.error("The composed plan differs outside the requested SLO change. Review it in Upgrade."));

    const alert = document.querySelector<HTMLElement>('[role="alert"]');
    expect(alert).not.toBeNull();
    const viewport = alert!.parentElement!;
    const vpStyle = window.getComputedStyle(viewport);
    expect(vpStyle.position).toBe("fixed");
    expect(vpStyle.top).toBe("16px");
    expect(vpStyle.pointerEvents).toBe("none");
    expect(Number(vpStyle.zIndex)).toBeGreaterThanOrEqual(60);

    expect(alert!.classList.contains("fleet:border-destructive/30")).toBe(true);
    const dismiss = alert!.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]');
    expect(dismiss).not.toBeNull();
    expect(dismiss!.classList.contains("fleet:-m-1")).toBe(true);

    await act(async () => dismiss!.click());
    expect(document.querySelector('[role="alert"]')).toBeNull();

    await act(async () => api.success("Saved"));
    const status = document.querySelector<HTMLElement>('[role="status"]');
    expect(status?.classList.contains("fleet:border-success/30")).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    style.remove();
  }
});
