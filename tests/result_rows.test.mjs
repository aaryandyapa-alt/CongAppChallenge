// Checks for what the results pages show for each station (lib/result_rows.js): the list under each setup's numbers
// and the notes on its map. The numbers in output.json are in the stations' list order; the rows are in the order
// people meet them, so these check that every row gets its own station's numbers.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import convert_check_schema from "../src/convert_check_schema.js";
import { station_ids } from "../src/lib/flow.js";
import { blank_form, blank_station, form_to_schema, schema_to_form } from "../src/lib/form_to_schema.js";
import { busy_text, change_text, map_notes, scenario_rows, share_text, worker_text } from "../src/lib/result_rows.js";
import run_optimizer from "../src/optimization.js";

// a form with the given stations ([id, name, workers]) and routes ({ from: { to: percent } })
function flow(stations, routes)
{
    const form = blank_form();
    form.basics = { open_time: 9 * 60, close_time: 13 * 60 };
    form.arrivals = { ...form.arrivals, type: "consistent", per_hour: 20 };
    form.stations = Object.fromEntries(stations.map(([id, name, workers]) => [id, { ...blank_station(), name: name, workers: workers, minutes: 4, variance_level: "medium" }]));
    form.routes = structuredClone(routes);
    return form;
}

// listed s1, s2, s3, s4 but met as s3, then s1 (60%) or s2 (40%), then s4: the list order and the flow order differ
const CROSSED = () => flow([["s1", "Groceries", 2], ["s2", "Clothing", 1], ["s3", "Intake", 1], ["s4", "Checkout", 0]], {
    entrance: { s3: 100 }, s3: { s1: 60, s2: 40 }, s1: { s4: 100 }, s2: { s4: 100 }, s4: { exit: 100 },
});

// a setup's numbers, in list order
const setup = (workers, utilization) => ({ workers: workers, metrics: { mean_wait: 1, p90_wait: 2, balance: 0.1, utilization: utilization } });

test("rows come in the order people meet the stations, each with its own station's numbers", () =>
{
    const form = CROSSED();
    const current = setup([2, 1, 1, 0], [0.5, 0.4, 0.9, null]);
    const best = setup([1, 1, 2, 0], [0.7, 0.4, 0.5, null]);
    const rows = scenario_rows(form, best, current);
    assert.deepEqual(rows.map((r) => r.id), ["s3", "s1", "s2", "s4"]);
    assert.deepEqual(rows.map((r) => r.name), ["Intake", "Groceries", "Clothing", "Checkout"]);
    assert.deepEqual(rows.map((r) => r.workers), [2, 1, 1, 0]);
    assert.deepEqual(rows.map((r) => r.change), [1, -1, 0, 0]);
    assert.deepEqual(rows.map((r) => r.busy), [0.5, 0.7, 0.4, undefined]);
});

test("in a flow that branches, each row says how many people come to it", () =>
{
    const rows = scenario_rows(CROSSED(), setup([2, 1, 1, 0]), setup([2, 1, 1, 0]));
    const share = Object.fromEntries(rows.map((r) => [r.id, r.share]));
    assert.equal(share.s3, 1);
    assert.ok(Math.abs(share.s1 - 0.6) < 1e-9 && Math.abs(share.s2 - 0.4) < 1e-9);
    assert.equal(share.s4, 1);
});

test("a straight line shows no shares (everyone goes everywhere), and the current setup changes nothing", () =>
{
    const form = flow([["s1", "Intake", 1], ["s2", "Groceries", 2]], { entrance: { s1: 100 }, s1: { s2: 100 }, s2: { exit: 100 } });
    const current = setup([1, 2], [0.9, 0.3]);
    const rows = scenario_rows(form, current, current);
    assert.ok(rows.every((r) => r.share === null && r.change === 0));
});

test("runs saved before busy shares were kept still show their rows", () =>
{
    const form = CROSSED();
    const old = { workers: [2, 1, 1, 0], metrics: { mean_wait: 1, p90_wait: 2, balance: 0.1 } };
    assert.ok(scenario_rows(form, old, old).every((r) => r.busy === undefined));
});

test("an old straight-line run's rows match what the old diagram showed, station by station", () =>
{
    // the sample run: Intake, Groceries, Checkout in a line; the old diagram listed them in list order
    const schema = JSON.parse(readFileSync(new URL("../runs/test-2/input_schema.json", import.meta.url), "utf8"));
    const form = schema_to_form(schema).form;
    const current = setup([1, 2, 3], [0.95, 0.5, 0.3]);
    const best = setup([2, 2, 2], [0.6, 0.5, 0.45]);
    const rows = scenario_rows(form, best, current);
    // what ScenarioPage built for PathDiagram before
    const old = station_ids(form).map((id, i) => ({ name: form.stations[id].name, workers: best.workers[i], change: best.workers[i] - current.workers[i], busy: best.metrics.utilization[i] }));
    assert.deepEqual(rows.map((r) => ({ name: r.name, workers: r.workers, change: r.change, busy: r.busy })), old);
    assert.deepEqual(rows.map((r) => r.name), ["Intake", "Groceries", "Checkout"]);
});

test("a real optimizer run on a crossed flow: every row shows its own station's workers", () =>
{
    const form = CROSSED();
    const schema = form_to_schema(form, "simple");
    schema["simulation_settings"] = { "num_replications": 6, "random_seed": 7 };
    const output = run_optimizer(convert_check_schema(schema));
    const ids = station_ids(form);
    for (const key of ["current", "mean_wait", "p90_wait", "balance"])
    {
        const rows = scenario_rows(form, output[key], output["current"]);
        for (const r of rows)
        {
            const i = ids.indexOf(r.id);
            assert.equal(r.workers, output[key]["workers"][i], `${key} ${r.id}`);
            assert.equal(r.change, output[key]["workers"][i] - output["current"]["workers"][i]);
            assert.equal(r.name, schema["stations"][i]["label"]);
        }
        // the workers are only moved round, never added or lost; customer-led Checkout stays at 0
        assert.equal(rows.reduce((a, r) => a + r.workers, 0), 4);
        assert.equal(rows.find((r) => r.id === "s4").workers, 0);
    }
    assert.deepEqual(scenario_rows(form, output["current"], output["current"]).map((r) => r.workers), [1, 2, 1, 0]);
});

test("the map's notes give each station its workers there, and mark the ones that changed", () =>
{
    const rows = scenario_rows(CROSSED(), setup([1, 1, 2, 0]), setup([2, 1, 1, 0]));
    assert.deepEqual(map_notes(rows), {
        s3: { text: "2 workers (+1)", changed: true },
        s1: { text: "1 worker (−1)", changed: true },
        s2: { text: "1 worker", changed: false },
        s4: { text: "Customer-led", changed: false },
    });
});

test("the wording for workers, changes, busy and shares", () =>
{
    assert.equal(worker_text(0), "Customer-led");
    assert.equal(worker_text(1), "1 worker");
    assert.equal(worker_text(3), "3 workers");
    assert.equal(change_text(0, false), "");
    assert.equal(change_text(2, false), " (+2)");
    assert.equal(change_text(-1, true), ", 1 fewer than now");
    assert.equal(busy_text(0.004), "Busy under 1% of the time");
    assert.equal(busy_text(0.82), "Busy 82% of the time");
    assert.equal(share_text(1), "All customers come here");
    assert.equal(share_text(0.6), "60% of customers come here");
    // nearly everyone is still not everyone
    assert.equal(share_text(0.99), "99% of customers come here");
    assert.equal(share_text(0.003), "Under 1% of customers come here");
});
