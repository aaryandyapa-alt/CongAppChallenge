// Checks for state/draft_reducer.js: editing the keyed form, the flow actions, Undo / Redo, stars and practice hints.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { station_ids } from "../src/lib/flow.js";
import { check_form, MAX_STATIONS } from "../src/lib/form_checks.js";
import { draft_reducer, HISTORY_LIMIT } from "../src/state/draft_reducer.js";

const SAMPLE = JSON.parse(readFileSync(new URL("../runs/test-2/input_schema.json", import.meta.url), "utf8"));

// a draft after the given actions, starting from nothing
const run = (...actions) => actions.reduce(draft_reducer, null);
const begin = (mode = "simple") => ({ type: "begin_run", name: "Test", mode: mode });
const duplicate = () => ({ type: "begin_duplicate", mode: "pro", schema: SAMPLE });
const edit = (path, value) => ({ type: "edit_field", path: path, value: value });
const START = { type: "start_editing" };
const UNDO = { type: "undo" };
const REDO = { type: "redo" };

test("a new run starts with no stations and no history", () =>
{
    const draft = run(begin());
    assert.deepEqual(draft.form.stations, {});
    assert.deepEqual(draft.form.routes, {});
    assert.equal(draft.form.layout, null);
    assert.equal(draft.history, null);
});

test("edit_field sets station boxes and route percentages by id", () =>
{
    let draft = run(duplicate(), edit("stations.s2.minutes", 7));
    assert.equal(draft.form.stations.s2.minutes, 7);
    // s1 has one route out, so nothing else changes
    draft = draft_reducer(draft, edit("routes.s1.s2", 55));
    assert.equal(draft.form.routes.s1.s2, 55);
    assert.equal(check_form(draft.form, "pro")["flow.s1.sum"], "Routes add up to 55%, not 100%");
});

test("typing one of two route percentages sets the other to the rest", () =>
{
    let draft = run(duplicate(), { type: "add_route", from: "s1", to: "exit" });
    assert.deepEqual(draft.form.routes.s1, { s2: 100, exit: null });
    draft = draft_reducer(draft, edit("routes.s1.exit", 30));
    assert.deepEqual(draft.form.routes.s1, { s2: 70, exit: 30 });
    draft = draft_reducer(draft, edit("routes.s1.s2", 33.3));
    assert.deepEqual(draft.form.routes.s1, { s2: 33.3, exit: 66.7 });
    assert.deepEqual(check_form(draft.form, "pro"), {});
});

test("edit_field doesn't change the draft it was given", () =>
{
    const draft = run(duplicate(), START);
    const copy = structuredClone(draft);
    draft_reducer(draft, edit("stations.s1.name", "X"));
    draft_reducer(draft, { type: "remove_station", id: "s2" });
    draft_reducer(draft, edit("routes.s1.s2", 40));
    assert.deepEqual(draft, copy);
});

