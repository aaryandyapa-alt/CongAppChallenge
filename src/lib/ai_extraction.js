"use strict";

import { ENTRANCE, EXIT } from "./flow.js";
import { BURST_FRACS, VARIANCE_RATIOS } from "./form_to_schema.js";
import { QUESTIONS } from "./questions.js";

/**
 * The AI extraction, minus the network call: what the model is told, the JSON shape it must answer in, checks on
 * the request, and turning the model's answer into the input schema the app uses.
 * Used only by the server route src/app/api/extract+api.js (no API key or secret here); kept separate so it can be
 * tested without calling the AI.
 *
 * The model fills a simple "extraction" (station names, minutes, Low/Medium/High variance, clock times), which is
 * easier for it to get right than our input schema; extraction_to_schema then converts it, using the same
 * Low/Medium/High values as the rest of the app.
 *
 * Two versions, picked by the request's "version" (see request_version):
 *   1 - no version sent: apps from before branching routes. Always a straight line ("linear"), exactly as before;
 *       tests/ai_extraction.test.mjs checks it against a recording made before version 2 existed.
 *   2 - apps that can show branching routes. The model may also say where people go after each step; if it
 *       describes no branching, the answer is the same straight line version 1 gives.
 */

// the five answers the phone sends, in question order
export { QUESTIONS };
// the first version whose answers can have branching routes
export const ROUTES_VERSION = 2;
export const ANSWER_KEYS = QUESTIONS.map((q) => q.key);
// the same limit as the answer boxes on the questions screen
export const MAX_ANSWER_LENGTH = 1000;

// a JSON schema value that may also be null (the model uses null for anything it can't tell)
const or_null = (schema) => ({ anyOf: [schema, { type: "null" }] });
const LEVEL = { type: "string", enum: ["low", "medium", "high"] };

// the shape the model must answer in (structured outputs: every object needs additionalProperties false)
export const EXTRACTION_SCHEMA = {
    type: "object",
    additionalProperties: false,
    required: ["stations", "arrival_type", "arrivals_per_hour", "peak_time", "burst_level", "open_time", "close_time"],
    properties: {
        stations: or_null({
            type: "array",
            items: {
                type: "object",
                additionalProperties: false,
                required: ["name", "customer_led", "workers", "minutes", "variance"],
                properties: {
                    name: or_null({ type: "string" }),
                    customer_led: or_null({ type: "boolean" }),
                    workers: or_null({ type: "integer" }),
                    minutes: or_null({ type: "number" }),
                    variance: or_null(LEVEL),
                },
            },
        }),
        arrival_type: or_null({ type: "string", enum: ["consistent", "bursty"] }),
        arrivals_per_hour: or_null({ type: "number" }),
        peak_time: or_null({ type: "number" }),
        burst_level: or_null(LEVEL),
        open_time: or_null({ type: "number" }),
        close_time: or_null({ type: "number" }),
    },
};

export const SYSTEM_PROMPT = `You turn a food bank, pantry or clinic's description of how people move through their site into structured data for a queue simulation.

The staff answered five questions in their own words. Fill in the JSON from what they said or clearly implied. If something wasn't said and can't be reasonably inferred, use null rather than guessing; staff will review every value afterwards, and blanks are shown to them for checking.

- stations: the steps a person goes through, in order. Use null if no steps were described at all.
  - name: a short name for the step, like "Intake" or "Groceries".
  - customer_led: true if people do this step themselves with no worker (like picking items from shelves), false if workers serve them.
  - workers: how many people work at this step (a whole number). Use 0 for customer-led steps.
  - minutes: about how long one person spends at this step, in minutes. If a range is given, use the middle.
  - variance: how much that time varies from person to person: "low" (pretty consistent), "medium" (varies some) or "high" (varies a lot).
- arrival_type: "bursty" if they mention a busier time of day, "consistent" if they say it's about the same all day, null if they don't say.
- arrivals_per_hour: about how many people come in per hour on average. If a range is given, use the middle.
- peak_time: the busiest time of day, only for bursty arrivals, as hours since midnight on a 24-hour clock (1:30 PM is 13.5).
- burst_level: how much busier the busiest time is: "low" (a little busier), "medium" (noticeably busier) or "high" (much busier). Only for bursty arrivals.
- open_time and close_time: opening and closing time, as hours since midnight on a 24-hour clock (9 AM is 9, 4:30 PM is 16.5).`;

