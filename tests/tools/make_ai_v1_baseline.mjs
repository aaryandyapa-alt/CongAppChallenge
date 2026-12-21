// Records what the AI extraction does today for requests WITHOUT a version (the closed-testing app's requests), so
// tests/ai_extraction.test.mjs can check they stay exactly the same once branching routes are added for newer apps.
// Run once, before changing src/lib/ai_extraction.js:
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/tools/make_ai_v1_baseline.mjs
// It writes tests/fixtures/ai_v1_baseline.json. Never re-run it to make a failing test pass.

import { writeFileSync } from "node:fs";

import { build_user_message, check_answers, EXTRACTION_SCHEMA, extraction_to_schema, SYSTEM_PROMPT } from "../../src/lib/ai_extraction.js";
import { AI_V1_EXTRACTIONS, AI_V1_BODIES } from "../helpers/ai_cases.mjs";

const baseline = {
    system_prompt: SYSTEM_PROMPT,
    extraction_schema: EXTRACTION_SCHEMA,
    // extraction -> what the phone gets back
    outputs: AI_V1_EXTRACTIONS.map((extraction) => extraction_to_schema(extraction)),
    // request body -> the problem reported (or null), and the user message when it's usable
    requests: AI_V1_BODIES.map((body) =>
    {
        const problem = check_answers(body);
        return { problem: problem, message: problem === null ? build_user_message(body["answers"]) : null };
    }),
};

writeFileSync(new URL("../fixtures/ai_v1_baseline.json", import.meta.url), JSON.stringify(baseline, null, 2) + "\n");
console.log(`wrote ${baseline.outputs.length} outputs and ${baseline.requests.length} requests`);
