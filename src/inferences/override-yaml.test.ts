import { describe, expect, it } from "vitest";
import { computedYaml, fieldYaml, keyLines, mergeValues, overrideEdit, overridePaths, parseValues, readYaml, searchKeys, searchYamlFields, withoutYamlComments } from "./override-yaml";

const defaults = `# Engine replicas.
replicaCount: 1
image:
  # Registry and repository.
  repository: example.com/engine
  # Tag; the chart appVersion when empty.
  tag: chart
flags: ["--chart"]
probe:
  path: /health
  # Port the probe hits.
  port: 8000
`;

const overrides = `replicaCount: 2
image:
  tag: catalog
flags: ["--catalog"]
probe:
  port: null
extra:
  on: true
`;

describe("override YAML", () => {
  it("writes the overrides into the chart's values.yaml, its comments kept", () => {
    const computed = computedYaml(defaults, overrides);
    expect(computed).toContain("# Engine replicas.\nreplicaCount: 2\n");
    expect(computed).toContain("  # Tag; the chart appVersion when empty.\n  tag: catalog\n");
    expect(computed).toContain("  repository: example.com/engine\n");
    expect(computed).not.toContain("Port the probe hits");
    expect(parseValues(computed)).toEqual({
      replicaCount: 2, image: { repository: "example.com/engine", tag: "catalog" }, flags: ["--catalog"],
      probe: { path: "/health" }, extra: { on: true },
    });
    expect(computed.trimEnd().endsWith("extra:\n  on: true")).toBe(true);
  });

  it("replaces a map with a scalar and a scalar with a map, as helm does", () => {
    expect(parseValues(computedYaml("a:\n  b: 1\nc: 2\n", "a: off\nc:\n  d: 3\n"))).toEqual({ a: "off", c: { d: 3 } });
  });

  it("writes into a chart's flow {} or [] in block style, and leaves an untouched one alone", () => {
    const computed = computedYaml("affinity: {}\ntolerations: []\nflags: [a]\n", "affinity:\n  nodeAffinity:\n    terms:\n      - values: [x]\ntolerations:\n  - key: gpu\n");
    expect(computed).toBe("affinity:\n  nodeAffinity:\n    terms:\n      - values:\n          - x\ntolerations:\n  - key: gpu\nflags: [ a ]\n");
  });

  it("builds on a chart with no values", () => {
    expect(computedYaml("", "")).toBe("");
    expect(parseValues(computedYaml("", "a: 1\n"))).toEqual({ a: 1 });
  });

  it("keeps only what changed, merged into the overrides already there", () => {
    const base = parseValues(computedYaml(defaults, overrides));
    const final = structuredClone(base) as Record<string, any>;
    final.image.tag = "custom";
    final.flags = ["--new"];
    delete final.replicaCount;
    final.added = { on: true };
    const edit = overrideEdit(base, { probe: { port: null }, image: { pullPolicy: "Always" } }, final);
    expect(edit.edits).toEqual({
      probe: { port: null }, image: { pullPolicy: "Always", tag: "custom" },
      flags: ["--new"], replicaCount: null, added: { on: true },
    });
    expect(edit.changes).toBe(4);
  });

  it("changes nothing for a final it was not asked to change", () => {
    const base = parseValues(computedYaml(defaults, overrides));
    expect(overrideEdit(base, { a: 1 }, structuredClone(base))).toEqual({ edits: { a: 1 }, changes: 0 });
  });

  it("lists the overridden paths, and none for invalid YAML", () => {
    expect(overridePaths("")).toEqual([]);
    expect(overridePaths("a: 1\nb:\n  c: 2\n")).toEqual(["a", "b.c"]);
    expect(overridePaths("a: [")).toBeUndefined();
  });

  it("reads an empty document as no values", () => {
    expect(parseValues("")).toEqual({});
    expect(parseValues("# nothing\n")).toEqual({});
  });

  it.each(["[]", "a: [", "a: 1\na: 2", "a: 1\n---\nb: 2", "!!set { a: null }", "a: !!set { b: null }", "a: .nan", "a: .inf", "a: &loop { recursive: *loop }"])("rejects invalid or non-mapping YAML: %s", (text) => {
    expect(() => parseValues(text)).toThrow();
  });
});

