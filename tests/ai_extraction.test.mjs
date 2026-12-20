// Checks for src/lib/ai_extraction.js and what the app does with its answers. Only made-up model answers: nothing
// here calls the AI.
//
// Version 1 (requests with no version: the closed-testing app, which can't read branching runs) must stay EXACTLY
// as it was. Its prompt, answer shape and conversions were recorded before version 2 existed
// (tests/tools/make_ai_v1_baseline.mjs). If those tests fail, version 1 changed: put it back.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
    build_user_message, check_answers, EXTRACTION_SCHEMA, EXTRACTION_SCHEMA_ROUTES, extraction_setup, extraction_to_schema,
    request_version, ROUTES_VERSION, SYSTEM_PROMPT, SYSTEM_PROMPT_ROUTES,
} from "../src/lib/ai_extraction.js";
import { flow_order } from "../src/lib/flow.js";
import { check_items } from "../src/lib/flow_checks.js";
import { check_form } from "../src/lib/form_checks.js";
import { form_to_schema, schema_to_form } from "../src/lib/form_to_schema.js";
import { AI_VERSION } from "../src/lib/questions.js";
import { draft_reducer } from "../src/state/draft_reducer.js";
import { AI_V1_BODIES, AI_V1_EXTRACTIONS } from "./helpers/ai_cases.mjs";

const baseline = JSON.parse(readFileSync(new URL("./fixtures/ai_v1_baseline.json", import.meta.url), "utf8"));

const station = (name, workers, minutes, goes_to = null) =>
    ({ name: name, customer_led: workers === 0, workers: workers, minutes: minutes, variance: "medium", goes_to: goes_to });
const extraction = (stations, first_steps = null) => ({
    stations: stations, first_steps: first_steps,
    arrival_type: "consistent", arrivals_per_hour: 20, peak_time: null, burst_level: null, open_time: 9, close_time: 15,
});
const to = (name, percent = null) => ({ to: name, percent: percent });
// the routes of a schema as "from>to:percent" strings, easier to read in a failure
const route_list = (schema) => schema["routes"].map((r) => `${r.from}>${r.to}:${r.percent}`);

// Intake -> Groceries -> 30% Clothing / 70% Checkout, Clothing -> Checkout
const SHOP = extraction([
    station("Intake", 1, 3),
    station("Groceries", 2, 4, [to("Clothing", 30), to("Checkout", 70)]),
    station("Clothing", 1, 3, [to("Checkout")]),
    station("Checkout", 2, 1.5),
]);

// --- version 1: unchanged ---------------------------------------------------------------------------------------

test("version 1's prompt and answer shape are exactly as recorded", () =>
{
    assert.equal(SYSTEM_PROMPT, baseline.system_prompt);
    assert.deepEqual(EXTRACTION_SCHEMA, baseline.extraction_schema);
    assert.deepEqual(extraction_setup(1), { system: baseline.system_prompt, schema: baseline.extraction_schema });
});

test("version 1's conversions are exactly as recorded", () =>
{
    assert.equal(baseline.outputs.length, AI_V1_EXTRACTIONS.length);
    AI_V1_EXTRACTIONS.forEach((x, i) =>
    {
        // as the server calls it for an old app, and with no version at all
        assert.deepEqual(extraction_to_schema(structuredClone(x), 1), baseline.outputs[i], `case ${i}`);
        assert.deepEqual(extraction_to_schema(structuredClone(x)), baseline.outputs[i], `case ${i}`);
        // the JSON the phone receives is the same text, key order included
        assert.equal(JSON.stringify(extraction_to_schema(structuredClone(x), 1)), JSON.stringify(baseline.outputs[i]), `case ${i}`);
    });
});

