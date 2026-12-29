import { useMemo, useRef, useState } from "react";
import { InputGroup, InputGroupAddon, InputGroupInput, cn } from "@modelsphere/ui";
import { Search } from "lucide-react";
import { useT } from "@inferences/i18n";

// A single document can show a line number. A shared result has a different
// line in each pane, so only the path is shown.
export function KeySearch<T extends { path: string; line?: number }>({ search, onJump }: {
  search: (query: string) => T[];
  onJump: (key: T) => void;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const hits = useMemo(() => open && query.trim() ? search(query) : [], [open, search, query]);
  const jump = (key?: T) => {
    if (!key) return;
    setOpen(false);
    onJump(key);
  };
  return (
    <div className="relative">
      <InputGroup>
        <InputGroupAddon>
          <Search />
        </InputGroupAddon>
        <InputGroupInput
          value={query}
          placeholder={t("deploy.overrides.search")}
          aria-label={t("deploy.overrides.search")}
          role="combobox"
          aria-expanded={open}
          onChange={(e) => (setQuery(e.target.value), setActive(0), setOpen(true))}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setOpen(true);
              const next = Math.max(0, Math.min(hits.length - 1, active + (e.key === "ArrowDown" ? 1 : -1)));
              setActive(next);
              list.current?.children[next]?.scrollIntoView({ block: "nearest" });
            } else if (e.key === "Enter") {
              e.preventDefault();
              jump(hits[active]);
            }
          }}
        />
      </InputGroup>
      {open && query.trim() && (
        <ul key={query} ref={list} role="listbox" className="absolute inset-x-0 top-full z-50 mt-1 fleet:max-h-64 overflow-auto rounded-md border bg-popover p-1 shadow-md">
          {hits.length ? (
            hits.map((key, i) => (
              <li
                key={`${key.path}@${key.line}`}
                role="option"
                aria-selected={i === active}
                className={cn("flex cursor-pointer items-baseline justify-between gap-3 rounded-sm px-2 py-1 font-code text-xs", i === active && "bg-accent fleet:text-accent-foreground")}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => jump(key)}
                onMouseMove={() => setActive(i)}
              >
                <span className="truncate" title={key.path}>{key.path}</span>
                {key.line !== undefined && <span className="shrink-0 text-muted-foreground">{key.line + 1}</span>}
              </li>
            ))
          ) : (
            <li className="px-2 py-1 text-xs text-muted-foreground">{t("deploy.overrides.noKey")}</li>
          )}
        </ul>
      )}
    </div>
  );
}
