// The editor uses a transparent textarea. Its selection is in the original
// text, independent of the highlighted layer and the current scroll position.
export function yamlClickPosition(target: EventTarget) {
  if (target instanceof HTMLTextAreaElement) {
    const before = target.value.slice(0, target.selectionStart);
    return { line: before.split("\n").length - 1, column: before.length - before.lastIndexOf("\n") - 1 };
  }

  // CodeBlock has one row per line, with the line number before the code.
  if (!(target instanceof Element)) return;
  const row = target.closest("pre > div");
  const code = row?.lastElementChild;
  if (!row?.parentElement || !code?.contains(target)) return;
  const line = Array.from(row.parentElement.children).indexOf(row);
  const selection = row.ownerDocument.getSelection();
  if (!selection?.rangeCount) return { line };
  const range = selection.getRangeAt(0);
  if (!code.contains(range.startContainer)) return { line };
  // Several keys can share a line in a flow mapping.
  const prefix = range.cloneRange();
  prefix.setStart(code, 0);
  return { line, column: prefix.toString().length };
}

export function flashYamlLine(row: HTMLElement) {
  row.animate?.(
    [{ backgroundColor: "color-mix(in oklab, var(--primary) 25%, transparent)" }, { backgroundColor: "transparent" }],
    { duration: 1600, easing: "ease-out" },
  );
}

// Only move the pane's own scroll container. scrollIntoView would also move
// the wizard and, on small screens, the other two panes.
export function jumpInBlock(box: HTMLElement | null, line: number) {
  const pre = box?.querySelector("pre");
  const row = pre?.children[line] as HTMLElement | undefined;
  if (!pre || !row) return;
  pre.scrollTop += row.getBoundingClientRect().top - pre.getBoundingClientRect().top - pre.clientHeight / 3;
  flashYamlLine(row);
}