test("requests are checked and worded exactly as recorded", () =>
{
    AI_V1_BODIES.forEach((body, i) =>
    {
        const problem = check_answers(body);
        assert.equal(problem, baseline.requests[i].problem, `body ${i}`);
        assert.equal(problem === null ? build_user_message(body["answers"]) : null, baseline.requests[i].message, `body ${i}`);
        // a version doesn't change the checks or the message
        if (body !== null && typeof body === "object")
            assert.equal(check_answers({ ...body, version: 2 }), problem, `body ${i}`);
    });
});

test("a branching answer read as version 1 is still a straight line", () =>
{
    const out = extraction_to_schema(structuredClone(SHOP), 1);
    assert.equal(out.schema["routing"], "linear");
    assert.equal(out.schema["routes"], undefined);
});

// --- which version ----------------------------------------------------------------------------------------------

test("only a request that says version 2 or later gets routes", () =>
{
    const answers = { steps: "x", workers: "", times: "", arrivals: "", hours: "" };
    assert.equal(request_version({ answers }), 1);
    assert.equal(request_version({ answers, version: 1 }), 1);
    assert.equal(request_version({ answers, version: 2 }), 2);
    assert.equal(request_version({ answers, version: 7 }), ROUTES_VERSION);
    for (const v of ["2", 2.5, null, true, -2, 0])
        assert.equal(request_version({ answers, version: v }), 1, `version ${JSON.stringify(v)}`);
    assert.equal(request_version(null), 1);
    // the app asks for it
    assert.equal(AI_VERSION, ROUTES_VERSION);
    assert.deepEqual(extraction_setup(2), { system: SYSTEM_PROMPT_ROUTES, schema: EXTRACTION_SCHEMA_ROUTES });
});

test("version 2's prompt is version 1's with the routes explained", () =>
{
    assert.notEqual(SYSTEM_PROMPT_ROUTES, SYSTEM_PROMPT);
    assert.ok(SYSTEM_PROMPT_ROUTES.startsWith(SYSTEM_PROMPT.split("- stations:")[0]));
    assert.match(SYSTEM_PROMPT_ROUTES, /- goes_to: /);
    assert.match(SYSTEM_PROMPT_ROUTES, /- first_steps: /);
    // steps by name (numbers got mixed up), and every step filled once paths split (a blank means "the next step")
    assert.match(SYSTEM_PROMPT_ROUTES, /to is the name of the step they go to, written exactly as in its name field, or "leave"/);
    assert.match(SYSTEM_PROMPT_ROUTES, /If people's paths split anywhere, fill goes_to for every step/);
    assert.doesNotMatch(SYSTEM_PROMPT_ROUTES, /goes through, in order\./);
    // every other line of version 1 is still there
    for (const line of SYSTEM_PROMPT.split("\n").filter((l) => !l.startsWith("- stations:")))
        assert.ok(SYSTEM_PROMPT_ROUTES.includes(line), line);
});

test("version 2's answer shape adds goes_to and first_steps, strictly", () =>
{
    const item = EXTRACTION_SCHEMA_ROUTES.properties.stations.anyOf[0].items;
    assert.ok(item.required.includes("goes_to"));
    assert.ok(EXTRACTION_SCHEMA_ROUTES.required.includes("first_steps"));
    // structured outputs need every object closed and every field required
    const walk = (s) =>
    {
        if (s === null || typeof s !== "object")
            return;
        if (s.type === "object")
        {
            assert.equal(s.additionalProperties, false);
            assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort());
        }
        Object.values(s).forEach(walk);
    };
    walk(EXTRACTION_SCHEMA_ROUTES);
});

// --- version 2 --------------------------------------------------------------------------------------------------

test("version 2 with no branching gives exactly what version 1 gives", () =>
{
    AI_V1_EXTRACTIONS.forEach((x, i) =>
    {
        const with_nulls = x?.stations
            ? { ...x, first_steps: null, stations: x.stations.map((s) => ({ ...s, goes_to: null })) }
            : x;
        assert.deepEqual(extraction_to_schema(structuredClone(with_nulls), 2), baseline.outputs[i], `case ${i}`);
    });
    // routes that only say the usual thing aren't branching either
    const usual = extraction([station("A", 1, 2, [to("B", 100)]), station("B", 1, 2, [to("leave")])], [to("A")]);
    const plain = extraction([station("A", 1, 2), station("B", 1, 2)]);
    assert.deepEqual(extraction_to_schema(usual, 2), extraction_to_schema(plain, 1));
    assert.equal(extraction_to_schema(usual, 2).schema["routing"], "linear");
});

