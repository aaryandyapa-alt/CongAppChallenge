// Checks for convert_check_schema.js: graph runs (branching routes) are checked and converted correctly, and linear
// runs still convert to exactly what they did before, plus the routes the engine now reads.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import convert_check_schema from "../src/convert_check_schema.js";
import run_optimizer from "../src/optimization.js";
import { day_text, simulate_day } from "./helpers/linear_baseline.mjs";

const LINEAR = JSON.parse(readFileSync(new URL("./fixtures/linear_schemas.json", import.meta.url), "utf8"));

const station = (id, workers = 1, mean = 2) =>
    ({ "id": id, "label": `Station ${id}`, "workers": workers, "service_time_minutes": { "distribution": "exponential", "mean": mean, "stddev": 1 } });

// a graph run: entrance -> s1 -> (s2 60% | s3 40%) -> s4 -> exit, unless other stations or routes are given
function graph(stations, routes)
{
    stations ??= [station("s1"), station("s2"), station("s3"), station("s4")];
    routes ??= [
        { "from": "entrance", "to": "s1", "percent": 100 },
        { "from": "s1", "to": "s2", "percent": 60 },
        { "from": "s1", "to": "s3", "percent": 40 },
        { "from": "s2", "to": "s4", "percent": 100 },
        { "from": "s3", "to": "s4", "percent": 100 },
        { "from": "s4", "to": "exit", "percent": 100 },
    ];
    return {
        "routing": "graph",
        "stations": stations,
        "routes": routes,
        "layout": { "s1": { "x": 0, "y": 0 } },
        "arrival_pattern": { "type": "consistent", "avg_arrivals_per_hour": 30 },
        "operating_hours": { "open": 9, "close": 12 },
        "constraints": { "max_total_workers": stations.reduce((a, s) => a + s["workers"], 0) },
        "simulation_settings": { "num_replications": 5, "random_seed": 7 },
    };
}

// the problems convert_check_schema reports for a schema (fails the test if it doesn't throw)
function problems(schema)
{
    try
    {
        convert_check_schema(schema);
    }
    catch (e)
    {
        return e.message;
    }
    assert.fail("expected the schema to be rejected");
}

// --- linear runs ---------------------------------------------------------------------------------------------------

test("every saved linear schema still converts, with a plain chain of routes and key equal to id", () =>
{
    for (const [name, schema] of Object.entries(LINEAR))
    {
        const out = convert_check_schema(schema);
        const n = out["stations"].length;
        assert.equal(n, schema["stations"].length, name);
        out["stations"].forEach((s, i) =>
        {
            assert.equal(s["id"], i, name);
            assert.equal(s["key"], i, name);
        });
        assert.deepEqual(out["entrance_next"], [{ "to": 0, "prob": 1 }], name);
        assert.deepEqual(out["next"], out["stations"].map((_, i) => [{ "to": i + 1, "prob": 1 }]), name);
    }
});

test("a schema with no routing, or an unknown one, is rejected", () =>
{
    const schema = structuredClone(LINEAR["test-1"]);
    delete schema["routing"];
    assert.match(problems(schema), /routing must be "linear" or "graph"/);
    schema["routing"] = "tree";
    assert.match(problems(schema), /routing must be "linear" or "graph" \(got "tree"\)/);
});

test("linear schemas still need number ids counting up from 0", () =>
{
    const schema = structuredClone(LINEAR["test-1"]);
    schema["stations"][0]["id"] = "s1";
    assert.match(problems(schema), /stations\[0\]\.id must be a non-negative integer/);
});

// --- graph runs that are fine --------------------------------------------------------------------------------------

test("a graph run converts: list order, string ids kept as key, percentages as fractions, Exit as index n", () =>
{
    const out = convert_check_schema(graph());
    assert.deepEqual(out["stations"].map((s) => [s["id"], s["key"], s["label"]]),
        [[0, "s1", "Station s1"], [1, "s2", "Station s2"], [2, "s3", "Station s3"], [3, "s4", "Station s4"]]);
    assert.deepEqual(out["entrance_next"], [{ "to": 0, "prob": 1 }]);
    assert.deepEqual(out["next"], [
        [{ "to": 1, "prob": 0.6 }, { "to": 2, "prob": 0.4 }],
        [{ "to": 3, "prob": 1 }],
        [{ "to": 3, "prob": 1 }],
        [{ "to": 4, "prob": 1 }],
    ]);
    // the layout is only for the editor
    assert.equal("layout" in out, false);
});

