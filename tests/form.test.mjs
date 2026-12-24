// Checks for lib/form_to_schema.js and lib/form_checks.js with the keyed form (stations by id, routes, layout):
// saved straight-line runs load and simulate exactly as before, graph runs round-trip, and problems are found.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import convert_check_schema from "../src/convert_check_schema.js";
import { check_form, check_overload, single_arrangement } from "../src/lib/form_checks.js";
import { blank_form, form_to_schema, schema_to_form, total_workers, VARIANCE_RATIOS } from "../src/lib/form_to_schema.js";
import run_optimizer from "../src/optimization.js";
import { day_text, simulate_day } from "./helpers/linear_baseline.mjs";

const LINEAR = JSON.parse(readFileSync(new URL("./fixtures/linear_schemas.json", import.meta.url), "utf8"));
const read_json = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

// a saved run loaded and saved again, in Pro mode (which keeps every number as it is)
const round_trip = (schema) => form_to_schema(schema_to_form(schema).form, "pro");

// --- straight-line runs --------------------------------------------------------------------------------------------

test("a straight-line run loads as stations s1, s2, ... in id order, joined in a line", () =>
{
    const { form, starred } = schema_to_form(LINEAR["shuffled-ids"]);
    const by_id = [...LINEAR["shuffled-ids"]["stations"]].sort((a, b) => a["id"] - b["id"]);
    assert.deepEqual(Object.keys(form.stations), by_id.map((_, i) => `s${i + 1}`));
    assert.deepEqual(Object.values(form.stations).map((s) => s.name), by_id.map((s) => s["label"]));
    const n = by_id.length;
    assert.deepEqual(form.routes.entrance, { s1: 100 });
    for (let i=1; i<=n; i++)
        assert.deepEqual(form.routes[`s${i}`], { [i === n ? "exit" : `s${i + 1}`]: 100 });
    assert.equal(form.layout, null);
    assert.deepEqual(starred, {});
});

test("every saved straight-line run loads with no problems", () =>
{
    for (const [name, schema] of Object.entries(LINEAR))
        assert.deepEqual(check_form(schema_to_form(schema).form, "pro"), {}, name);
});

test("every saved straight-line run, loaded and saved again, simulates exactly as before", () =>
{
    for (const [name, schema] of Object.entries(LINEAR))
    {
        const before = convert_check_schema(schema);
        const after_schema = round_trip(schema);
        assert.equal(after_schema["routing"], "graph", name);
        const after = convert_check_schema(after_schema);
        for (const offset of [0, 1, 2])
        {
            const seed = before["simulation_settings"]["random_seed"] + offset;
            assert.equal(day_text(simulate_day(after, seed)), day_text(simulate_day(before, seed)), `${name}, seed ${seed}`);
        }
    }
});

test("every saved straight-line run, loaded and saved again, optimizes exactly as before", () =>
{
    for (const name of ["test-2", "one-station", "all-customer-led", "led-first-and-last", "shuffled-ids", "example: Saturday pantry"])
    {
        const schema = structuredClone(LINEAR[name]);
        schema["simulation_settings"]["num_replications"] = 8;
        assert.deepEqual(run_optimizer(convert_check_schema(round_trip(schema))), run_optimizer(convert_check_schema(schema)), name);
    }
});

test("the AI's straight-line answers still load, with its blanks starred under the new paths", () =>
{
    const ai = read_json("../src/lib/fake_ai_response.json");
    const result = schema_to_form(ai["schema"] ?? ai);
    assert.notEqual(result, null);
    assert.ok(result.starred["stations.s2.variance_level"], "Groceries' blank stddev isn't starred");
    for (const path of Object.keys(result.starred))
        assert.match(path, /^(basics|arrivals)\.|^stations\.s\d+\./, path);
});