// --- version 2: the same, plus where people go after each step --------------------------------------------------

// one way out of a step (or in from the door): to a step by its name, or "leave"
// (names, not numbers: the model mixed up step numbers, sending people out instead of on to a later step)
export const LEAVE = "leave";
const ROUTE = {
    type: "object",
    additionalProperties: false,
    required: ["to", "percent"],
    properties: {
        to: { type: "string" },
        percent: or_null({ type: "number" }),
    },
};
const ROUTE_LIST = or_null({ type: "array", items: ROUTE });

// version 1's shape with goes_to on each station and first_steps at the top
const STATION_V1 = EXTRACTION_SCHEMA.properties.stations.anyOf[0].items;
export const EXTRACTION_SCHEMA_ROUTES = {
    ...EXTRACTION_SCHEMA,
    required: [...EXTRACTION_SCHEMA.required, "first_steps"],
    properties: {
        ...EXTRACTION_SCHEMA.properties,
        stations: or_null({
            type: "array",
            items: {
                ...STATION_V1,
                required: [...STATION_V1.required, "goes_to"],
                properties: { ...STATION_V1.properties, goes_to: ROUTE_LIST },
            },
        }),
        first_steps: ROUTE_LIST,
    },
};

// version 1's text with "in order" loosened, and the two new fields explained
function with_routes(prompt)
{
    const steps_line = "- stations: the steps a person goes through, in order. Use null if no steps were described at all.";
    const variance_line = `  - variance: how much that time varies from person to person: "low" (pretty consistent), "medium" (varies some) or "high" (varies a lot).`;
    // a change to version 1's text must not quietly leave version 2 without its route instructions
    if (!prompt.includes(steps_line) || !prompt.includes(variance_line))
        throw new Error("SYSTEM_PROMPT changed: update with_routes in ai_extraction.js");
    return prompt
        .replace(steps_line, "- stations: the steps a person goes through, in the order most people meet them. Use null if no steps were described at all.")
        .replace(variance_line, variance_line + `
  - goes_to: where people go after this step, only if they said or clearly implied that not everyone goes on to the next step in your list (for example "some go to clothing, the rest go straight to checkout", or "people who need a form see the caseworker"). A list of { to, percent }: to is the name of the step they go to, written exactly as in its name field, or "leave" if they leave; percent is the share of people who go that way, if they said or clearly implied it ("about a third" is 33), otherwise null. Use null when everyone goes on to the next step (or leaves, after the last one). Ways out never lead back to an earlier step. If people's paths split anywhere, fill goes_to for every step, the last one too (with "leave"), since the next step in your list may not be where they go.`) + `
- first_steps: where people go first, in the same form as goes_to, only if not everyone starts at the first step in your list; otherwise null.`;
}
export const SYSTEM_PROMPT_ROUTES = with_routes(SYSTEM_PROMPT);

/**
 * Which version of the extraction the request asks for: ROUTES_VERSION or later if it says so, 1 otherwise
 * (apps from before branching routes send no version).
 */
export function request_version(body)
{
    const v = body?.["version"];
    return Number.isInteger(v) && v >= ROUTES_VERSION ? ROUTES_VERSION : 1;
}

// what the model is told and the shape it answers in, for a version
export function extraction_setup(version)
{
    return version >= ROUTES_VERSION
        ? { system: SYSTEM_PROMPT_ROUTES, schema: EXTRACTION_SCHEMA_ROUTES }
        : { system: SYSTEM_PROMPT, schema: EXTRACTION_SCHEMA };
}

/**
 * Checks the request body the phone sent.
 * @returns {string|null} A problem to report, or null if the answers are usable.
 */