describe("withoutYamlComments", () => {
  it("hides standalone and trailing comments while keeping hashes inside values", () => {
    const text = [
      "# head", "engine: # defaults", "  # note", "  tag: 'v1 # stable'  # version",
      '  flags: ["#debug", # flag', "    https://example.org/#part]", "  script: | # script",
      "    #!/bin/sh", "    echo hello # shell comment", "  enabled: true # end",
    ].join("\r\n");
    const shown = withoutYamlComments(text);
    expect(shown).toBe([
      "engine:", "  tag: 'v1 # stable'", '  flags: ["#debug",', "    https://example.org/#part]",
      "  script: |", "    #!/bin/sh", "    echo hello # shell comment", "  enabled: true",
    ].join("\n"));
    expect(parseValues(shown)).toEqual(parseValues(text));
  });

  it("preserves trailing newlines in multiline values adjacent to comment-only lines", () => {
    const text = "a: |+\n  hello\n# note\n\nb: >+\n  world\n\n# end";
    expect(parseValues(withoutYamlComments(text))).toEqual(parseValues(text));
    expect(withoutYamlComments("# nothing\n# else")).toBe("");
  });
});

describe("keyLines", () => {
  it("finds every key's line, list items by index", () => {
    expect(keyLines("# top\nimage:\n  tag: v1\nlist:\n  - name: a\n  - name: b\n")).toMatchObject([
      { path: "image", line: 1 }, { path: "image.tag", line: 2 }, { path: "list", line: 3 },
      { path: "list[0].name", line: 4 }, { path: "list[1].name", line: 5 },
    ]);
  });

  it("keeps the keys before a syntax error", () => {
    expect(keyLines("a: 1\nb: [\n").map((k) => k.path)).toContain("a");
  });

  it("distinguishes literal keys, nested keys and inline fields in reordered named lists", () => {
    const keys = keyLines("a.b: 1\na: {b: 2}\nenv: [{name: A, value: 1}, {name: B, value: 2}]");
    expect(keys[0].id).not.toBe(keys[2].id);
    expect(keys[2]).toMatchObject({ line: 1, column: 4 });
    const value = keyLines("env:\n  - name: B\n    value: 3").at(-1)!;
    expect(value.id).toBe(keys.at(-1)!.id);
    expect(value.id).not.toBe(keys.find(k => k.path === "env[0].value")!.id);
  });
});

describe("fieldYaml", () => {
  it("copies only the selected subtree with exact parent keys and scalar types", () => {
    const { values, keys } = readYaml('pod:\n  "a.b": {enabled: false, count: 0, tag: "01", unset: null}\n  extra: remove\nother: remove');
    const copy = (path: string) => parseValues(fieldYaml(values!, keys.find(k => k.path === path)!));
    expect(copy("pod.a.b")).toEqual({ pod: { "a.b": { enabled: false, count: 0, tag: "01", unset: null } } });
    expect(copy("pod.a.b.count")).toEqual({ pod: { "a.b": { count: 0 } } });
    expect(copy("pod.a.b.unset")).toEqual({ pod: { "a.b": { unset: null } } });
  });

  it("keeps the selected list entry and its named parents without copying unrelated fields", () => {
    const { values, keys } = readYaml([
      "containers:", "  - name: first", "  - name: second", "    image: omit",
      "    env:", "      - name: A", "      - name: B", "        value: |", "          one", "          two",
      "    ports:", "      - port: 80", "      - port: 443",
    ].join("\n"));
    const copy = (path: string) => parseValues(fieldYaml(values!, keys.find(k => k.path === path)!));
    expect(copy("containers[1].env[1].value")).toEqual({ containers: [{ name: "second", env: [{ name: "B", value: "one\ntwo\n" }] }] });
    expect(copy("containers[1].ports[1].port")).toEqual({ containers: [{ name: "second", ports: [{ port: 443 }] }] });
    expect(copy("containers[1].name")).toEqual({ containers: [{ name: "second" }] });
  });
});

