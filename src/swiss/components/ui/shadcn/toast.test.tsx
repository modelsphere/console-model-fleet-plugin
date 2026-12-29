// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider, useToast } from "./toast";

// A plugin only gets the utility classes the host's stylesheet emits, and an arbitrary value
// the host never uses itself is not among them -- `z-[60]` computed to `auto` in the console,
// which left every refusal message painted behind the shell header at z-index 45. The depth
// has to come from somewhere that does not depend on the host's CSS pipeline.
function Raise() {
  const toast = useToast();
  return <button onClick={() => toast.error("refused")}>raise</button>;
}

describe("toast viewport", () => {
  it("carries its own depth rather than relying on a utility class", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => { root.render(<ToastProvider><Raise /></ToastProvider>); });
    await act(async () => { host.querySelector("button")!.click(); });

    const text = [...document.body.querySelectorAll("*")].find(el => el.textContent === "refused");
    expect(text, "the message should be in the document").toBeTruthy();
    const viewport = text!.closest("div.fixed");
    expect(viewport, "the message should sit in a fixed viewport").toBeTruthy();
    expect(viewport!.getAttribute("style") ?? "").toMatch(/z-index:\s*\d+/);
    expect(Number((viewport as HTMLElement).style.zIndex)).toBeGreaterThan(45);

    await act(async () => { root.unmount(); });
    host.remove();
  });
});
