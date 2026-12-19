// Straight-line ("linear") runs must simulate EXACTLY as they did before branching routes were added: the same time
// for every customer at every station on every day, and the same optimizer results to the last digit.
// The expected values were recorded from the engine before any branching change (tests/tools/make_linear_baseline.mjs).
// If this fails, the engine changed linear results: find out why before changing anything else.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { linear_day_digest, linear_optimizer_cases } from "./helpers/linear_baseline.mjs";

const read_json = (name) => JSON.parse(readFileSync(new URL("./fixtures/" + name, import.meta.url), "utf8"));
const schemas = read_json("linear_schemas.json");
const baseline = read_json("linear_baseline.json");

test("the baseline covers every frozen run", () =>
{
    assert.deepEqual(Object.keys(baseline["days"]).sort(), Object.keys(schemas).sort());
    assert.ok(Object.keys(schemas).length >= 17);
});

for (const [name, schema] of Object.entries(schemas))
{
    test(`linear days are unchanged: ${name}`, () =>
    {
        assert.deepEqual(linear_day_digest(schema), baseline["days"][name]);
    });

    for (const c of linear_optimizer_cases(schema))
    {
        test(`linear optimizer result is unchanged: ${name} (${c.key})`, () =>
        {
            assert.deepEqual(c.run(), baseline["optimizer"][name + " | " + c.key]);
        });
    }
}
