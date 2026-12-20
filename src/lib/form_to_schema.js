"use strict";

import { ENTRANCE, EXIT, routes_out, station_ids } from "./flow.js";

/**
 * Converts between the review screens' form and the input schema (the format of runs/test-1/input_schema.json).
 *
 * Form shape:
 * {
 *   basics:   { open_time, close_time },                                 // minutes after midnight
 *   arrivals: { type, per_hour, peak_time, burst_level, burst_frac },    // type is "consistent" or "bursty"
 *   stations: { s1: { name, customer_led, workers, minutes, variance_level, distribution, stddev }, ... },
 *   routes:   { entrance: { s1: 100 }, s1: { s2: 60, s3: 40 }, ... },  // percent as typed; see lib/flow.js
 *   layout:   { s1: { x, y }, ..., entrance?, exit? } or null,          // where the map draws each box
 *   sim:      { replications, seed },
 * }
 * Form paths name a field by its keys, like "stations.s2.minutes" or "routes.s1.s3" (a route's percent).
 * Blank fields are null. Levels are "low", "medium" or "high".
 * Simple mode uses the levels; Pro mode (shown to users as "Advanced") uses burst_frac, distribution, stddev and sim instead.
 * There's no total-workers field: the total is always the sum of the stations' workers (see total_workers below).
 */

// variance level -> stddev as a fraction of the mean
export const VARIANCE_RATIOS = { "low": 0.15, "medium": 0.4, "high": 0.8 };
// burst level -> burst_frac
export const BURST_FRACS = { "low": 0.25, "medium": 0.5, "high": 0.8 };

export const DEFAULT_REPLICATIONS = 50;
export const DEFAULT_SEED = 42;

// used in place of fields the AI couldn't fill; those fields get starred
const DEFAULTS = {
    "open_time": 9 * 60,
    "close_time": 17 * 60,
    "per_hour": 20,
    "arrival_type": "consistent",
    "burst_level": "medium",
    "workers": 1,
    "minutes": 5,
    "variance_level": "medium",
};

export function blank_station()
{
    return { name: "", customer_led: false, workers: null, minutes: null, variance_level: null, distribution: "lognormal", stddev: null };
}

export function blank_form()
{
    return {
        basics: { open_time: null, close_time: null },
        arrivals: { type: null, per_hour: null, peak_time: null, burst_level: null, burst_frac: null },
        stations: {},
        routes: {},
        layout: null,
        sim: { replications: DEFAULT_REPLICATIONS, seed: DEFAULT_SEED },
    };
}

/**
 * The total number of workers: the sum over the stations (customer-led ones have none).
 * null if any staffed station's workers are still blank.
 */
export function total_workers(form)
{
    let total = 0;
    for (const s of Object.values(form.stations))
    {
        if (s.customer_led)
            continue;
        if (!Number.isInteger(s.workers))
            return null;
        total += s.workers;
    }
    return total;
}

/**
 * Builds the input schema from the form. Only call this once check_form finds no problems.
 *
 * @param {object} form - The form, in the shape described at the top of this file.
 * @param {string} mode - "simple" or "pro".
 * @returns {object} The input schema.
 */
export function form_to_schema(form, mode)
{
    const simple = mode === "simple";
    const a = form.arrivals;

    // in list order, which the simulation's results follow (workers[i] is the i-th station here)
    const ids = station_ids(form);
    const stations = ids.map((id) =>
    {
        const s = form.stations[id];
        const distribution = simple ? "lognormal" : s.distribution;
        const time = { "distribution": distribution, "mean": s.minutes };
        // exponential has no stddev
        if (distribution === "lognormal")
            time["stddev"] = simple ? VARIANCE_RATIOS[s.variance_level] * s.minutes : s.stddev;
        return { "id": id, "label": s.name.trim(), "workers": s.customer_led ? 0 : s.workers, "service_time_minutes": time };
    });

    const routes = [];
    for (const from of [ENTRANCE, ...ids])
    {
        for (const [to, percent] of routes_out(form, from))
            routes.push({ "from": from, "to": to, "percent": percent });
    }

    const arrival_pattern = { "type": a.type, "avg_arrivals_per_hour": a.per_hour };
    // peak_time and burst_frac only shape bursty arrivals
    if (a.type === "bursty")
    {
        arrival_pattern["peak_time"] = a.peak_time / 60;
        arrival_pattern["burst_frac"] = simple ? BURST_FRACS[a.burst_level] : a.burst_frac;
    }

    const schema = {
        "stations": stations,
        "routing": "graph",
        "routes": routes,
        "arrival_pattern": arrival_pattern,
        "operating_hours": { "open": form.basics.open_time / 60, "close": form.basics.close_time / 60 },
        "constraints": { "max_total_workers": total_workers(form) },
        "simulation_settings": simple
            ? { "num_replications": DEFAULT_REPLICATIONS, "random_seed": DEFAULT_SEED }
            : { "num_replications": form.sim.replications, "random_seed": form.sim.seed },
    };
    // only kept once the map has laid the stations out; without it, the map runs Tidy up when it opens
    if (form.layout !== null)
        schema["layout"] = structuredClone(form.layout);
    return schema;
}

