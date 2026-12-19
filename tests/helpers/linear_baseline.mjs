// How linear runs are fingerprinted, shared by tests/tools/make_linear_baseline.mjs (which records the baseline) and
// tests/linear_regression.test.mjs (which checks the engine still matches it).

import { createHash } from "node:crypto";

import convert_check_schema from "../../src/convert_check_schema.js";
import run_optimizer from "../../src/optimization.js";
import run_simulation from "../../src/simulation_engine.js";

// the days fingerprinted for each run: its own seed and the 11 after it, plus a few far-off seeds
export const DAY_SEED_OFFSETS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 1000, 31337, -5];

// numbers exactly as JSON writes them (shortest form that reads back to the same double), with Infinity spelled out
const num = (v) => v === Infinity ? "Infinity" : v;

/**
 * Every time the simulation produced for one day, as text: per customer (in id order) the arrival and departure,
 * then per station (in id order) the service length and the queue, start and end times; then per station the
 * workers, busy minutes, first start and last end.
 * Only these times are included, so adding other fields to customers (like a route) doesn't change the fingerprint.
 */
export function day_text(day)
{
    const customer_ids = Object.keys(day["customers"]).map(Number).sort((a, b) => a - b);
    const rows = customer_ids.map((id) =>
    {
        const c = day["customers"][id];
        const station_ids = Object.keys(c.service_times).map(Number).sort((a, b) => a - b);
        const stations = station_ids.map((s) =>
        {
            const t = c.service_times[s];
            return [s, num(t["service_length"]), num(t["queue"]), num(t["start"]), num(t["end"])];
        });
        return [id, num(c.arrival_time), num(c.departure_time), stations];
    });
    const stations = day["stations"].map((s) => [s["workers"], num(s["busy"]), num(s["earliest"]), num(s["latest"])]);
    return JSON.stringify([rows, stations]);
}

// one day of a converted run, on the given seed
export function simulate_day(converted, seed)
{
    const input = structuredClone(converted);
    input["simulation_settings"]["random_seed"] = seed;
    return run_simulation(input);
}

/**
 * The fingerprint of every day in DAY_SEED_OFFSETS, plus each day's customer count, so a mismatch says which day.
 * @returns {Object<string, {customers: number, sha256: string}>} keyed by seed
 */
export function linear_day_digest(schema)
{
    const converted = convert_check_schema(schema);
    const own_seed = converted["simulation_settings"]["random_seed"];
    const out = {};
    for (const offset of DAY_SEED_OFFSETS)
    {
        const seed = own_seed + offset;
        const day = simulate_day(converted, seed);
        out[seed] = {
            customers: Object.keys(day["customers"]).length,
            sha256: createHash("sha256").update(day_text(day)).digest("hex"),
        };
    }
    return out;
}

/**
 * The optimizer runs recorded for each schema: its own settings, and a second seed with fewer replications.
 * run() returns the result as JSON would store it (output.json), so it compares exactly with the saved baseline.
 */
export function linear_optimizer_cases(schema)
{
    const as_saved = (result) => JSON.parse(JSON.stringify(result));
    const other = structuredClone(schema);
    other["simulation_settings"] = { "num_replications": 10, "random_seed": 1234 };
    return [
        { key: "own settings", run: () => as_saved(run_optimizer(convert_check_schema(schema))) },
        { key: "seed 1234, 10 reps", run: () => as_saved(run_optimizer(convert_check_schema(other))) },
    ];
}