test("editing a starred field clears its star", () =>
{
    const schema = structuredClone(SAMPLE);
    schema["stations"][0]["workers"] = null;
    let draft = run(begin(), { type: "fill_from_ai", schema: schema });
    assert.equal(draft.start_state, "ai-partial");
    assert.deepEqual(draft.starred, { "stations.s1.workers": true });
    draft = draft_reducer(draft, edit("stations.s1.workers", 1));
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
    assert.equal(check_form(draft.form, "simple")["arrivals.per_hour"], "Enter about how many customers come in per hour.");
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

test("add_route, remove_route and fill_route edit the routes", () =>
{
    let draft = run(begin(), { type: "add_station", id: "s1" }, { type: "add_station", id: "s2" }, { type: "add_station", id: "s3" },
        { type: "add_route", from: "entrance", to: "s1" }, { type: "add_route", from: "s1", to: "s2" },
        { type: "add_route", from: "s1", to: "s3" }, { type: "add_route", from: "s1", to: "exit" });
    assert.deepEqual(draft.form.routes.s1, { s2: 100, s3: null, exit: null });
    draft = draft_reducer(draft, edit("routes.s1.s2", 50));
    draft = draft_reducer(draft, { type: "fill_route", from: "s1", to: "s3" });
    assert.deepEqual(draft.form.routes.s1, { s2: 50, s3: 50, exit: null });
    // nothing left for the third
    assert.equal(draft_reducer(draft, { type: "fill_route", from: "s1", to: "exit" }), draft);
    draft = draft_reducer(draft, { type: "remove_route", from: "s1", to: "exit" });
    assert.deepEqual(draft.form.routes.s1, { s2: 50, s3: 50 });
});

test("removing a station drops its stars and practice hints", () =>
{
    let draft = run({ type: "begin_sample", schema: SAMPLE, practice: { starred: ["stations.s2.minutes", "stations.s1.name"], blank: [], hints: { "stations.s2.minutes": { kind: "amber", text: "?" } } } });
    draft = draft_reducer(draft, { type: "remove_station", id: "s2" });
    assert.deepEqual(station_ids(draft.form), ["s1", "s3"]);
    assert.deepEqual(draft.starred, { "stations.s1.name": true });
    assert.deepEqual(draft.hints, {});
    // s1 lost its only route out
    assert.equal(check_form(draft.form, "simple")["flow.s1.out"], "No route out");
});

test("removing something that isn't there does nothing", () =>
{
    const draft = run(duplicate(), START);
    assert.equal(draft_reducer(draft, { type: "remove_station", id: "s9" }), draft);
    assert.equal(draft_reducer(draft, { type: "remove_route", from: "s1", to: "s3" }), draft);
    assert.equal(draft_reducer(draft, { type: "add_route", from: "s1", to: "s2" }), draft);
});

test("set_layout and move_station keep map positions", () =>
{
    let draft = run(duplicate(), { type: "set_layout", layout: { s1: { x: 0, y: 0 }, s2: { x: 0, y: 1 }, s3: { x: 0, y: 2 } } });
    draft = draft_reducer(draft, { type: "move_station", id: "s2", position: { x: 3, y: 1 } });
    // the Entrance and Exit are written down where they were drawn (above and below), so they don't jump
    const { entrance, exit, ...stations } = draft.form.layout;
    assert.deepEqual(stations, { s1: { x: 0, y: 0 }, s2: { x: 3, y: 1 }, s3: { x: 0, y: 2 } });
    assert.ok(entrance.y < 0 && exit.y > 2);
});

// --- Undo and Redo -------------------------------------------------------------------------------------------------

test("nothing is recorded while the editor is closed", () =>
{
    let draft = run(duplicate(), edit("stations.s1.name", "A"), { type: "remove_station", id: "s3" });
    assert.equal(draft.history, null);
    assert.equal(draft_reducer(draft, UNDO), draft);
    assert.equal(draft_reducer(draft, REDO), draft);
});

test("removing a station can be undone and redone, with its routes, position, stars and hints", () =>
{
    let draft = run({ type: "begin_sample", schema: SAMPLE, practice: { starred: ["stations.s2.minutes"], blank: [], hints: { "stations.s2.minutes": { kind: "amber", text: "?" } } } });
    draft = draft_reducer(draft, { type: "move_station", id: "s2", position: { x: 4, y: 5 } });
    draft = draft_reducer(draft, START);
    const before = draft;

    const removed = draft_reducer(draft, { type: "remove_station", id: "s2" });
    draft = draft_reducer(removed, UNDO);
    assert.deepEqual([draft.form, draft.starred, draft.hints], [before.form, before.starred, before.hints]);

    draft = draft_reducer(draft, REDO);
    assert.deepEqual([draft.form, draft.starred, draft.hints], [removed.form, removed.starred, removed.hints]);
});

test("every kind of edit can be undone, one step at a time, back to where the editor opened", () =>
{
    const steps = [
        { type: "add_station", id: "s4" },
        edit("stations.s4.name", "Coats"),
        { type: "add_route", from: "s2", to: "s4" },
        edit("routes.s2.s4", 40),
        edit("routes.s2.s3", null),
        { type: "fill_route", from: "s2", to: "s3" },
        { type: "add_route", from: "s4", to: "exit" },
        { type: "remove_route", from: "s2", to: "s3" },
        { type: "move_station", id: "s1", position: { x: 1, y: 1 } },
        { type: "set_layout", layout: {} },
        { type: "remove_station", id: "s1" },
    ];
    const seen = [run(duplicate(), START)];
    for (const action of steps)
        seen.push(draft_reducer(seen.at(-1), action));
    assert.equal(seen.at(-1).history.past.length, steps.length);

    // undo all the way back, checking every step on the way
    let draft = seen.at(-1);
    for (let i = steps.length - 1; i >= 0; i--)
    {
        draft = draft_reducer(draft, UNDO);
        assert.deepEqual(draft.form, seen[i].form, `after undoing ${steps[i].type}`);
    }
    assert.equal(draft_reducer(draft, UNDO), draft);

    // and redo all the way forward
    for (let i = 1; i <= steps.length; i++)
    {
        draft = draft_reducer(draft, REDO);
        assert.deepEqual(draft.form, seen[i].form, `after redoing ${steps[i - 1].type}`);
    }
    assert.equal(draft_reducer(draft, REDO), draft);
});

test("typing in one box undoes in one step; another box starts a new step", () =>
{
    let draft = run(duplicate(), START, edit("stations.s1.minutes", 1), edit("stations.s1.minutes", 12), edit("stations.s1.minutes", 12.5));
    assert.equal(draft.history.past.length, 1);
    draft = draft_reducer(draft, edit("stations.s2.minutes", 4));
    assert.equal(draft.history.past.length, 2);
    draft = draft_reducer(draft, UNDO);
    assert.equal(draft.form.stations.s1.minutes, 12.5);
    draft = draft_reducer(draft, UNDO);
    assert.equal(draft.form.stations.s1.minutes, SAMPLE["stations"][0]["service_time_minutes"]["mean"]);
});

test("typing again in the same box after another change is a new step", () =>
{
    let draft = run(duplicate(), START, edit("stations.s1.minutes", 1), { type: "add_route", from: "s1", to: "exit" }, edit("stations.s1.minutes", 2));
    assert.equal(draft.history.past.length, 3);
    // and after an undo, too
    draft = draft_reducer(draft, UNDO);
    draft = draft_reducer(draft, edit("stations.s1.minutes", 3));
    assert.equal(draft.history.past.length, 3);
});

test("a new change after undoing clears Redo", () =>
{
    let draft = run(duplicate(), START, edit("stations.s1.name", "A"), UNDO);
    assert.equal(draft.history.future.length, 1);
    draft = draft_reducer(draft, edit("stations.s1.name", "B"));
    assert.equal(draft.history.future.length, 0);
    assert.equal(draft_reducer(draft, REDO), draft);
});

test("changes that change nothing aren't recorded", () =>
{
    const draft = run(duplicate(), START);
    assert.equal(draft_reducer(draft, edit("stations.s1.name", draft.form.stations.s1.name)), draft);
    assert.equal(draft_reducer(draft, { type: "fill_route", from: "s1", to: "s2" }), draft);
});

test("Undo keeps at most HISTORY_LIMIT steps", () =>
{
    let draft = run(duplicate(), START);
    for (let i=0; i<HISTORY_LIMIT + 20; i++)
        draft = draft_reducer(draft, { type: "move_station", id: "s1", position: { x: i, y: 0 } });
    assert.equal(draft.history.past.length, HISTORY_LIMIT);
});

test("closing the editor drops its history, and opening it again starts fresh", () =>
{
    let draft = run(duplicate(), START, edit("stations.s1.name", "A"));
    draft = draft_reducer(draft, { type: "stop_editing" });
    assert.equal(draft.history, null);
    assert.equal(draft.form.stations.s1.name, "A");
    draft = draft_reducer(draft, START);
    assert.deepEqual(draft.history, { past: [], future: [], typing: null });
});