test("blank fields in a station are starred under its new id", () =>
{
    const schema = structuredClone(LINEAR["test-2"]);
    schema["stations"][2]["workers"] = null;
    schema["stations"][2]["service_time_minutes"]["mean"] = null;
    const { starred } = schema_to_form(schema);
    assert.deepEqual(starred, { "stations.s3.workers": true, "stations.s3.minutes": true });
});

test("the sample run's practice spots name fields that exist", async () =>
{
    // sample_run.js imports storage (native code), so its paths are read from the file as text
    const source = readFileSync(new URL("../src/lib/sample_run.js", import.meta.url), "utf8");
    const paths = [...source.matchAll(/"((?:basics|arrivals|stations)\.[\w.]+)"/g)].map((m) => m[1]);
    assert.ok(paths.length >= 5, `found ${paths.length} paths`);
    const { form } = schema_to_form(read_json("../src/lib/sample_schema.json"));
    for (const path of paths)
    {
        const keys = path.split(".");
        const parent = keys.slice(0, -1).reduce((o, k) => o?.[k], form);
        assert.ok(parent !== undefined && keys.at(-1) in parent, `${path} isn't a field in the sample run`);
    }
});

test("the sample run branches, has no problems, and moving workers clearly helps", () =>
{
    const schema = read_json("../src/lib/sample_schema.json");
    const { form, starred } = schema_to_form(schema);
    // loaded with nothing to check: the practice spots are added on top (draft action begin_sample)
    assert.deepEqual(starred, {});
    assert.deepEqual(check_form(form, "simple"), {});
    assert.equal(check_overload(form), null);
    // Intake, Groceries, then about a third to Clothing, everyone through Checkout
    assert.deepEqual(form.routes, { entrance: { s1: 100 }, s1: { s2: 100 }, s2: { s3: 30, s4: 70 }, s3: { s4: 100 }, s4: { exit: 100 } });
    assert.deepEqual(Object.values(form.stations).map((s) => [s.name, s.workers, s.variance_level]), [
        ["Intake", 1, "medium"], ["Groceries", 2, "high"], ["Clothing", 1, "medium"], ["Checkout", 2, "low"],
    ]);
    // as a Simple run (how the tutorial loads it): the best average wait is far below the current one
    const output = run_optimizer(convert_check_schema(form_to_schema(form, "simple")));
    assert.ok(output["current"]["metrics"]["mean_wait"] > 4 * output["mean_wait"]["metrics"]["mean_wait"],
        `${output["current"]["metrics"]["mean_wait"]} vs ${output["mean_wait"]["metrics"]["mean_wait"]}`);
    // by giving Intake another worker
    assert.ok(output["mean_wait"]["workers"][0] > output["current"]["workers"][0]);
});

// --- graph runs ----------------------------------------------------------------------------------------------------

function graph_schema()
{
    const station = (id, label, workers) => ({ "id": id, "label": label, "workers": workers, "service_time_minutes": { "distribution": "lognormal", "mean": 3, "stddev": 1.2 } });
    return {
        "stations": [station("s1", "Greet", 2), station("s2", "Food", 3), station("s3", "Clothes", 1), station("s4", "Checkout", 2)],
        "routing": "graph",
        "routes": [
            { "from": "entrance", "to": "s1", "percent": 100 },
            { "from": "s1", "to": "s2", "percent": 66.7 },
            { "from": "s1", "to": "s3", "percent": 33.3 },
            { "from": "s2", "to": "s4", "percent": 100 },
            { "from": "s3", "to": "s4", "percent": 70 },
            { "from": "s3", "to": "exit", "percent": 30 },
            { "from": "s4", "to": "exit", "percent": 100 },
        ],
        "layout": { "s1": { "x": 10, "y": 20 }, "s2": { "x": 30, "y": 40 }, "s3": { "x": 50, "y": 60 }, "s4": { "x": 70, "y": 80 } },
        "arrival_pattern": { "type": "consistent", "avg_arrivals_per_hour": 40 },
        "operating_hours": { "open": 9, "close": 13 },
        "constraints": { "max_total_workers": 8 },
        "simulation_settings": { "num_replications": 12, "random_seed": 5 },
    };
}