// the level whose value is closest to v
function nearest_level(v, levels)
{
    let best = null;
    for (const [level, value] of Object.entries(levels))
    {
        if (best === null || Math.abs(v - value) < Math.abs(v - levels[best]))
            best = level;
    }
    return best;
}

const is_blank = (v) => v === null || v === undefined;

/**
 * A station's routes out (to -> percent, changed in place) where the AI gave no percent for some: they share what's
 * left of 100 evenly (whole numbers when it's a whole number, the first ones taking any remainder) and are starred
 * as guesses. If nothing is left they stay blank, so they show as needing a number. A single blank route is everyone.
 */
function share_out_blanks(out, from, starred)
{
    const blanks = Object.keys(out).filter((to) => is_blank(out[to]));
    if (blanks.length === 0)
        return;
    if (Object.keys(out).length === 1)
    {
        out[blanks[0]] = 100;
        return;
    }
    let used = 0;
    for (const p of Object.values(out))
        used += Number.isFinite(p) ? p : 0;
    const left = Number((100 - used).toFixed(6));
    const k = blanks.length;
    if (left >= k)
    {
        if (Number.isInteger(left))
            blanks.forEach((to, i) => { out[to] = Math.floor(left / k) + (i < left % k ? 1 : 0); });
        else
        {
            const share = Number((left / k).toFixed(1));
            blanks.forEach((to, i) => { out[to] = i < k - 1 ? share : Number((left - share * (k - 1)).toFixed(6)); });
        }
    }
    for (const to of blanks)
        starred[`routes.${from}.${to}`] = true;
}

/**
 * Builds a form from an input schema: an AI result, or a saved run being duplicated.
 * Any field that is null or missing gets a default value and is starred.
 *
 * Both kinds of schema are read: "linear" ones (the AI's, and every run saved before branching routes) become a
 * straight line of routes, in id order. Either way the stations are renamed s1, s2, ... in list order, so their
 * index in the results stays the same.
 *
 * @param {object} schema - An input schema. Fields may be null.
 * @returns {object|null} { form, starred }, where starred maps form paths like "stations.s2.minutes" to true.
 *     null if no stations came back, since every other field depends on that list.
 */
