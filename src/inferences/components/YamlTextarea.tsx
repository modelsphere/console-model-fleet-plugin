import { memo, useImperativeHandle, useLayoutEffect, useMemo, useRef, type CSSProperties } from "react";
import { cn, highlightLine } from "@modelsphere/ui";
import { flashYamlLine } from "./yamlNavigation";

// Keep both layers aligned even if the Console host did not generate the
// plugin's Tailwind utilities. A single missing padding rule offsets the caret.
const CODE: CSSProperties = {
  fontFamily: "var(--font-code, monospace)",
  fontSize: "var(--code-font-size, 13px)",
  lineHeight: "var(--code-line-height, 20px)",
  whiteSpace: "pre",
  boxSizing: "border-box",
  padding: "8px 12px",
};

export interface YamlTextareaHandle {
  // Selects a 0-based line and scrolls it a third of the way down.
  jumpTo: (line: number, select?: boolean) => void;
}

// Only the native textarea scrolls. Move the syntax layer by the exact same
// amount, without a second scroll range that could clamp at a different end.
export function YamlTextarea({ value, onChange, invalid, lineNumbers, className, ref, ...aria }: {
  value: string;
  onChange?: (value: string) => void;
  invalid?: boolean;
  lineNumbers?: boolean;
  className?: string;
  "aria-label"?: string;
  ref?: React.Ref<YamlTextareaHandle>;
}) {
  const lines = value.split("\n");
  const numbers = useMemo(() => lineNumbers
    ? Array.from({ length: lines.length }, (_, i) => i + 1).join("\n")
    : undefined, [lineNumbers, lines.length]);
  const numbersRef = useRef<HTMLDivElement>(null);
  const linesRef = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  function alignHighlight() {
    const ta = area.current;
    if (!ta || !linesRef.current) return;
    linesRef.current.style.transform = `translate(${-ta.scrollLeft}px, ${-ta.scrollTop}px)`;
    if (numbersRef.current) numbersRef.current.style.transform = `translateY(${-ta.scrollTop}px)`;
  }
  useLayoutEffect(alignHighlight, [value, lineNumbers]);
  useImperativeHandle(ref, () => ({
    jumpTo(line, select = true) {
      // The layer under the text has a row per line, so its offset is the line's.
      const ta = area.current;
      const row = linesRef.current?.children[line] as HTMLElement | undefined;
      if (!ta || !row) return;
      if (select) {
        const lines = ta.value.split("\n");
        const start = lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0);
        const text = lines[line] ?? "";
        ta.focus({ preventScroll: true });
        ta.setSelectionRange(start + text.length - text.trimStart().length, start + text.length);
      } else {
        flashYamlLine(row);
      }
      ta.scrollTop = Math.max(0, row.offsetTop - ta.clientHeight / 3);
      alignHighlight();
    },
  }), []);
  return (
    <div
      className={cn("relative flex overflow-hidden rounded-md border border-input font-code", invalid && "border-destructive", className)}
      style={{ background: "var(--code-bg)", color: "var(--code-fg)" }}
    >
      {lineNumbers && (
        <div
          aria-hidden
          className="ms-yaml-line-numbers shrink-0 select-none text-right"
          style={{
            ...CODE,
            padding: "8px 0 8px 12px",
            color: "var(--code-line-number)",
            overflow: "clip",
            // Keep long documents from expanding the editor's flex row.
            contain: "size",
            width: `calc(${String(lines.length).length}ch + 12px)`,
          }}
        >
          <div ref={numbersRef}>{numbers}</div>
        </div>
      )}
      <div className="relative min-w-0 flex-1">
        <pre aria-hidden className="pointer-events-none absolute inset-0 m-0 font-code" style={{ overflow: "clip" }}>
          <div ref={linesRef} style={{ ...CODE, width: "max-content", minWidth: "100%" }}>
            {lines.map((line, i) => (
              <Line key={i} text={line} />
            ))}
          </div>
        </pre>
        <textarea
          ref={area}
          {...aria}
          aria-invalid={invalid || undefined}
          value={value}
          readOnly={!onChange}
          onChange={(e) => onChange?.(e.target.value)}
          onScroll={alignHighlight}
          spellCheck={false}
          wrap="off"
          className="absolute inset-0 m-0 size-full resize-none overflow-auto font-code outline-none fleet:selection:bg-primary/25"
          style={{
            ...CODE,
            background: "transparent",
            color: "transparent",
            WebkitTextFillColor: "transparent",
            caretColor: "var(--code-fg)",
            overscrollBehavior: "none",
            overflowAnchor: "none",
          }}
        />
      </div>
    </div>
  );
}

// Memoised on its text, so a keystroke redraws only the line it changed. An
// empty line holds a zero-width space to keep its height.
const Line = memo(function Line({ text }: { text: string }) {
  return (
    <div>
      {highlightLine(text, "yaml")}
      {text === "" ? "\u200b" : null}
    </div>
  );
});
