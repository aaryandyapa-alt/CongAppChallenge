// Checks for state/draft_reducer.js: editing the keyed form, the flow actions, Undo, stars and practice hints.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { flow_order, station_ids } from "../src/lib/flow.js";
import { check_form, MAX_STATIONS } from "../src/lib/form_checks.js";
import { draft_reducer } from "../src/state/draft_reducer.js";

const SAMPLE = JSON.parse(readFileSync(new URL("../runs/test-2/input_schema.json", import.meta.url), "utf8"));

// a draft after the given actions, starting from nothing
const run = (...actions) => actions.reduce(draft_reducer, null);
const begin = (mode = "simple") => ({ type: "begin_run", name: "Test", mode: mode });
const duplicate = () => ({ type: "begin_duplicate", mode: "pro", schema: SAMPLE });

test("a new run starts with no stations and nothing to undo", () =>
{
    const draft = run(begin());
    assert.deepEqual(draft.form.stations, {});
    assert.deepEqual(draft.form.routes, {});
    assert.equal(draft.form.layout, null);
    assert.equal(draft.undo, null);
});

test("edit_field sets station boxes and route percentages by id", () =>
{
    let draft = run(duplicate(), { type: "edit_field", path: "stations.s2.minutes", value: 7 });
    assert.equal(draft.form.stations.s2.minutes, 7);
    draft = draft_reducer(draft, { type: "edit_field", path: "routes.s1.s2", value: 55 });
    assert.equal(draft.form.routes.s1.s2, 55);
    assert.equal(check_form(draft.form, "pro")["flow.s1.sum"], "Routes add up to 55%, not 100%");
});

test("edit_field doesn't change the draft it was given", () =>
{
    const draft = run(duplicate());
    const copy = structuredClone(draft);
    draft_reducer(draft, { type: "edit_field", path: "stations.s1.name", value: "X" });
    draft_reducer(draft, { type: "remove_station", id: "s2" });
    assert.deepEqual(draft, copy);
});

test("editing a starred field clears its star", () =>
{
    const schema = structuredClone(SAMPLE);
    schema["stations"][0]["workers"] = null;
    let draft = run(begin(), { type: "fill_from_ai", schema: schema });
    assert.equal(draft.start_state, "ai-partial");
    assert.deepEqual(draft.starred, { "stations.s1.workers": true });
    draft = draft_reducer(draft, { type: "edit_field", path: "stations.s1.workers", value: 1 });
    assert.deepEqual(draft.starred, {});
});

test("the sample run blanks and stars its practice fields", () =>
{
    const practice = {
        starred: ["basics.open_time", "stations.s1.workers"],
        blank: ["arrivals.per_hour"],
        hints: { "stations.s1.workers": { kind: "amber", text: "?" } },
    };
    const draft = run({ type: "begin_sample", schema: SAMPLE, practice: practice });
    assert.equal(draft.form.arrivals.per_hour, null);
    assert.deepEqual(draft.starred, { "basics.open_time": true, "stations.s1.workers": true });
    assert.equal(check_form(draft.form, "simple")["arrivals.per_hour"], "Enter about how many people come in per hour.");
});

// --- flow actions --------------------------------------------------------------------------------------------------

test("add_station adds a blank station with the id given, up to the limit", () =>
{
    let draft = run(begin(), { type: "add_station", id: "s1" }, { type: "add_station", id: "s2", position: { x: 1, y: 2 } });
    assert.deepEqual(station_ids(draft.form), ["s1", "s2"]);
    assert.equal(draft.form.stations.s2.workers, null);
    // the same id twice does nothing
    assert.equal(draft_reducer(draft, { type: "add_station", id: "s2" }), draft);

    for (let i=3; i<=MAX_STATIONS + 2; i++)
        draft = draft_reducer(draft, { type: "add_station", id: `s${i}` });
    assert.equal(station_ids(draft.form).length, MAX_STATIONS);
});

test("add_route and remove_route edit the routes", () =>
{
    let draft = run(begin(), { type: "add_station", id: "s1" }, { type: "add_station", id: "s2" },
        { type: "add_route", from: "entrance", to: "s1" }, { type: "add_route", from: "s1", to: "s2" },
        { type: "add_route", from: "s1", to: "exit" }, { type: "add_route", from: "s2", to: "exit" });
    assert.deepEqual(draft.form.routes, { entrance: { s1: 100 }, s1: { s2: 100, exit: null }, s2: { exit: 100 } });
    draft = draft_reducer(draft, { type: "remove_route", from: "s1", to: "exit" });
    assert.deepEqual(draft.form.routes.s1, { s2: 100 });
});

