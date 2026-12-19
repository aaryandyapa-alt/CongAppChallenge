// Checks that the engine runs branching (graph) runs correctly: customers follow real routes, splits come out at the
// percentages given, skipped stations stay untouched, and routes never depend on staffing.

import assert from "node:assert/strict";
import { test } from "node:test";

import convert_check_schema from "../src/convert_check_schema.js";
import run_optimizer, { run_optimizer_steps } from "../src/optimization.js";
import { simulate_day } from "./helpers/linear_baseline.mjs";

const station = (id, workers = 2, mean = 2) =>
    ({ "id": id, "label": id, "workers": workers, "service_time_minutes": { "distribution": "lognormal", "mean": mean, "stddev": 1 } });

/*
 * entrance ─┬─ 80% ─> greet ─┬─ 60% ─> food ──┬─────────────> checkout ──> exit
 *           │                └─ 40% ─> clothes ┘ (30% exit)       ^
 *           └─ 20% ──────────────────────────────────────────────┘
 * (clothes: 70% to checkout, 30% straight to the Exit; "self" is customer-led, 10% of food goes there first)
 */
function pantry(workers = { greet: 2, food: 3, clothes: 2, self: 0, checkout: 2 })
{
    const stations = Object.entries(workers).map(([id, w]) => station(id, w));
    return {
        "routing": "graph",
        "stations": stations,
        "routes": [
            { "from": "entrance", "to": "greet", "percent": 80 },
            { "from": "entrance", "to": "checkout", "percent": 20 },
            { "from": "greet", "to": "food", "percent": 60 },
            { "from": "greet", "to": "clothes", "percent": 40 },
            { "from": "food", "to": "checkout", "percent": 90 },
            { "from": "food", "to": "self", "percent": 10 },
            { "from": "self", "to": "checkout", "percent": 100 },
            { "from": "clothes", "to": "checkout", "percent": 70 },
            { "from": "clothes", "to": "exit", "percent": 30 },
            { "from": "checkout", "to": "exit", "percent": 100 },
        ],
        "arrival_pattern": { "type": "bursty", "avg_arrivals_per_hour": 60, "peak_time": 11, "burst_frac": 0.5 },
        "operating_hours": { "open": 9, "close": 15 },
        "constraints": { "max_total_workers": Object.values(workers).reduce((a, b) => a + b, 0) },
        "simulation_settings": { "num_replications": 6, "random_seed": 99 },
    };
}

const IDX = { greet: 0, food: 1, clothes: 2, self: 3, checkout: 4 };
const EXIT = 5;

// the stations a customer visited (had a start time at), in the order they visited them
function visited(c)
{
    return Object.keys(c.service_times).map(Number)
        .filter((s) => c.service_times[s]["start"] !== null)
        .sort((a, b) => c.service_times[a]["queue"] - c.service_times[b]["queue"]);
}

// the route the engine chose for a customer, as station positions (without the Exit)
function route(c)
{
    const out = [];
    for (let pos = c.first; pos !== EXIT; pos = c.next[pos])
        out.push(pos);
    return out;
}

// many days of the pantry run, on consecutive seeds
function days(schema, count = 20)
{
    const converted = convert_check_schema(schema);
    const seed = converted["simulation_settings"]["random_seed"];
    return Array.from({ length: count }, (_, i) => simulate_day(converted, seed + i));
}

test("every customer follows a real route, visiting each station on it once, in order, and nothing else", () =>
{
    const converted = convert_check_schema(pantry());
    const allowed = (from, to) => (from === -1 ? converted["entrance_next"] : converted["next"][from]).some((x) => x["to"] === to);
    let customers = 0;
    for (const day of days(pantry()))
    {
        for (const c of Object.values(day["customers"]))
        {
            customers++;
            const r = route(c);
            // each step of the route is a route in the schema
            [-1, ...r].forEach((from, i) => assert.ok(allowed(from, r[i] ?? EXIT), `no route ${from} -> ${r[i] ?? EXIT}`));
            assert.equal(new Set(r).size, r.length, "a station visited twice");
            // the stations with times are exactly the route, in the same order
            assert.deepEqual(visited(c), r);
            // and the customer moves on the moment they finish one station
            for (let i=1; i<r.length; i++)
                assert.equal(c.service_times[r[i]]["queue"], c.service_times[r[i - 1]]["end"]);
            if (r.length === 0)
                assert.equal(c.departure_time, c.arrival_time);
            else
            {
                assert.equal(c.service_times[r[0]]["queue"], c.arrival_time);
                assert.equal(c.departure_time, c.service_times[r.at(-1)]["end"]);
            }
        }
    }
    assert.ok(customers > 5000, `only ${customers} customers`);
});