test("stations keep the schema's list order, whatever their ids", () =>
{
    const s = [station("zz"), station("aa")];
    const out = convert_check_schema(graph(s, [
        { "from": "entrance", "to": "zz", "percent": 100 },
        { "from": "zz", "to": "aa", "percent": 100 },
        { "from": "aa", "to": "exit", "percent": 100 },
    ]));
    assert.deepEqual(out["stations"].map((x) => x["key"]), ["zz", "aa"]);
    assert.deepEqual(out["next"], [[{ "to": 1, "prob": 1 }], [{ "to": 2, "prob": 1 }]]);
});

test("the Entrance can split straight between stations, and routes can skip ahead to the Exit", () =>
{
    const out = convert_check_schema(graph([station("a"), station("b")], [
        { "from": "entrance", "to": "a", "percent": 25 },
        { "from": "entrance", "to": "b", "percent": 75 },
        { "from": "a", "to": "b", "percent": 50 },
        { "from": "a", "to": "exit", "percent": 50 },
        { "from": "b", "to": "exit", "percent": 100 },
    ]));
    assert.deepEqual(out["entrance_next"], [{ "to": 0, "prob": 0.25 }, { "to": 1, "prob": 0.75 }]);
    assert.deepEqual(out["next"][0], [{ "to": 1, "prob": 0.5 }, { "to": 2, "prob": 0.5 }]);
});

test("typed decimals that add up to 100 are accepted, and the fractions add up to 1", () =>
{
    const out = convert_check_schema(graph([station("a"), station("b"), station("c")], [
        { "from": "entrance", "to": "a", "percent": 33.3 },
        { "from": "entrance", "to": "b", "percent": 33.3 },
        { "from": "entrance", "to": "c", "percent": 33.4 },
        { "from": "a", "to": "exit", "percent": 100 },
        { "from": "b", "to": "exit", "percent": 100 },
        { "from": "c", "to": "exit", "percent": 100 },
    ]));
    const total = out["entrance_next"].reduce((a, x) => a + x["prob"], 0);
    assert.ok(Math.abs(total - 1) < 1e-12, `fractions add up to ${total}`);
});

test("converting doesn't change the schema it was given", () =>
{
    const schema = graph();
    const copy = structuredClone(schema);
    convert_check_schema(schema);
    assert.deepEqual(schema, copy);
});

test("station details (workers, service time) are checked in graph runs too", () =>
{
    const s = [station("s1", -1), station("s2"), station("s3"), station("s4")];
    s[1]["service_time_minutes"]["mean"] = 0;
    s[2]["service_time_minutes"]["distribution"] = "normal";
    const message = problems(graph(s));
    assert.match(message, /stations\[0\]\.workers must be a non-negative integer/);
    assert.match(message, /stations\[1\]\.service_time_minutes\.mean must be > 0/);
    assert.match(message, /stations\[2\]\.service_time_minutes\.distribution must be/);
});

// --- graph runs that are rejected ----------------------------------------------------------------------------------

