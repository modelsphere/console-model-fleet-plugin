import { memo, useImperativeHandle, useLayoutEffect, useRef, type CSSProperties } from "react";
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
export function YamlTextarea({ value, onChange, invalid, className, ref, ...aria }: {
  value: string;
  onChange?: (value: string) => void;
  invalid?: boolean;
  className?: string;
  "aria-label"?: string;
  ref?: React.Ref<YamlTextareaHandle>;
}) {
  const linesRef = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  function alignHighlight() {
    const ta = area.current;
    if (!ta || !linesRef.current) return;
    linesRef.current.style.transform = `translate(${-ta.scrollLeft}px, ${-ta.scrollTop}px)`;
  }
  useLayoutEffect(alignHighlight, [value]);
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
      className={cn("relative overflow-hidden rounded-md border border-input font-code", invalid && "border-destructive", className)}
      style={{ background: "var(--code-bg)", color: "var(--code-fg)" }}
    >
      <pre aria-hidden className="pointer-events-none absolute inset-0 m-0 font-code" style={{ overflow: "clip" }}>
        <div ref={linesRef} style={{ ...CODE, width: "max-content", minWidth: "100%" }}>
          {value.split("\n").map((line, i) => (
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
        className="absolute inset-0 m-0 size-full resize-none overflow-auto font-code outline-none selection:bg-primary/25"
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