test("stations a customer skips keep no queue, start or end time", () =>
{
    for (const day of days(pantry(), 5))
    {
        for (const c of Object.values(day["customers"]))
        {
            const on_route = new Set(route(c));
            for (const [s, t] of Object.entries(c.service_times))
            {
                if (on_route.has(Number(s)))
                    continue;
                assert.deepEqual([t["queue"], t["start"], t["end"]], [null, null, null]);
                // the service length is still drawn, so every customer uses the same number of service draws
                assert.ok(t["service_length"] > 0);
            }
        }
    }
});

test("splits come out close to the percentages given", () =>
{
    const count = { entrance_greet: 0, entrance: 0, greet_food: 0, greet: 0, food_self: 0, food: 0, clothes_exit: 0, clothes: 0 };
    for (const day of days(pantry(), 40))
    {
        for (const c of Object.values(day["customers"]))
        {
            count.entrance++;
            if (c.first === IDX.greet)
                count.entrance_greet++;
            const r = route(c);
            if (r.includes(IDX.greet))
            {
                count.greet++;
                if (c.next[IDX.greet] === IDX.food)
                    count.greet_food++;
            }
            if (r.includes(IDX.food))
            {
                count.food++;
                if (c.next[IDX.food] === IDX.self)
                    count.food_self++;
            }
            if (r.includes(IDX.clothes))
            {
                count.clothes++;
                if (c.next[IDX.clothes] === EXIT)
                    count.clothes_exit++;
            }
        }
    }
    // with thousands of customers per split, these are many standard errors wide, but still tight enough to catch a
    // split being swapped or ignored
    const near = (hits, total, p) => assert.ok(Math.abs(hits / total - p) < 0.025, `${hits}/${total} is not near ${p}`);
    near(count.entrance_greet, count.entrance, 0.8);
    near(count.greet_food, count.greet, 0.6);
    near(count.food_self, count.food, 0.1);
    near(count.clothes_exit, count.clothes, 0.3);
});

test("the same seed always gives the same routes and times", () =>
{
    const a = days(pantry(), 3);
    const b = days(pantry(), 3);
    assert.deepEqual(a, b);
});

test("different seeds give different routes", () =>
{
    const [a, b] = days(pantry(), 2);
    const routes = (day) => Object.values(day["customers"]).slice(0, 50).map((c) => route(c).join(","));
    assert.notDeepEqual(routes(a), routes(b));
});

test("changing the staffing never changes arrivals, routes or service lengths", () =>
{
    const staffings = [
        { greet: 2, food: 3, clothes: 2, self: 0, checkout: 2 },
        { greet: 1, food: 1, clothes: 1, self: 0, checkout: 6 },
        { greet: 5, food: 2, clothes: 1, self: 0, checkout: 1 },
    ];
    const plan = (day) => Object.values(day["customers"]).map((c) =>
        [c.id, c.arrival_time, c.first, c.next, Object.values(c.service_times).map((t) => t["service_length"])]);
    for (let seed = 0; seed < 5; seed++)
    {
        const [first, ...rest] = staffings.map((w) => plan(simulate_day(convert_check_schema(pantry(w)), seed)));
        for (const other of rest)
            assert.deepEqual(other, first, `seed ${seed}`);
    }
});

