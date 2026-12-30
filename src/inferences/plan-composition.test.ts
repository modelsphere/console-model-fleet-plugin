import { describe, expect, it } from "vitest";
import type { DiffResult, Plan, ReleaseStatus } from "@swiss/lib/api";
import { matchesUpgradeDiff, releaseMoved } from "./plan-composition";

const plan = { hash: "h" } as Plan;
const diff = (over: Partial<DiffResult> = {}): DiffResult =>
  ({ planHash: "h", changed: true, exists: true, revision: 7, output: "", ...over });
const status = (over: Partial<ReleaseStatus> = {}) =>
  ({ revision: 3, ...over }) as Pick<ReleaseStatus, "revision" | "uid">;

describe("matchesUpgradeDiff", () => {
  it("accepts a lock that does not match the Helm revision the status reports", () => {
    // Swiss's lock tracks the LLMService generation. An apply that rewrites plan layers
    // without changing the rendered manifest advances it and leaves the Helm revision
    // alone, so the two numbers are not comparable and must not be compared.
    expect(matchesUpgradeDiff(plan, diff({ revision: 7 }))).toBe(true);
    expect(matchesUpgradeDiff(plan, diff({ revision: 1 }))).toBe(true);
  });

  it("refuses a lock there is nothing to apply against", () => {
    expect(matchesUpgradeDiff(plan, diff({ revision: 0 }))).toBe(false);
    expect(matchesUpgradeDiff(plan, diff({ revision: -1 }))).toBe(false);
    expect(matchesUpgradeDiff(plan, diff({ revision: 1.5 }))).toBe(false);
    expect(matchesUpgradeDiff(plan, diff({ exists: false }))).toBe(false);
    expect(matchesUpgradeDiff(plan, diff({ planHash: "other" }))).toBe(false);
    expect(matchesUpgradeDiff({} as Plan, diff())).toBe(false);
  });
});

describe("releaseMoved", () => {
  it("compares a frozen status with a live one", () => {
    expect(releaseMoved(status(), status())).toBe(false);
    expect(releaseMoved(status(), status({ revision: 4 }))).toBe(true);
  });

  it("catches a release deleted and reinstalled onto the same revision", () => {
    expect(releaseMoved(status({ uid: "a" }), status({ uid: "b" }))).toBe(true);
    expect(releaseMoved(status({ uid: "a" }), status({ uid: "a" }))).toBe(false);
    // An older swissd leaves uid out; the revision still decides.
    expect(releaseMoved(status({ uid: "a" }), status())).toBe(false);
  });

  it("reports moved when a status cannot be read, rather than passing the guard", () => {
    // The live query can be between answers or erroring. Folding that into "unchanged" is
    // what removes the guard without saying so.
    expect(releaseMoved(undefined, status())).toBe(true);
    expect(releaseMoved(status(), undefined)).toBe(true);
    expect(releaseMoved({ revision: undefined } as never, status())).toBe(true);
    expect(releaseMoved(status(), { revision: undefined } as never)).toBe(true);
    expect(releaseMoved({ revision: 1.5 } as never, { revision: 1.5 } as never)).toBe(true);
  });
});