test("version 2 turns described branching into routes", () =>
{
    const out = extraction_to_schema(structuredClone(SHOP), 2);
    assert.equal(out.schema["routing"], "graph");
    assert.deepEqual(route_list(out.schema), [
        "entrance>0:100", "0>1:100", "1>2:30", "1>3:70", "2>3:100", "3>exit:100",
    ]);
    assert.deepEqual(out.missing_fields, []);
    // everything else is the straight line's
    const linear = extraction_to_schema(structuredClone(SHOP), 1);
    const { "routing": _a, "routes": _b, ...rest } = out.schema;
    const { "routing": _c, ...linear_rest } = linear.schema;
    assert.deepEqual(rest, linear_rest);
    assert.deepEqual(Object.keys(out.schema).slice(0, 3), ["stations", "routing", "routes"]);

    // the app reads it in the order people meet the stations, with nothing to fix and nothing starred
    const { form, starred } = schema_to_form(out.schema);
    assert.deepEqual(form.routes, { entrance: { s1: 100 }, s1: { s2: 100 }, s2: { s3: 30, s4: 70 }, s3: { s4: 100 }, s4: { exit: 100 } });
    assert.deepEqual(starred, {});
    assert.deepEqual(check_form(form, "simple"), {});
    assert.deepEqual(flow_order(form), ["s1", "s2", "s3", "s4"]);
});

test("percentages that weren't said are shared out and starred", () =>
{
    const x = extraction([
        station("Intake", 1, 3, [to("Food"), to("Clothing")]),
        station("Food", 2, 4),
        station("Clothing", 1, 3),
    ]);
    const out = extraction_to_schema(x, 2);
    assert.deepEqual(route_list(out.schema), ["entrance>0:100", "0>1:null", "0>2:null", "1>2:100", "2>exit:100"]);
    assert.deepEqual(out.missing_fields, ["routes[1].percent", "routes[2].percent"]);

    const { form, starred } = schema_to_form(out.schema);
    assert.deepEqual(form.routes.s1, { s2: 50, s3: 50 });
    assert.deepEqual(starred, { "routes.s1.s2": true, "routes.s1.s3": true });
    assert.deepEqual(check_form(form, "simple"), {});
    // they're listed under Things to check, and the station's box shows as guessed
    const items = check_items(form, {}, starred, flow_order(form));
    assert.deepEqual(items.map((i) => [i.id, i.kind, i.text]), [["s1", "starred", "2 values the AI guessed"]]);
});

test("the rest is shared in whole numbers, the first ones taking the remainder", () =>
{
    const three = (percents) => schema_to_form(extraction_to_schema(extraction([
        station("Intake", 1, 3, percents.map((p, i) => to(["A", "B", "C"][i], p))),
        station("A", 1, 2, [to("leave")]), station("B", 1, 2, [to("leave")]), station("C", 1, 2, [to("leave")]),
    ]), 2).schema);
    let r = three([null, null, null]);
    assert.deepEqual(r.form.routes.s1, { s2: 34, s3: 33, s4: 33 });
    assert.equal(Object.keys(r.starred).length, 3);
    r = three([40, null, null]);
    assert.deepEqual(r.form.routes.s1, { s2: 40, s3: 30, s4: 30 });
    assert.deepEqual(Object.keys(r.starred), ["routes.s1.s3", "routes.s1.s4"]);
    r = three([33.3, null, null]);
    assert.deepEqual(r.form.routes.s1, { s2: 33.3, s3: 33.4, s4: 33.3 });
    // nothing left: blank, so it shows as a box to fix, and still starred
    r = three([60, 40, null]);
    assert.equal(r.form.routes.s1.s4, null);
    assert.ok(r.starred["routes.s1.s4"]);
    assert.ok(check_form(r.form, "simple")["routes.s1.s4"]);
    // too little left to give each at least 1%: blank too, rather than a 0% route
    r = three([99, null, null]);
    assert.deepEqual(r.form.routes.s1, { s2: 99, s3: null, s4: null });
    assert.deepEqual(Object.keys(r.starred), ["routes.s1.s3", "routes.s1.s4"]);
});