test("changing the route percentages never changes arrivals or service lengths (routes have their own random stream)", () =>
{
    // (the Entrance split, so customers' routes change length and make different numbers of random choices)
    const other = pantry();
    other["routes"][0]["percent"] = 50;   // entrance -> greet
    other["routes"][1]["percent"] = 50;   // entrance -> checkout
    other["routes"][2]["percent"] = 25;   // greet -> food
    other["routes"][3]["percent"] = 75;   // greet -> clothes
    const draws = (day) => Object.values(day["customers"]).map((c) =>
        [c.id, c.arrival_time, Object.values(c.service_times).map((t) => t["service_length"])]);
    for (let seed = 0; seed < 5; seed++)
    {
        const a = simulate_day(convert_check_schema(pantry()), seed);
        const b = simulate_day(convert_check_schema(other), seed);
        assert.deepEqual(draws(b), draws(a), `seed ${seed}`);
    }
});

test("a customer-led station on a branch serves with no wait", () =>
{
    for (const day of days(pantry(), 5))
    {
        for (const c of Object.values(day["customers"]))
        {
            const t = c.service_times[IDX.self];
            if (t["start"] !== null)
                assert.equal(t["start"], t["queue"]);
        }
    }
});

test("customers who go straight from the Entrance to the Exit leave the moment they arrive", () =>
{
    const schema = pantry();
    schema["routes"][1]["to"] = "exit";   // the 20% that went straight to checkout now leave
    let straight = 0;
    for (const day of days(schema, 5))
    {
        for (const c of Object.values(day["customers"]))
        {
            if (c.first === EXIT)
            {
                straight++;
                assert.equal(c.departure_time, c.arrival_time);
                assert.ok(Object.values(c.service_times).every((t) => t["start"] === null));
            }
        }
    }
    assert.ok(straight > 100, `only ${straight} customers went straight out`);
});

test("per-station totals only count the customers who visited", () =>
{
    for (const day of days(pantry(), 5))
    {
        const busy = new Array(5).fill(0);
        for (const c of Object.values(day["customers"]))
        {
            for (const [s, t] of Object.entries(c.service_times))
            {
                if (t["start"] !== null)
                    busy[s] += t["end"] - t["start"];
            }
        }
        day["stations"].forEach((s, i) =>
        {
            if (s["workers"] > 0)
                assert.ok(Math.abs(s["busy"] - busy[i]) < 1e-6, `station ${i}: ${s["busy"]} vs ${busy[i]}`);
        });
    }
});

test("the optimizer runs on a branching run and gives sensible results", () =>
{
    const converted = convert_check_schema(pantry());
    const result = run_optimizer(converted);
    assert.deepEqual(Object.keys(result).sort(), ["balance", "current", "mean_wait", "p90_wait"]);
    for (const [goal, r] of Object.entries(result))
    {
        assert.equal(r["workers"].length, 5, goal);
        assert.equal(r["workers"][IDX.self], 0, `${goal}: the customer-led station got workers`);
        assert.equal(r["workers"].reduce((a, b) => a + b, 0), 9, goal);
        for (const key of ["mean_wait", "p90_wait", "balance"])
            assert.ok(Number.isFinite(r["metrics"][key]) && r["metrics"][key] >= 0, `${goal}.${key} = ${r["metrics"][key]}`);
        assert.equal(r["metrics"]["utilization"][IDX.self], null, goal);
    }
    assert.deepEqual(result["current"]["workers"], [2, 3, 2, 0, 2]);
    assert.ok(result["mean_wait"]["metrics"]["mean_wait"] <= result["current"]["metrics"]["mean_wait"] + 1e-9);
});

test("the optimizer's step-by-step version gives the same result on a branching run", () =>
{
    const converted = convert_check_schema(pantry());
    const steps = run_optimizer_steps(structuredClone(converted));
    let last;
    for (let step = steps.next(); ; step = steps.next())
    {
        if (step.done)
        {
            last = step.value;
            break;
        }
    }
    assert.deepEqual(last, run_optimizer(converted));
});

test("with plenty of workers everywhere, a branching run has almost no waiting", () =>
{
    const schema = pantry({ greet: 20, food: 20, clothes: 20, self: 0, checkout: 20 });
    const result = run_optimizer(convert_check_schema(schema));
    assert.ok(result["current"]["metrics"]["mean_wait"] < 0.01, `mean wait ${result["current"]["metrics"]["mean_wait"]}`);
});