test("removing a station can be undone, putting back its routes, position, stars and hints", () =>
{
    let draft = run({ type: "begin_sample", schema: SAMPLE, practice: { starred: ["stations.s2.minutes"], blank: [], hints: { "stations.s2.minutes": { kind: "amber", text: "?" } } } });
    draft = draft_reducer(draft, { type: "move_station", id: "s2", position: { x: 4, y: 5 } });
    const before = draft;

    draft = draft_reducer(draft, { type: "remove_station", id: "s2" });
    assert.deepEqual(station_ids(draft.form), ["s1", "s3"]);
    assert.deepEqual(draft.starred, {});
    assert.deepEqual(draft.hints, {});
    assert.equal(draft.undo.label, `Removed ${SAMPLE["stations"][1]["label"]}`);
    // s1 lost its only route out
    assert.equal(check_form(draft.form, "simple")["flow.s1.out"], "No route out");

    draft = draft_reducer(draft, { type: "undo" });
    assert.deepEqual(draft.form, before.form);
    assert.deepEqual(draft.starred, before.starred);
    assert.deepEqual(draft.hints, before.hints);
    assert.equal(draft.undo, null);
});

test("removing a route can be undone", () =>
{
    const before = run(duplicate());
    let draft = draft_reducer(before, { type: "remove_route", from: "s1", to: "s2" });
    assert.equal(draft.undo.label, "Removed route");
    assert.equal("s1" in draft.form.routes, false);
    draft = draft_reducer(draft, { type: "undo" });
    assert.deepEqual(draft.form, before.form);
});

test("any other change to the form ends the chance to undo", () =>
{
    const removed = run(duplicate(), { type: "remove_station", id: "s3" });
    for (const action of [
        { type: "edit_field", path: "stations.s1.minutes", value: 2 },
        { type: "add_station", id: "s9" },
        { type: "add_route", from: "s2", to: "exit" },
        { type: "move_station", id: "s1", position: { x: 0, y: 0 } },
        { type: "set_layout", layout: {} },
        { type: "drop_undo" },
    ])
        assert.equal(draft_reducer(removed, action).undo, null, action.type);
    // moving between pages keeps it
    assert.notEqual(draft_reducer(removed, { type: "go_to_page", page: 2 }).undo, null);
});

test("removing something that isn't there does nothing", () =>
{
    const draft = run(duplicate());
    assert.equal(draft_reducer(draft, { type: "remove_station", id: "s9" }), draft);
    assert.equal(draft_reducer(draft, { type: "remove_route", from: "s1", to: "s3" }), draft);
    assert.equal(draft_reducer(draft, { type: "undo" }), draft);
});

test("set_layout and move_station keep map positions", () =>
{
    let draft = run(duplicate(), { type: "set_layout", layout: { s1: { x: 0, y: 0 }, s2: { x: 0, y: 1 }, s3: { x: 0, y: 2 } } });
    draft = draft_reducer(draft, { type: "move_station", id: "s2", position: { x: 3, y: 1 } });
    assert.deepEqual(draft.form.layout, { s1: { x: 0, y: 0 }, s2: { x: 3, y: 1 }, s3: { x: 0, y: 2 } });
});

// --- the temporary station count (until the flow editor) -----------------------------------------------------------

test("set_station_count builds a straight line with no flow problems", () =>
{
    const draft = run(begin(), { type: "set_station_count", count: 3 });
    assert.deepEqual(draft.form.routes, { entrance: { s1: 100 }, s1: { s2: 100 }, s2: { s3: 100 }, s3: { exit: 100 } });
    const errors = check_form(draft.form, "simple");
    assert.deepEqual(Object.keys(errors).filter((k) => k.startsWith("flow.") || k.startsWith("routes.")), []);
});

test("set_station_count grows and shrinks the line from its end, keeping the rest", () =>
{
    let draft = run(duplicate(), { type: "set_station_count", count: 5 });
    assert.deepEqual(flow_order(draft.form), ["s1", "s2", "s3", "s4", "s5"]);
    assert.equal(draft.form.stations.s1.name, SAMPLE["stations"][0]["label"]);
    draft = draft_reducer(draft, { type: "set_station_count", count: 2 });
    assert.deepEqual(draft.form.routes, { entrance: { s1: 100 }, s1: { s2: 100 }, s2: { exit: 100 } });
    assert.equal(draft.form.stations.s2.name, SAMPLE["stations"][1]["label"]);
});

test("set_station_count drops stars of removed stations, stops at the limit and ignores blanks", () =>
{
    const schema = structuredClone(SAMPLE);
    schema["stations"][2]["workers"] = null;
    let draft = run(begin(), { type: "fill_from_ai", schema: schema });
    draft = draft_reducer(draft, { type: "set_station_count", count: 2 });
    assert.deepEqual(draft.starred, {});
    assert.equal(draft_reducer(draft, { type: "set_station_count", count: null }), draft);
    assert.equal(draft_reducer(draft, { type: "set_station_count", count: 0 }), draft);
    draft = draft_reducer(draft, { type: "set_station_count", count: 99 });
    assert.equal(station_ids(draft.form).length, MAX_STATIONS);
});