export function check_answers(body)
{
    const answers = body?.["answers"];
    if (typeof answers !== "object" || answers === null)
        return "Expected { answers: { steps, workers, times, arrivals, hours } }.";
    for (const key of ANSWER_KEYS)
    {
        if (typeof answers[key] !== "string")
            return `answers.${key} must be text.`;
        if (answers[key].length > MAX_ANSWER_LENGTH)
            return `answers.${key} is too long (at most ${MAX_ANSWER_LENGTH} characters).`;
    }
    if (answers["steps"].trim() === "")
        return "answers.steps is needed.";
    return null;
}

// the user message: each question with its answer
export function build_user_message(answers)
{
    return QUESTIONS.map((q, i) => `${i + 1}. ${q.text}\n${answers[q.key].trim() || "(no answer)"}`).join("\n\n");
}

const is_number = (v) => typeof v === "number" && Number.isFinite(v);
// a time of day in hours, or null if it isn't one
const time_or_null = (v) => is_number(v) && v >= 0 && v <= 24 ? v : null;

/**
 * Turns the model's extraction into the input schema (the format of runs/test-1/input_schema.json), with null for
 * anything unknown, plus the list of fields left null. The app stars null fields when it loads this (schema_to_form).
 *
 * Version 2 answers that describe branching come back as a "graph" schema instead (see with_graph_routes); without
 * branching, every version gives the same straight line.
 *
 * @param {object} extraction - The model's answer, in the shape extraction_setup(version) gave it.
 * @param {number} version - From request_version; 1 if left out.
 * @returns {{schema: object, missing_fields: string[]}}
 */
export function extraction_to_schema(extraction, version = 1)
{
    const result = linear_schema(extraction);
    if (version < ROUTES_VERSION || result.schema["stations"] === null)
        return result;
    return with_graph_routes(result, extraction);
}

// version 1's conversion, untouched: always a straight line
function linear_schema(extraction)
{
    const missing = [];
    // records the field as missing when the value is null
    const track = (value, path) =>
    {
        if (value === null || value === undefined)
            missing.push(path);
        return value ?? null;
    };

    // no stations came back: the app starts every page blank (every other field depends on the stations)
    const stations_in = Array.isArray(extraction?.["stations"]) ? extraction["stations"] : [];
    if (stations_in.length === 0)
        return { schema: { "stations": null }, missing_fields: ["stations"] };

    const stations = stations_in.map((s, i) =>
    {
        const p = `stations[${i}]`;
        const customer_led = s?.["customer_led"] === true;
        const workers = customer_led ? 0 : (Number.isInteger(s?.["workers"]) && s["workers"] >= 1 ? s["workers"] : null);
        const minutes = is_number(s?.["minutes"]) && s["minutes"] > 0 ? s["minutes"] : null;
        const variance = s?.["variance"] in VARIANCE_RATIOS ? s["variance"] : null;
        // stddev comes from the variance level and the minutes, like Simple mode does; unknown if either is
        const stddev = minutes !== null && variance !== null ? VARIANCE_RATIOS[variance] * minutes : null;
        return {
            "id": i,
            "label": track(typeof s?.["name"] === "string" && s["name"].trim() !== "" ? s["name"].trim() : null, `${p}.label`),
            "workers": track(workers, `${p}.workers`),
            "service_time_minutes": {
                "distribution": "lognormal",
                "mean": track(minutes, `${p}.service_time_minutes.mean`),
                "stddev": track(stddev, `${p}.service_time_minutes.stddev`),
            },
        };
    });

    const type = extraction["arrival_type"] === "bursty" || extraction["arrival_type"] === "consistent" ? extraction["arrival_type"] : null;
    const per_hour = is_number(extraction["arrivals_per_hour"]) && extraction["arrivals_per_hour"] > 0 ? extraction["arrivals_per_hour"] : null;
    const arrival_pattern = { "type": track(type, "arrival_pattern.type"), "avg_arrivals_per_hour": track(per_hour, "arrival_pattern.avg_arrivals_per_hour") };
    // the peak and how much busier it is only matter for bursty arrivals
    if (type === "bursty")
    {
        const level = extraction["burst_level"] in BURST_FRACS ? extraction["burst_level"] : null;
        arrival_pattern["peak_time"] = track(time_or_null(extraction["peak_time"]), "arrival_pattern.peak_time");
        arrival_pattern["burst_frac"] = track(level === null ? null : BURST_FRACS[level], "arrival_pattern.burst_frac");
    }

    return {
        schema: {
            "stations": stations,
            "routing": "linear",
            "arrival_pattern": arrival_pattern,
            "operating_hours": {
                "open": track(time_or_null(extraction["open_time"]), "operating_hours.open"),
                "close": track(time_or_null(extraction["close_time"]), "operating_hours.close"),
            },
            // the app works out the total from the stations, and Simple mode uses its own simulation settings
            "constraints": { "max_total_workers": null },
            "simulation_settings": null,
        },
        missing_fields: missing,
    };
}

