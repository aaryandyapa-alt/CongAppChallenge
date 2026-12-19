// Checks for lib/review_pages.js (the review pages and their progress circles) and check_items in
// lib/flow_checks.js (the "Things to check" list on the Your flow page).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { flow_order } from "../src/lib/flow.js";
import { check_items, station_label } from "../src/lib/flow_checks.js";
import { check_form } from "../src/lib/form_checks.js";
import { build_pages, page_status } from "../src/lib/review_pages.js";
import { draft_reducer } from "../src/state/draft_reducer.js";

const SAMPLE = JSON.parse(readFileSync(new URL("../runs/test-2/input_schema.json", import.meta.url), "utf8"));

const run = (...actions) => actions.reduce(draft_reducer, null);
const duplicate = (mode = "simple") => ({ type: "begin_duplicate", mode: mode, schema: SAMPLE });
const items_of = (draft) => check_items(draft.form, check_form(draft.form, draft.mode), draft.starred, flow_order(draft.form));

// --- pages ---------------------------------------------------------------------------------------------------------

test("Simple pages: Your day, Your flow, a page per station in flow order, Summary", () =>
{
    const pages = build_pages(run(duplicate()));
    assert.deepEqual(pages.map((p) => p.name), ["Your day", "Your flow", "Station 1 of 3", "Station 2 of 3", "Station 3 of 3", "Summary"]);
    assert.deepEqual(pages.filter((p) => p.kind === "station").map((p) => p.id), ["s1", "s2", "s3"]);
});

test("Pro adds Simulation settings before the Summary", () =>
{
    const pages = build_pages(run(duplicate("pro")));
    assert.deepEqual(pages.slice(-2).map((p) => p.kind), ["sim", "summary"]);
});

test("a new run has just Your day, Your flow and the Summary", () =>
{
    const pages = build_pages(run({ type: "begin_run", name: "x", mode: "simple" }));
    assert.deepEqual(pages.map((p) => p.kind), ["day", "flow", "summary"]);
});

test("station pages follow the order customers meet them, not the list order", () =>
{
    let draft = run(duplicate());
    // s3 now comes before s2: entrance -> s1 -> s3 -> s2 -> exit
    draft = { ...draft, form: { ...draft.form, routes: { entrance: { s1: 100 }, s1: { s3: 100 }, s3: { s2: 100 }, s2: { exit: 100 } } } };
    assert.deepEqual(build_pages(draft).filter((p) => p.kind === "station").map((p) => p.id), ["s1", "s3", "s2"]);
});

test("progress circles: red for problems, amber for guesses, problems first", () =>
{
    const schema = structuredClone(SAMPLE);
    schema["stations"][1]["workers"] = null;   // starred: stations.s2.workers
    schema["arrival_pattern"]["avg_arrivals_per_hour"] = null;   // starred: arrivals.per_hour
    let draft = run({ type: "begin_run", name: "x", mode: "simple" }, { type: "fill_from_ai", schema: schema });
    draft = draft_reducer(draft, { type: "edit_field", path: "stations.s3.minutes", value: null });
    const errors = check_form(draft.form, "simple");
    const status = Object.fromEntries(build_pages(draft).map((p) => [p.name, page_status(p, errors, draft.starred)]));
    assert.deepEqual(status, {
        "Your day": "starred",
        // Your flow covers every station: s3 has a problem
        "Your flow": "error",
        "Station 1 of 3": null,
        "Station 2 of 3": "starred",
        "Station 3 of 3": "error",
        "Summary": null,
    });
});

test("route and flow problems color the Your flow circle", () =>
{
    let draft = run(duplicate());
    draft = draft_reducer(draft, { type: "edit_field", path: "routes.s1.s2", value: 50 });
    const errors = check_form(draft.form, "simple");
    const flow = build_pages(draft).find((p) => p.kind === "flow");
    assert.equal(page_status(flow, errors, {}), "error");
    const day = build_pages(draft).find((p) => p.kind === "day");
    assert.equal(page_status(day, errors, {}), null);
});

// --- things to check -----------------------------------------------------------------------------------------------

