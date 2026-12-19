// Records what the simulation does for straight-line ("linear") runs, so later engine changes can be checked against it.
//
// Writes:
//   tests/fixtures/linear_schemas.json   - the input runs (frozen copies, so editing a preset later doesn't move the goalposts)
//   tests/fixtures/linear_baseline.json  - for each run: a fingerprint of every simulated day, and the full optimizer result
//
// ONLY re-run this when an engine change is MEANT to change linear results, and say so in the PR. The point of the
// baseline is that ordinary changes (like adding branching routes) leave every linear result exactly as it was.
//
//   node tests/tools/make_linear_baseline.mjs            (re-records the baseline from the current schemas file)
//   node tests/tools/make_linear_baseline.mjs --schemas  (also re-freezes the schemas from the app's current sources)

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { linear_day_digest, linear_optimizer_cases } from "../helpers/linear_baseline.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const fixtures = join(here, "..", "fixtures");
mkdirSync(fixtures, { recursive: true });
const schemas_path = join(fixtures, "linear_schemas.json");
const baseline_path = join(fixtures, "linear_baseline.json");

const read_json = (p) => JSON.parse(readFileSync(p, "utf8"));

async function freeze_schemas()
{
    const { EXAMPLE_RUNS } = await import("../../src/lib/example_runs.js");
    const station = (id, label, workers, mean) =>
        ({ "id": id, "label": label, "workers": workers, "service_time_minutes": { "distribution": "lognormal", "mean": mean, "stddev": mean * 0.4 } });
    const base = (stations, extra) => Object.assign({
        "stations": stations,
        "routing": "linear",
        "arrival_pattern": { "type": "consistent", "avg_arrivals_per_hour": 20 },
        "operating_hours": { "open": 9, "close": 13 },
        "constraints": { "max_total_workers": stations.reduce((a, s) => a + s["workers"], 0) },
        "simulation_settings": { "num_replications": 20, "random_seed": 42 },
    }, extra);

    const runs = {
        // the repo's own test runs (test-2 is also the sample run and the Small preset)
        "test-1": read_json(join(root, "runs", "test-1", "input_schema.json")),
        "test-2": read_json(join(root, "runs", "test-2", "input_schema.json")),
        // copies of the Medium and Large developer presets (src/lib/dev_presets.js)
        "medium": {
            "stations": [
                station(0, "Check-in", 2, 3), station(1, "Intake", 3, 6), station(2, "Self-serve shelves", 0, 8),
                station(3, "Produce", 4, 7), station(4, "Dairy", 3, 4), station(5, "Checkout", 3, 5),
            ],
            "routing": "linear",
            "arrival_pattern": { "type": "bursty", "avg_arrivals_per_hour": 25, "peak_time": 12, "burst_frac": 0.5 },
            "operating_hours": { "open": 9, "close": 17 },
            "constraints": { "max_total_workers": 15 },
            "simulation_settings": { "num_replications": 50, "random_seed": 42 },
        },
        "large": {
            "stations": [
                station(0, "Greeting", 2, 2), station(1, "Check-in", 3, 4), station(2, "Intake", 4, 6), station(3, "Self-serve shelves", 0, 10),
                station(4, "Produce", 4, 5), station(5, "Dairy", 3, 4), station(6, "Bread", 3, 3), station(7, "Hygiene items", 3, 4),
                station(8, "Packing", 4, 5), station(9, "Checkout", 4, 4),
            ],
            "routing": "linear",
            "arrival_pattern": { "type": "bursty", "avg_arrivals_per_hour": 35, "peak_time": 13, "burst_frac": 0.6 },
            "operating_hours": { "open": 8, "close": 18 },
            "constraints": { "max_total_workers": 30 },
            "simulation_settings": { "num_replications": 50, "random_seed": 42 },
        },
        // edge cases
        "one-station": base([station(0, "Desk", 2, 5)]),
        "all-customer-led": base([station(0, "Shelves", 0, 6), station(1, "Bags", 0, 2)]),
        "led-first-and-last": base([station(0, "Shelves", 0, 6), station(1, "Checkout", 2, 3), station(2, "Bags", 0, 2)]),
        "exponential-mix": base([
            { "id": 0, "label": "A", "workers": 1, "service_time_minutes": { "distribution": "exponential", "mean": 2 } },
            { "id": 1, "label": "B", "workers": 2, "service_time_minutes": { "distribution": "lognormal", "mean": 5, "stddev": 0 } },
            { "id": 2, "label": "C", "workers": 1, "service_time_minutes": { "distribution": "exponential", "mean": 3 } },
        ]),
        // stations listed out of id order (the converter sorts them)
        "shuffled-ids": base([station(2, "Third", 1, 2), station(0, "First", 2, 4), station(1, "Second", 1, 3)]),
        "busy-bursty": base([station(0, "Intake", 1, 4), station(1, "Pantry", 2, 6)],
            { "arrival_pattern": { "type": "bursty", "avg_arrivals_per_hour": 28, "peak_time": 11, "burst_frac": 0.8 } }),
    };
    // the example runs (Settings > Developer > Add example runs)
    for (const run of EXAMPLE_RUNS)
        runs["example: " + run.name] = run.schema;
    return runs;
}

const refreeze = process.argv.includes("--schemas");
const schemas = refreeze ? await freeze_schemas() : read_json(schemas_path);
if (refreeze)
    writeFileSync(schemas_path, JSON.stringify(schemas, null, 2) + "\n");

const started = Date.now();
const baseline = { "days": {}, "optimizer": {} };
for (const [name, schema] of Object.entries(schemas))
{
    baseline["days"][name] = linear_day_digest(schema);
    for (const c of linear_optimizer_cases(schema))
        baseline["optimizer"][name + " | " + c.key] = c.run();
    console.log("recorded", name);
}
writeFileSync(baseline_path, JSON.stringify(baseline, null, 2) + "\n");
console.log(`done in ${((Date.now() - started) / 1000).toFixed(1)} s`);