test("a graph run round-trips: stations, routes as typed, layout", () =>
{
    const schema = graph_schema();
    assert.deepEqual(round_trip(schema), schema);
});

test("a graph run's stations are renamed s1, s2, ... in list order, with routes and layout following", () =>
{
    const schema = graph_schema();
    const rename = { s1: "greet", s2: "food", s3: "clothes", s4: "checkout" };
    for (const s of schema["stations"])
        s["id"] = rename[s["id"]];
    for (const r of schema["routes"])
    {
        r["from"] = rename[r["from"]] ?? r["from"];
        r["to"] = rename[r["to"]] ?? r["to"];
    }
    schema["layout"] = Object.fromEntries(Object.entries(schema["layout"]).map(([id, p]) => [rename[id], p]));
    assert.deepEqual(round_trip(schema), graph_schema());
});

test("a graph run's routes to unknown stations are dropped when it loads", () =>
{
    const schema = graph_schema();
    schema["routes"].push({ "from": "s4", "to": "ghost", "percent": 10 }, { "from": "ghost", "to": "s1", "percent": 10 });
    assert.deepEqual(schema_to_form(schema).form.routes.s4, { exit: 100 });
});

test("a graph run with no layout loads with layout null and saves without one", () =>
{
    const schema = graph_schema();
    delete schema["layout"];
    const { form } = schema_to_form(schema);
    assert.equal(form.layout, null);
    assert.equal("layout" in form_to_schema(form, "pro"), false);
});

test("a saved graph run simulates the same after loading and saving again", () =>
{
    const before = convert_check_schema(graph_schema());
    const after = convert_check_schema(round_trip(graph_schema()));
    assert.equal(day_text(simulate_day(after, 3)), day_text(simulate_day(before, 3)));
});

test("Simple mode saves levels as numbers, in list order with routes", () =>
{
    const { form } = schema_to_form(graph_schema());
    const schema = form_to_schema(form, "simple");
    const level = form.stations.s2.variance_level;
    assert.equal(schema["stations"][1]["service_time_minutes"]["stddev"], VARIANCE_RATIOS[level] * 3);
    assert.equal(schema["routes"].length, 7);
    assert.deepEqual(schema["simulation_settings"], { "num_replications": 50, "random_seed": 42 });
    convert_check_schema(schema);
});

// --- totals and problems -------------------------------------------------------------------------------------------

test("total_workers adds up every staffed station", () =>
{
    const { form } = schema_to_form(graph_schema());
    assert.equal(total_workers(form), 8);
    form.stations.s3.customer_led = true;
    assert.equal(total_workers(form), 7);
    form.stations.s2.workers = null;
    assert.equal(total_workers(form), null);
});

test("a blank form's problems include having no stations and no route out of the Entrance", () =>
{
    const errors = check_form(blank_form(), "simple");
    assert.equal(errors["flow.stations"], "Add at least one station.");
    assert.equal(errors["flow.entrance.out"], "No route out");
    assert.equal("basics.station_count" in errors, false);
});

test("station problems use the station's id in their path", () =>
{
    const { form } = schema_to_form(graph_schema());
    form.stations.s3.name = " ";
    form.stations.s3.minutes = 0;
    form.stations.s4.workers = null;
    const errors = check_form(form, "pro");
    assert.deepEqual(Object.keys(errors).sort(), ["stations.s3.minutes", "stations.s3.name", "stations.s4.workers"]);
});

test("route problems show up in check_form", () =>
{
    const { form } = schema_to_form(graph_schema());
    form.routes.s1.s2 = 60;
    form.routes.s3.exit = null;
    const errors = check_form(form, "pro");
    assert.equal(errors["flow.s1.sum"], "Routes add up to 93.3%, not 100%");
    assert.equal(errors["routes.s3.exit"], "Enter a percentage.");
});