describe("searchKeys", () => {
  const keys = keyLines("image:\n  tag: v1\nsidecar:\n  image:\n    tag: v2\ntagline: x\n");
  it("ranks a key named the query, then a path starting with it, then one containing it", () => {
    expect(searchKeys(keys, "Tag").map((k) => k.path)).toEqual(["image.tag", "sidecar.image.tag", "tagline"]);
    expect(searchKeys(keys, "image").map((k) => k.path)).toEqual(["image", "sidecar.image", "image.tag", "sidecar.image.tag"]);
    expect(searchKeys(keys, "  ")).toEqual([]);
  });
});

describe("searchYamlFields", () => {
  it("distinguishes literal keys and follows names across reordered lists, including searches by local index", () => {
    const panes = [
      keyLines("a.b: 1\nenv: [{name: A, value: 1}, {name: B, value: 2}]"),
      keyLines("a: {b: 2}\nenv: [{name: B, value: 3}]"),
    ];
    const paths = (query: string) => searchYamlFields(panes, query).map(hit => hit.path);
    expect(paths("a.b")).toEqual(['["a.b"]', "a.b"]);
    expect(paths("value")).toEqual(['env[name="A"].value', 'env[name="B"].value']);
    expect(paths("env[0].value")).toEqual(paths("value"));
    expect(paths("env[1].value")).toEqual(['env[name="B"].value']);
    expect(paths('env[name="B"].value')).toEqual(['env[name="B"].value']);
  });

  it("lists all matching paths once even when they exceed the single-pane result limit", () => {
    const keys = keyLines(Array.from({ length: 12 }, (_, i) => `setting${i}: true`).join("\n"));
    expect(searchYamlFields([keys, keys, keys], "setting").map(hit => hit.path)).toEqual(keys.map(key => key.path));
  });
});

describe("readYaml", () => {
  it("reads values and keys in one parse, and keeps the keys when the values fail", () => {
    expect(readYaml("a:\n  b: 1\n")).toMatchObject({ values: { a: { b: 1 } }, keys: [{ path: "a", line: 0 }, { path: "a.b", line: 1 }] });
    const dup = readYaml("a: 1\na: 2\n");
    expect(dup.values).toBeUndefined();
    expect(dup.error).toBeTruthy();
    expect(dup.keys.map((k) => k.path)).toEqual(["a", "a"]);
  });
});

describe("mergeValues", () => {
  it("lays the overrides over swissd's layers, keeping a null for helm", () => {
    const layers = parseValues("replicaCount: 2\nimage:\n  tag: catalog\nprobe:\n  port: 8000\n");
    expect(mergeValues(layers, { image: { pullPolicy: "Always" }, probe: { port: null }, flags: ["--x"] })).toEqual({
      replicaCount: 2, image: { tag: "catalog", pullPolicy: "Always" }, probe: { port: null }, flags: ["--x"],
    });
  });

  it("picks the whole modified env list into edits when edited in Final values", () => {
    const base = parseValues([
      "env:",
      "  - name: CAT_A",
      '    value: "1"',
      "  - name: CAT_B",
      '    value: "2"',
    ].join("\n"));
    const now = parseValues([
      "env:",
      "  - name: CAT_B",
      '    value: "20"',
      "  - name: EDIT_C",
      '    value: "3"',
    ].join("\n"));
    expect(overrideEdit(base, {}, now)).toEqual({
      edits: {
        env: [
          { name: "CAT_B", value: "20" },
          { name: "EDIT_C", value: "3" },
        ],
      },
      changes: 1,
    });
  });
});

it("replaces lists as written, including empty lists and repeated names", () => {
  const defaults = { engine: { args: ["base"], env: [{ name: "KEEP" }], enabled: true } };
  const custom = { engine: { args: [], env: [{ name: "A", value: 1 }, { name: "A", value: 2 }] } };
  const expected = { engine: { ...custom.engine, enabled: true } };
  expect(mergeValues(defaults, custom)).toEqual(expected);
  expect(parseValues(computedYaml(JSON.stringify(defaults), JSON.stringify(custom)))).toEqual(expected);
});
