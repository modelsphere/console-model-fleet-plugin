import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

// Console shows the plugin's version from plugin.yaml, while publish.yml checks the release
// tag against Chart.yaml's appVersion. Nothing tied the two together, so plugin.yaml could --
// and did -- stay behind: a cluster running a newer chart reported the older version, which
// reads as "the upgrade did not take".
const chart = parse(readFileSync(new URL("../Chart.yaml", import.meta.url), "utf8"));
const plugin = parse(readFileSync(new URL("../plugin.yaml", import.meta.url), "utf8"));

test("plugin.yaml carries the chart's version", () => {
  assert.equal(plugin.version, chart.version, "plugin.yaml version must match Chart.yaml version");
  assert.equal(chart.appVersion, chart.version, "Chart.yaml appVersion must match its version");
});

test("the plugin's identity matches the chart it ships in", () => {
  assert.equal(plugin.name, "inference-fleets");
  assert.equal(chart.name, "console-inference-fleets");
});