// each case: what to change in the good graph, and a message it must give
const BAD = [
    ["a number id", (g) => { g.stations[0].id = 1; }, /stations\[0\]\.id must be a non-empty string/],
    ["an empty id", (g) => { g.stations[0].id = ""; }, /stations\[0\]\.id must be a non-empty string/],
    ["a station called entrance", (g) => { g.stations[3].id = "entrance"; }, /stations\[3\]\.id can't be "entrance"/],
    ["a station called exit", (g) => { g.stations[3].id = "exit"; }, /stations\[3\]\.id can't be "exit"/],
    ["two stations with one id", (g) => { g.stations[3].id = "s2"; }, /stations\[3\]\.id "s2" is used by more than one station/],
    ["no routes list", (g) => { delete g.routes; }, /routes must be an array/],
    ["a route that isn't an object", (g) => { g.routes.push(null); }, /routes\[6\] must be an object/],
    ["a route out of the Exit", (g) => { g.routes.push({ from: "exit", to: "s1", percent: 100 }); }, /routes\[6\] leads out of the Exit/],
    ["a route from an unknown station", (g) => { g.routes[1].from = "nope"; }, /routes\[1\]\.from "nope" isn't "entrance" or a station id/],
    ["a route into the Entrance", (g) => { g.routes[5].to = "entrance"; }, /routes\[5\] leads back into the Entrance/],
    ["a route to an unknown station", (g) => { g.routes[3].to = "nope"; }, /routes\[3\]\.to "nope" isn't "exit" or a station id/],
    ["a route from a station to itself", (g) => { g.routes[5].to = "s4"; }, /routes\[5\] leads from station "s4" back to itself/],
    ["a percent that isn't a number", (g) => { g.routes[0].percent = "100"; }, /routes\[0\]\.percent must be a finite number/],
    ["a percent of NaN", (g) => { g.routes[0].percent = NaN; }, /routes\[0\]\.percent must be a finite number/],
    ["a percent of 0", (g) => { g.routes[1].percent = 0; }, /routes\[1\]\.percent must be more than 0 and at most 100 \(got 0\)/],
    ["a negative percent", (g) => { g.routes[1].percent = -10; }, /routes\[1\]\.percent must be more than 0/],
    ["a percent over 100", (g) => { g.routes[0].percent = 150; }, /routes\[0\]\.percent must be more than 0 and at most 100 \(got 150\)/],
    ["the same route twice", (g) => { g.routes.push({ from: "s2", to: "s4", percent: 100 }); }, /routes\[6\] repeats the route from station "s2" to station "s4"/],
    ["a station with no route out", (g) => { g.routes.splice(5, 1); }, /station "s4" has no route out/],
    ["an Entrance with no route out", (g) => { g.routes.splice(0, 1); }, /the Entrance has no route out/],
    ["percentages adding up to less than 100", (g) => { g.routes[2].percent = 30; }, /routes out of station "s1" add up to 90%, not 100%/],
    ["percentages adding up to more than 100", (g) => { g.routes[2].percent = 50; }, /routes out of station "s1" add up to 110%, not 100%/],
    ["percentages just short of 100", (g) => { g.routes[1].percent = 59.99; }, /routes out of station "s1" add up to/],
    ["a loop", (g) => { g.routes[5].to = "s1"; }, /the routes form a loop/],
    ["a station nothing leads to", (g) => { g.stations.push(station("s5")); g.routes.push({ from: "s5", to: "exit", percent: 100 }); g.constraints.max_total_workers++; }, /station "s5" can't be reached from the Entrance/],
];

for (const [what, change, expected] of BAD)
{
    test(`a graph run with ${what} is rejected`, () =>
    {
        const g = graph();
        change(g);
        assert.match(problems(g), expected);
    });
}

test("a loop that the Entrance can't reach is still caught", () =>
{
    const g = graph();
    g.stations.push(station("x"), station("y"));
    g.routes.push({ from: "x", to: "y", percent: 100 }, { from: "y", to: "x", percent: 100 });
    g.constraints.max_total_workers += 2;
    assert.match(problems(g), /the routes form a loop/);
});

test("a longer loop through several stations is caught", () =>
{
    const g = graph();
    // s4 -> exit 50%, s4 -> s1 50%: s1 -> s2 -> s4 -> s1
    g.routes[5].percent = 50;
    g.routes.push({ from: "s4", to: "s1", percent: 50 });
    assert.match(problems(g), /the routes form a loop/);
});

test("every problem is listed at once", () =>
{
    const g = graph();
    g.routes[0].percent = 150;
    g.routes[1].to = "nope";
    g.routes.splice(5, 1);
    const message = problems(g);
    assert.match(message, /routes\[0\]\.percent must be more than 0/);
    assert.match(message, /routes\[1\]\.to "nope"/);
    assert.match(message, /station "s4" has no route out/);
});

// --- a straight line written as a graph runs exactly like the linear run ------------------------------------------

// the same run as a graph: stations in id order, each leading to the next
function as_graph(linear)
{
    const sorted = [...linear["stations"]].sort((a, b) => a["id"] - b["id"]);
    const ids = sorted.map((s) => `st${s["id"]}`);
    const g = structuredClone(linear);
    g["routing"] = "graph";
    g["stations"] = sorted.map((s, i) => ({ ...structuredClone(s), "id": ids[i] }));
    g["routes"] = [{ "from": "entrance", "to": ids[0], "percent": 100 }];
    ids.forEach((id, i) => g["routes"].push({ "from": id, "to": ids[i + 1] ?? "exit", "percent": 100 }));
    return g;
}

test("a straight line written as a graph gives exactly the same days as the linear run", () =>
{
    for (const [name, schema] of Object.entries(LINEAR))
    {
        const linear = convert_check_schema(schema);
        const g = convert_check_schema(as_graph(schema));
        for (const offset of [0, 1, 2])
        {
            const seed = linear["simulation_settings"]["random_seed"] + offset;
            assert.equal(day_text(simulate_day(g, seed)), day_text(simulate_day(linear, seed)), `${name}, seed ${seed}`);
        }
    }
});

test("a straight line written as a graph gives exactly the same optimizer results as the linear run", () =>
{
    for (const name of ["test-2", "one-station", "led-first-and-last", "shuffled-ids", "example: Saturday pantry"])
    {
        const schema = structuredClone(LINEAR[name]);
        schema["simulation_settings"]["num_replications"] = 10;
        assert.deepEqual(run_optimizer(convert_check_schema(as_graph(schema))), run_optimizer(convert_check_schema(schema)), name);
    }
});