/**
 * Version 2: the straight-line result with the model's routes added, as a "graph" schema, if they describe any
 * branching (a step that doesn't send everyone on to the next one, or a start other than the first step); otherwise
 * the result unchanged.
 *
 * Stations keep their ids (0, 1, ...), and the door is "entrance" and "exit", as in the input schema. A step's only
 * way out is always 100%. Where there's a choice, a route the model gave no usable percent for has percent null and
 * is listed in missing_fields; the app shares out what's left between those and stars them (schema_to_form).
 * Routes that can't be used are dropped: a name that isn't a step, a step leading to itself, the door leading straight
 * out, or a second route to the same place. A step left with none keeps the straight line's way out.
 */
function with_graph_routes(result, extraction)
{
    const stations = result.schema["stations"];
    const ids = stations.map((s) => s["id"]);
    const n = ids.length;
    // a step's name from the model -> a station's id, the exit for "leave", or undefined if there's no such step.
    // Names are matched ignoring case and spaces at the ends; with two steps of the same name, the first is used.
    // "leave" always means leaving, even if a step has that name
    const key = (name) => typeof name === "string" ? name.trim().toLowerCase() : null;
    const by_name = new Map();
    stations.forEach((s, i) =>
    {
        const k = key(s["label"]);
        if (k !== null && !by_name.has(k))
            by_name.set(k, ids[i]);
    });
    const target = (name) => key(name) === LEAVE ? EXIT : by_name.get(key(name));

    let branches = false;
    // [from, Map(to -> percent or null)] for the door, then each station in list order
    const outs = [];
    const add = (from, list, usual) =>
    {
        const out = new Map();
        for (const r of Array.isArray(list) ? list : [])
        {
            const to = target(r?.["to"]);
            if (to === undefined || to === from || (from === ENTRANCE && to === EXIT) || out.has(to))
                continue;
            const p = r?.["percent"];
            out.set(to, is_number(p) && p > 0 && p <= 100 ? p : null);
        }
        if (out.size === 0)
            out.set(usual, 100);
        else if (out.size === 1)
            out.set([...out.keys()][0], 100);
        if (out.size !== 1 || !out.has(usual))
            branches = true;
        outs.push([from, out]);
    };
    add(ENTRANCE, extraction["first_steps"], ids[0]);
    extraction["stations"].forEach((s, i) => add(ids[i], s?.["goes_to"], i + 1 < n ? ids[i + 1] : EXIT));

    if (!branches)
        return result;

    const routes = [];
    const missing = [...result.missing_fields];
    for (const [from, out] of outs)
    {
        for (const [to, percent] of out)
        {
            if (percent === null)
                missing.push(`routes[${routes.length}].percent`);
            routes.push({ "from": from, "to": to, "percent": percent });
        }
    }
    const { "stations": _, "routing": __, ...rest } = result.schema;
    return { schema: { "stations": stations, "routing": "graph", "routes": routes, ...rest }, missing_fields: missing };
}