test("unusable routes are dropped, and a step with none keeps its usual way out", () =>
{
    const x = extraction([
        // Nowhere isn't a step, A is itself, the second C is a repeat (names match ignoring case and spaces);
        // C and leaving are fine
        station("A", 1, 2, [to("Nowhere", 50), to("a", 20), to(" c ", 60), to("C", 10), to("Leave", 150)]),
        // nothing usable: goes on to the next step as usual
        station("B", 1, 2, [to(""), to("Bee")]),
        station("C", 1, 2, []),
    ], [to("leave", 100), to("A", 80), to("B")]);
    const out = extraction_to_schema(x, 2);
    // percents over 100 or not above 0 aren't usable either
    assert.deepEqual(route_list(out.schema), [
        "entrance>0:80", "entrance>1:null", "0>2:60", "0>exit:null", "1>2:100", "2>exit:100",
    ]);
    assert.deepEqual(out.missing_fields, ["routes[1].percent", "routes[3].percent"]);
    const { form, starred } = schema_to_form(out.schema);
    assert.deepEqual(form.routes.entrance, { s1: 80, s2: 20 });
    assert.deepEqual(form.routes.s1, { s3: 60, exit: 40 });
    assert.deepEqual(Object.keys(starred).sort(), ["routes.entrance.s2", "routes.s1.exit"]);
    assert.deepEqual(check_form(form, "simple"), {});
    // the Entrance's guesses are listed too
    const items = check_items(form, {}, starred, flow_order(form));
    assert.deepEqual(items.map((i) => i.id), ["entrance", "s1"]);
});

test("steps are found by name: the first of two with the same name, and never one named leave", () =>
{
    const x = extraction([
        station("Intake", 1, 2, [to("Table"), to("LEAVE ")]),
        station("Table", 1, 2, [to("Leave")]),
        station("Table", 1, 2, [to("leave")]),
        station("Leave", 1, 2),
    ]);
    // the second Table and the step named Leave can't be reached by name: the app shows that as something to fix
    assert.deepEqual(route_list(extraction_to_schema(x, 2).schema), [
        "entrance>0:100", "0>1:null", "0>exit:null", "1>exit:100", "2>exit:100", "3>exit:100",
    ]);
});

test("a single way out is everyone, whatever percent the model said", () =>
{
    const out = extraction_to_schema(extraction([station("A", 1, 2, [to("C", 40)]), station("B", 1, 2), station("C", 1, 2)]), 2);
    assert.deepEqual(route_list(out.schema), ["entrance>0:100", "0>2:100", "1>2:100", "2>exit:100"]);
    assert.deepEqual(out.missing_fields, []);
    // B is skipped by everyone: the app shows that as something to fix
    const { form } = schema_to_form(out.schema);
    assert.ok(Object.keys(check_form(form, "simple")).some((k) => k.startsWith("flow.s2.")));
});

test("missing station values are still reported with the routes", () =>
{
    const x = extraction([station("Intake", null, 3, [to("Food", 50), to("leave", 50)]), station("Food", 1, null), station(null, 1, 2)]);
    const out = extraction_to_schema(x, 2);
    assert.equal(out.schema["routing"], "graph");
    assert.ok(out.missing_fields.includes("stations[0].workers"));
    assert.ok(out.missing_fields.includes("stations[1].service_time_minutes.mean"));
    assert.ok(out.missing_fields.includes("stations[2].label"));
    const { starred } = schema_to_form(out.schema);
    assert.ok(starred["stations.s1.workers"]);
    assert.ok(starred["stations.s3.name"]);
});