// --- only one arrangement ------------------------------------------------------------------------------------------

test("the one-arrangement note shows only when there's a single way to place the workers", () =>
{
    const { form } = schema_to_form(read_json("../src/lib/sample_schema.json"));
    const staffed = () => Object.values(form.stations).filter((s) => !s.customer_led);
    // the sample: 1, 2, 1, 2 workers
    assert.equal(single_arrangement(form), null);
    for (const s of staffed())
        s.workers = 1;
    assert.equal(single_arrangement(form), "one_each");
    // a blank or broken count says nothing yet
    staffed()[0].workers = null;
    assert.equal(single_arrangement(form), null);
    staffed()[0].workers = 0;
    assert.equal(single_arrangement(form), null);
    // every station but one customer-led: one station holds everyone, however many
    staffed()[0].workers = 3;
    for (const s of staffed().slice(1))
        s.customer_led = true;
    assert.equal(single_arrangement(form), "one_station");
    staffed()[0].workers = 0;
    assert.equal(single_arrangement(form), null);
    staffed()[0].workers = 3;
    // nobody staffed at all
    staffed()[0].customer_led = true;
    assert.equal(single_arrangement(form), null);
});

test("with 1 worker at each station, the optimizer really has nothing else to try", () =>
{
    const { form } = schema_to_form(read_json("../src/lib/sample_schema.json"));
    for (const s of Object.values(form.stations))
        s.workers = 1;
    assert.equal(single_arrangement(form), "one_each");
    const output = run_optimizer(convert_check_schema(form_to_schema(form, "simple")));
    for (const goal of ["mean_wait", "p90_wait", "balance"])
        assert.deepEqual(output[goal]["workers"], output["current"]["workers"], goal);
    // and one more worker opens up other arrangements
    form.stations[Object.keys(form.stations)[0]].workers = 2;
    assert.equal(single_arrangement(form), null);
});

// --- the overload warning ------------------------------------------------------------------------------------------

test("the overload warning matches the old rule on a straight line", () =>
{
    // 2 + 3 + 1 workers, 2 + 3 + 3 minutes: at most 60 * 6 / 8 = 45 people per hour
    const schema = structuredClone(LINEAR["test-2"]);
    schema["stations"].forEach((s, i) => { s["service_time_minutes"]["mean"] = [2, 3, 3][i]; s["workers"] = [2, 3, 1][i]; });
    const { form } = schema_to_form(schema);
    form.arrivals.per_hour = 45;
    assert.equal(check_overload(form), null);
    form.arrivals.per_hour = 46;
    assert.deepEqual(check_overload(form), { arrivals: 46, capacity: 45 });
});

test("the overload warning counts each station by the share of people who visit it", () =>
{
    const { form } = schema_to_form(graph_schema());
    // worker-minutes per person: 3 (greet) + 0.667 * 3 (food) + 0.333 * 3 (clothes) + (0.667 + 0.333 * 0.7) * 3 (checkout)
    const per_person = 3 + 0.667 * 3 + 0.333 * 3 + (0.667 + 0.333 * 0.7) * 3;
    const capacity = 60 * 8 / per_person;
    form.arrivals.per_hour = Math.floor(capacity);
    assert.equal(check_overload(form), null);
    form.arrivals.per_hour = Math.ceil(capacity);
    const result = check_overload(form);
    assert.ok(Math.abs(result.capacity - capacity) < 1e-9, `${result.capacity} vs ${capacity}`);
});

test("no overload warning while the routes have problems", () =>
{
    const { form } = schema_to_form(graph_schema());
    form.arrivals.per_hour = 10000;
    assert.notEqual(check_overload(form), null);
    form.routes.s1.s2 = 10;
    assert.equal(check_overload(form), null);
});