test("nothing to check on a finished run", () =>
{
    assert.deepEqual(items_of(run(duplicate())), []);
});

test("a new run: no stations, and the Entrance has no route out", () =>
{
    assert.deepEqual(items_of(run({ type: "begin_run", name: "x", mode: "simple" })), [
        { id: null, label: "Stations", kind: "error", text: "Add at least one station." },
        { id: "entrance", label: "Entrance", kind: "error", text: "No route out" },
    ]);
});

test("station problems are listed by name in flow order, box problems counted, then guesses", () =>
{
    const schema = structuredClone(SAMPLE);
    schema["stations"][0]["workers"] = null;
    schema["stations"][0]["service_time_minutes"]["stddev"] = null;
    let draft = run({ type: "begin_run", name: "x", mode: "simple" }, { type: "fill_from_ai", schema: schema });
    draft = draft_reducer(draft, { type: "edit_field", path: "stations.s3.minutes", value: null });
    draft = draft_reducer(draft, { type: "edit_field", path: "stations.s3.name", value: "" });
    draft = draft_reducer(draft, { type: "edit_field", path: "stations.s2.minutes", value: -1 });
    // s1 sends 40% to the Exit too, so its routes add up to 140%
    draft = draft_reducer(draft, { type: "add_route", from: "s1", to: "exit" });
    draft = draft_reducer(draft, { type: "edit_field", path: "routes.s1.exit", value: 40 });

    const s1 = SAMPLE["stations"][0]["label"];
    const s2 = SAMPLE["stations"][1]["label"];
    assert.deepEqual(items_of(draft), [
        { id: "s1", label: s1, kind: "error", text: "Routes add up to 140%, not 100%" },
        { id: "s2", label: s2, kind: "error", text: "1 box needs fixing" },
        { id: "s3", label: "Unnamed station", kind: "error", text: "2 boxes need fixing" },
        { id: "s1", label: s1, kind: "starred", text: "2 values the AI guessed" },
    ]);
});

test("a blank percentage counts as a box to fix on the station it leaves from", () =>
{
    let draft = run(duplicate());
    draft = draft_reducer(draft, { type: "add_route", from: "s2", to: "exit" });
    // s2 -> s3 is already 100%, so the new route starts blank
    assert.equal(draft.form.routes.s2.exit, null);
    assert.deepEqual(items_of(draft), [{ id: "s2", label: SAMPLE["stations"][1]["label"], kind: "error", text: "1 box needs fixing" }]);
});

test("unreachable stations and loops are listed", () =>
{
    let draft = run(duplicate(), { type: "add_station", id: "s4" });
    draft = draft_reducer(draft, { type: "edit_field", path: "stations.s4.name", value: "Coats" });
    draft = draft_reducer(draft, { type: "add_route", from: "s4", to: "s4" });   // ignored: can't route to itself
    draft = draft_reducer(draft, { type: "add_route", from: "s4", to: "s1" });
    const texts = items_of(draft).filter((i) => i.id === "s4").map((i) => i.text);
    // its workers, minutes and how much the time varies are still blank
    assert.deepEqual(texts, ["Customers can't get here", "3 boxes need fixing"]);

    draft = draft_reducer(run(duplicate()), { type: "add_route", from: "s3", to: "s1" });
    draft = draft_reducer(draft, { type: "edit_field", path: "routes.s3.exit", value: 50 });
    draft = draft_reducer(draft, { type: "edit_field", path: "routes.s3.s1", value: 50 });
    assert.deepEqual(items_of(draft).map((i) => `${i.id} ${i.text}`), ["s1 Part of a loop", "s2 Part of a loop", "s3 Part of a loop"]);
});

test("station_label names the fixed ends and blank stations", () =>
{
    const form = run(duplicate()).form;
    assert.equal(station_label(form, "entrance"), "Entrance");
    assert.equal(station_label(form, "exit"), "Exit");
    assert.equal(station_label(form, "s1"), SAMPLE["stations"][0]["label"]);
    assert.equal(station_label({ ...form, stations: { s1: { name: "  " } } }, "s1"), "Unnamed station");
});
