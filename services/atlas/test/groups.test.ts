// What can be done about a finding, and the hold list (pure).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { actionFor, activeHolds, loadHolds, parseHolds, type ActionInput, type Hold } from "../src/api/groups.ts";
import { splitUpdates } from "../src/collector/prom.ts";

const now = new Date("2027-01-01T05:00:00Z");
const hold = (o: Partial<Hold> = {}): Hold => ({
  images: ["reg.example/kube"],
  reason: "Needs X.",
  until: "X 2.",
  link: "https://example.com/1",
  reviewBy: "2027-02-28",
  ...o,
});
const held = activeHolds([hold()], now);
const input = (o: Partial<ActionInput> = {}): ActionInput => ({
  image: "reg.example/app",
  severity: "HIGH",
  kev: false,
  fixedVersion: "1.2",
  fixAvailableAt: "2026-12-20T05:00:00.000Z",
  fixInControlAt: null,
  ...o,
});

describe("actionFor", () => {
  test("no fixed version: none, whatever else is set", () => {
    const a = actionFor(input({ image: "reg.example/kube", fixedVersion: "", fixInControlAt: "2026-12-01T00:00:00.000Z" }), held, now);
    assert.deepEqual(a, { group: "none", hold: null, dueAt: null, overdueDays: null });
  });

  test("update when a newer image is out, rebuild when only the package is fixed", () => {
    const u = actionFor(input({ fixInControlAt: "2026-11-21T05:00:00.000Z" }), held, now);
    assert.equal(u.group, "update");
    assert.equal(u.overdueDays, 11);
    const r = actionFor(input(), held, now);
    assert.equal(r.group, "rebuild");
    assert.equal(r.dueAt, "2027-01-19T05:00:00.000Z");
    assert.equal(r.overdueDays, -18);
  });

  test("held: waiting, due date kept, not overdue", () => {
    const a = actionFor(input({ image: "reg.example/kube", fixInControlAt: "2026-11-21T05:00:00.000Z" }), held, now);
    assert.equal(a.group, "waiting");
    assert.equal(a.hold?.reason, "Needs X.");
    assert.equal(a.dueAt, "2026-12-21T05:00:00.000Z");
    assert.equal(a.overdueDays, null);
  });

  test("a known-exploited finding is overdue even when held", () => {
    const a = actionFor(input({ image: "reg.example/kube", kev: true, fixInControlAt: "2026-12-20T05:00:00.000Z" }), held, now);
    assert.equal(a.group, "waiting");
    assert.equal(a.overdueDays, 5);
  });
});

describe("holds", () => {
  test("count through the review day in Adelaide, then stop", () => {
    const h = [hold({ reviewBy: "2027-01-01" })];
    assert.equal(activeHolds(h, new Date("2027-01-01T13:29:00Z")).size, 1); // 11:59pm ACDT
    assert.equal(activeHolds(h, new Date("2027-01-01T13:31:00Z")).size, 0); // 12:01am on the 2nd
  });

  test("bad lists are rejected whole", () => {
    const bad = (o: object) => () => parseHolds(JSON.stringify({ holds: [{ ...hold(), ...o }] }));
    assert.throws(bad({ images: ["reg.example/*"] }), /exact names/);
    assert.throws(bad({ images: [] }), /exact names/);
    assert.throws(bad({ reason: "" }), /reason and until/);
    assert.throws(bad({ link: "http://example.com" }), /https/);
    assert.throws(bad({ reviewBy: "2027-02-30" }), /reviewBy/);
    assert.throws(bad({ reviewBy: undefined }), /reviewBy/);
    assert.throws(() => parseHolds(JSON.stringify({ holds: [hold(), hold()] })), /listed twice/);
    assert.throws(() => parseHolds("{}"), /no holds array/);
  });

  test("unset or unreadable file: nothing is held", () => {
    const errors: unknown[] = [];
    assert.deepEqual(loadHolds(undefined, (e) => errors.push(e)), []);
    assert.equal(errors.length, 0);
    assert.deepEqual(loadHolds("/does/not/exist.json", (e) => errors.push(e)), []);
    assert.equal(errors.length, 1);
  });

  test("the list in the repo is valid", () => {
    const yaml = readFileSync(new URL("../../../kubernetes/apps/ops/atlas/configmap-holds.yaml", import.meta.url), "utf8");
    const json = yaml.slice(yaml.indexOf("holds.json: |") + "holds.json: |".length);
    assert.ok(parseHolds(json).length > 0);
  });
});

test("splitUpdates: failed checks are in neither set", () => {
  const s = (image_repository: string, v: string) => ({ metric: { image_registry: "r", image_repository, image_tag: "r/x:1" }, value: [0, v] as [number, string] });
  const u = splitUpdates([s("new", "1"), s("same", "0"), s("odd", "NaN")]);
  assert.deepEqual([...u.withUpdate], ["r/new:1"]);
  assert.deepEqual([...u.upToDate], ["r/same:1"]);
});