export function schema_to_form(schema)
{
    const stations_in = schema?.["stations"];
    if (!Array.isArray(stations_in) || stations_in.length === 0)
        return null;

    const starred = {};
    // returns v, or the fallback (and stars the field) if v is blank
    const fill = (v, path, fallback) =>
    {
        if (!is_blank(v))
            return v;
        starred[path] = true;
        return fallback;
    };
    // times of day in hours -> minutes after midnight
    const to_minutes = (h) => is_blank(h) ? h : Math.round(h * 60);

    const form = blank_form();

    // linear: stations are listed in id order, which is the order customers visit them (and the converter's order).
    // graph: the list order is kept, since it's the order of the results
    const is_graph = schema["routing"] === "graph";
    const listed = is_graph ? stations_in : [...stations_in].sort((x, y) => (x?.["id"] ?? 0) - (y?.["id"] ?? 0));
    const ids = listed.map((_, i) => `s${i + 1}`);
    const entries = listed.map((s, i) =>
    {
        const p = `stations.${ids[i]}.`;
        const t = s?.["service_time_minutes"] ?? {};
        const customer_led = s?.["workers"] === 0;
        const minutes = fill(t["mean"], p + "minutes", DEFAULTS["minutes"]);
        const distribution = t["distribution"] === "exponential" ? "exponential" : "lognormal";

        // exponential's spread is fixed: its stddev equals its mean
        let stddev = distribution === "exponential" ? minutes : t["stddev"];
        let variance_level;
        if (is_blank(stddev))
        {
            variance_level = fill(null, p + "variance_level", DEFAULTS["variance_level"]);
            stddev = VARIANCE_RATIOS[variance_level] * minutes;
        }
        else
            variance_level = nearest_level(stddev / minutes, VARIANCE_RATIOS);

        return {
            name: fill(s?.["label"] || null, p + "name", `Station ${i + 1}`),
            customer_led: customer_led,
            workers: customer_led ? null : fill(s?.["workers"], p + "workers", DEFAULTS["workers"]),
            minutes: minutes,
            variance_level: variance_level,
            distribution: distribution,
            stddev: distribution === "lognormal" ? stddev : null,
        };
    });
    form.stations = Object.fromEntries(ids.map((id, i) => [id, entries[i]]));

    if (is_graph)
    {
        // the schema's ids -> the new ones; routes to or from ids that aren't stations are dropped
        const new_id = new Map(listed.map((s, i) => [s?.["id"], ids[i]]));
        const name = (id) => id === ENTRANCE || id === EXIT ? id : new_id.get(id);
        for (const r of Array.isArray(schema["routes"]) ? schema["routes"] : [])
        {
            const from = name(r?.["from"]);
            const to = name(r?.["to"]);
            if (from === undefined || to === undefined || from === EXIT || to === ENTRANCE)
                continue;
            form.routes[from] = { ...(form.routes[from] ?? {}), [to]: r["percent"] ?? null };
        }
        for (const [from, out] of Object.entries(form.routes))
            share_out_blanks(out, from, starred);
        const layout = schema["layout"];
        if (typeof layout === "object" && layout !== null)
        {
            form.layout = {};
            for (const [old_id, position] of Object.entries(layout))
            {
                // stations get their new ids; a moved Entrance or Exit keeps its place too
                const id = old_id === ENTRANCE || old_id === EXIT ? old_id : new_id.get(old_id);
                if (id !== undefined)
                    form.layout[id] = { x: position?.["x"] ?? 0, y: position?.["y"] ?? 0 };
            }
        }
    }
    else
    {
        // a straight line: Entrance -> s1 -> s2 -> ... -> Exit
        [ENTRANCE, ...ids].forEach((from, i) => { form.routes[from] = { [ids[i] ?? EXIT]: 100 }; });
    }

    const hours = schema["operating_hours"] ?? {};
    const open_time = fill(to_minutes(hours["open"]), "basics.open_time", DEFAULTS["open_time"]);
    const close_time = fill(to_minutes(hours["close"]), "basics.close_time", DEFAULTS["close_time"]);
    // constraints.max_total_workers isn't read: the total is worked out from the stations
    form.basics = { open_time: open_time, close_time: close_time };

    const a = schema["arrival_pattern"] ?? {};
    const type = fill(a["type"], "arrivals.type", DEFAULTS["arrival_type"]);
    form.arrivals.type = type;
    form.arrivals.per_hour = fill(a["avg_arrivals_per_hour"], "arrivals.per_hour", DEFAULTS["per_hour"]);
    if (type === "bursty")
    {
        // default peak: halfway through the day, to the nearest 15 minutes
        const midday = Math.round((open_time + close_time) / 2 / 15) * 15;
        form.arrivals.peak_time = fill(to_minutes(a["peak_time"]), "arrivals.peak_time", midday);
        if (is_blank(a["burst_frac"]))
        {
            form.arrivals.burst_level = fill(null, "arrivals.burst_level", DEFAULTS["burst_level"]);
            form.arrivals.burst_frac = BURST_FRACS[form.arrivals.burst_level];
        }
        else
        {
            form.arrivals.burst_frac = a["burst_frac"];
            form.arrivals.burst_level = nearest_level(a["burst_frac"], BURST_FRACS);
        }
    }

    // never starred: Simple mode doesn't show these
    const settings = schema["simulation_settings"] ?? {};
    form.sim = {
        replications: settings["num_replications"] ?? DEFAULT_REPLICATIONS,
        seed: settings["random_seed"] ?? DEFAULT_SEED,
    };

    return { form: form, starred: starred };
}