test("no stations is the same in both versions", () =>
{
    for (const x of [extraction(null, [to("A")]), extraction([])])
        assert.deepEqual(extraction_to_schema(x, 2), { schema: { "stations": null }, missing_fields: ["stations"] });
});

test("an AI run with routes can be simulated once checked", () =>
{
    const { form } = schema_to_form(extraction_to_schema(structuredClone(SHOP), 2).schema);
    const schema = form_to_schema(form, "simple");
    assert.equal(schema["routing"], "graph");
    assert.deepEqual(route_list(schema), [
        "entrance>s1:100", "s1>s2:100", "s2>s3:30", "s2>s4:70", "s3>s4:100", "s4>exit:100",
    ]);
});

// --- route stars in the draft -----------------------------------------------------------------------------------

const GUESSED = extraction_to_schema(extraction([
    station("Intake", 1, 3, [to("Food"), to("Clothing")]),
    station("Food", 2, 4),
    station("Clothing", 1, 3, [to("Food"), to("leave")]),
]), 2).schema;
const ai_draft = () => [{ type: "begin_run", name: "AI", mode: "simple" }, { type: "fill_from_ai", schema: GUESSED }].reduce(draft_reducer, null);
const route_stars = (draft) => Object.keys(draft.starred).filter((k) => k.startsWith("routes.")).sort();

test("an AI draft with guessed routes starts partly filled, with their stars", () =>
{
    const draft = ai_draft();
    assert.equal(draft.start_state, "ai-partial");
    assert.deepEqual(route_stars(draft), ["routes.s1.s2", "routes.s1.s3", "routes.s3.exit", "routes.s3.s2"]);
});

test("setting one of two percentages clears both guesses; the other station's stay", () =>
{
    const draft = draft_reducer(ai_draft(), { type: "edit_field", path: "routes.s1.s2", value: 70 });
    assert.deepEqual(draft.form.routes.s1, { s2: 70, s3: 30 });
    assert.deepEqual(route_stars(draft), ["routes.s3.exit", "routes.s3.s2"]);
});

test("with three routes, setting one leaves the others' guesses", () =>
{
    const schema = extraction_to_schema(extraction([
        station("Intake", 1, 3, [to("A"), to("B"), to("C")]), station("A", 1, 2, [to("leave")]), station("B", 1, 2, [to("leave")]), station("C", 1, 2),
    ]), 2).schema;
    let draft = [{ type: "begin_run", name: "AI", mode: "simple" }, { type: "fill_from_ai", schema: schema }].reduce(draft_reducer, null);
    draft = draft_reducer(draft, { type: "edit_field", path: "routes.s1.s2", value: 50 });
    assert.deepEqual(route_stars(draft), ["routes.s1.s3", "routes.s1.s4"]);
});

test("removing a route takes its guess, and the last one left's (it becomes everyone)", () =>
{
    let draft = draft_reducer(ai_draft(), { type: "start_editing" });
    draft = draft_reducer(draft, { type: "remove_route", from: "s3", to: "exit" });
    assert.deepEqual(draft.form.routes.s3, { s2: 100 });
    assert.deepEqual(route_stars(draft), ["routes.s1.s2", "routes.s1.s3"]);
    // Undo brings both back
    draft = draft_reducer(draft, { type: "undo" });
    assert.deepEqual(route_stars(draft), ["routes.s1.s2", "routes.s1.s3", "routes.s3.exit", "routes.s3.s2"]);
});

test("removing a station takes the guesses of routes that are no longer a choice", () =>
{
    // without Clothing, Intake's only way out is Food
    const draft = draft_reducer(ai_draft(), { type: "remove_station", id: "s3" });
    assert.deepEqual(draft.form.routes.s1, { s2: 100 });
    assert.deepEqual(route_stars(draft), []);
});
