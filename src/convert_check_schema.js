"use strict";

/**
 * Validates the raw input schema and converts it into the form the simulation engine uses.
 * All times are converted to minutes. Values are never rounded, so decimals pass through as-is.
 * operating_hours.open, operating_hours.close and arrival_pattern.peak_time are times of day in hours,
 * in [0, 24] (e.g. 10.5 is 10:30). In the output they become minutes after opening.
 * The input object is not modified.
 *
 * Two kinds of routing:
 *   "linear" - every customer visits every station in id order. Station ids are 0, 1, ..., n-1 (the position in the flow).
 *              Every run saved before branching routes existed is linear, and stays readable.
 *   "graph"  - customers move along routes, choosing between a station's routes by percentage:
 *                stations: [{ id: "s1", ... }]   string ids; "entrance" and "exit" are reserved for the fixed start and end
 *                routes:   [{ from, to, percent }] from "entrance" or a station id, to a station id or "exit"; percent as typed
 *                layout:   { id: { x, y } }        where the editor draws each box; ignored here
 *              The routes must form no loops, every station must be reachable from the Entrance, and each station's
 *              (and the Entrance's) routes must add up to 100%.
 *
 * Output shape:
 * {
 *   stations: [{ id, key, label, workers, service_time: { distribution, mean, stddev } }],
 *       // id is the station's index in this array (the engine and optimizer use it as a position);
 *       // key is the id from the schema (for linear runs the same number as id, for graph runs the string id).
 *       // Linear runs are sorted by id; graph runs keep the schema's list order.
 *   entrance_next: [{ to, prob }],    // where customers go from the Entrance
 *   next: [[{ to, prob }], ...],      // per station index, where customers go next; to is a station index, or
 *                                     // stations.length for the Exit. prob is a fraction, and each list adds up to 1
 *   arrival_pattern: { type, avg_arrivals_per_min, peak_min, burst_frac },  // type is "bursty" or "consistent"; peak_min and burst_frac are NaN for "consistent"
 *   operating_mins,
 *   total_workers,
 *   simulation_settings: { num_replications, random_seed }
 * }
 *
 * @param {object} schema - The input schema, as read from input_schema.json.
 * @returns {object} The converted schema.
 * @throws {Error} Listing every problem found, if the schema is invalid.
 */
export default function convert_check_schema(schema)
{
    const errors = [];

    const is_num = (v) => typeof v === "number" && Number.isFinite(v);
    const check_num = (v, name, cond, cond_text) =>
    {
        if (!is_num(v))
            errors.push(`${name} must be a finite number (got ${JSON.stringify(v)})`);
        else if (!cond(v))
            errors.push(`${name} must be ${cond_text} (got ${v})`);
    };
    const positive = (v) => v > 0;
    const positive_int = (v) => Number.isInteger(v) && v > 0;
    const non_negative_int = (v) => Number.isInteger(v) && v >= 0;

    if (typeof schema !== "object" || schema === null)
        throw new TypeError("schema must be an object");

    const stations_in = Array.isArray(schema["stations"]) ? schema["stations"] : [];
    const routing = schema["routing"];
    const is_graph = routing === "graph";
    const arrivals = schema["arrival_pattern"] ?? {};
    const settings = schema["simulation_settings"] ?? {};
    const constraints = schema["constraints"] ?? {};

    // operating hours, as times of day in hours (e.g. 10.5 is 10:30)
    const hours_in = schema["operating_hours"];
    const is_hours_obj = typeof hours_in === "object" && hours_in !== null && !Array.isArray(hours_in);
    if (!is_hours_obj)
        errors.push(`operating_hours must be an object like { "open": 10, "close": 14 } (got ${JSON.stringify(hours_in)})`);
    const open = is_hours_obj ? hours_in["open"] : undefined;
    const close = is_hours_obj ? hours_in["close"] : undefined;
    const time_of_day = (v) => v >= 0 && v <= 24;
    if (is_hours_obj)
    {
        check_num(open, "operating_hours.open", time_of_day, "in [0, 24]");
        check_num(close, "operating_hours.close", time_of_day, "in [0, 24]");
    }
    const hours_in_range = is_num(open) && is_num(close) && time_of_day(open) && time_of_day(close);
    if (hours_in_range && close <= open)
        errors.push(`operating_hours.close must be after operating_hours.open (got open ${open}, close ${close})`);
    // true only if open and close are both usable, so the peak_time check can rely on them
    const hours_ok = hours_in_range && close > open;

    // arrival pattern
    const is_bursty = arrivals["type"] === "bursty";
    if (!is_bursty && arrivals["type"] !== "consistent")
        errors.push(`arrival_pattern.type must be "bursty" or "consistent" (got ${JSON.stringify(arrivals["type"])})`);
    check_num(arrivals["avg_arrivals_per_hour"], "arrival_pattern.avg_arrivals_per_hour", positive, "> 0");
    // peak_time and burst_frac only shape bursty arrivals
    if (is_bursty)
    {
        check_num(arrivals["burst_frac"], "arrival_pattern.burst_frac", (v) => v >= 0 && v <= 1, "in [0, 1]");
        check_num(arrivals["peak_time"], "arrival_pattern.peak_time",
            (v) => time_of_day(v) && (!hours_ok || (v >= open && v <= close)),
            hours_ok ? `in [${open}, ${close}] (between operating_hours.open and close)` : "in [0, 24]");
    }

    // stations
    if (stations_in.length === 0)
        errors.push("stations must be a non-empty array");

    // the details every station needs, whatever the routing
    for (let i=0; i<stations_in.length; i++)
    {
        const s = stations_in[i] ?? {};
        const name = `stations[${i}]`;
        check_num(s["workers"], `${name}.workers`, non_negative_int, "a non-negative integer");

        const t = s["service_time_minutes"] ?? {};
        check_num(t["mean"], `${name}.service_time_minutes.mean`, positive, "> 0");
        if (t["distribution"] === "lognormal")
            check_num(t["stddev"], `${name}.service_time_minutes.stddev`, (v) => v >= 0, ">= 0");
        else if (t["distribution"] !== "exponential")
            errors.push(`${name}.service_time_minutes.distribution must be "exponential" or "lognormal" (got ${JSON.stringify(t["distribution"])})`);
    }

    // the stations in the order they'll have in the output (their index there is the engine's position),
    // and the routes between those indexes; the Exit is index order.length
    let order = [];
    let entrance_next = [];
    let next = [];

    if (routing !== "linear" && !is_graph)
        errors.push(`routing must be "linear" or "graph" (got ${JSON.stringify(routing)})`);
    else if (!is_graph)
    {
        // linear: id is the station's 0-indexed position in the flow
        const stations_by_id = {};
        for (let i=0; i<stations_in.length; i++)
        {
            const s = stations_in[i] ?? {};
            const name = `stations[${i}]`;
            if (!Number.isInteger(s["id"]) || s["id"] < 0)
                errors.push(`${name}.id must be a non-negative integer (got ${JSON.stringify(s["id"])})`);
            else if (s["id"] in stations_by_id)
                errors.push(`${name}.id ${s["id"]} is used by more than one station`);
            else
                stations_by_id[s["id"]] = s;
        }

        // ids must be exactly 0, 1, ..., n-1
        const missing = [];
        for (let id=0; id<stations_in.length; id++)
        {
            if (!(id in stations_by_id))
                missing.push(id);
        }
        if (missing.length !== 0)
            errors.push(`station ids must count up from 0 with no gaps or repeats (missing ${missing.join(", ")})`);
        for (const id in stations_by_id)
        {
            if (Number(id) >= stations_in.length)
                errors.push(`station id ${id} is too large; with ${stations_in.length} stations, ids must be 0 to ${stations_in.length - 1}`);
        }

        // (only used if there are no errors at all, when the ids are exactly 0 to n-1)
        order = stations_in.map((_, id) => stations_by_id[id]);
        // everyone visits every station in id order: the Entrance leads to station 0, each station to the next,
        // and the last one to the Exit (index n)
        entrance_next = [{ "to": 0, "prob": 1 }];
        next = order.map((_, i) => [{ "to": i + 1, "prob": 1 }]);
    }
    else
    {
        const graph = check_graph(stations_in, schema["routes"], errors);
        if (graph !== null)
        {
            order = stations_in;
            entrance_next = graph.entrance_next;
            next = graph.next;
        }
    }

    // workers
    const max_total_workers = constraints["max_total_workers"];
    check_num(max_total_workers, "constraints.max_total_workers", non_negative_int, "a non-negative integer");
    const worker_sum = stations_in.reduce((sum, s) => sum + (s?.["workers"] ?? 0), 0);
    if (is_num(max_total_workers) && is_num(worker_sum) && worker_sum !== max_total_workers)
        errors.push(`station workers add up to ${worker_sum}, but constraints.max_total_workers is ${max_total_workers}`);

    // simulation settings
    check_num(settings["num_replications"], "simulation_settings.num_replications", positive_int, "a positive integer");
    check_num(settings["random_seed"], "simulation_settings.random_seed", Number.isInteger, "an integer");

    if (errors.length !== 0)
        throw new Error("Invalid input schema:\n  - " + errors.join("\n  - "));

    // times of day, converted from hours to minutes
    const open_min = open * 60;
    const close_min = close * 60;

    // build the converted schema
    const stations = order.map((s, id) =>
    {
        const t = s["service_time_minutes"];
        return {
            "id": id,
            "key": s["id"],
            "label": s["label"] ?? `station ${id}`,
            "workers": s["workers"],
            "service_time": { "distribution": t["distribution"], "mean": t["mean"], "stddev": t["stddev"] },
        };
    });

    return {
        "stations": stations,
        "entrance_next": entrance_next,
        "next": next,
        "arrival_pattern": {
            "type": arrivals["type"],
            "avg_arrivals_per_min": arrivals["avg_arrivals_per_hour"] / 60,
            // minutes after opening; not used by consistent arrivals
            "peak_min": is_bursty ? arrivals["peak_time"] * 60 - open_min : NaN,
            "burst_frac": is_bursty ? arrivals["burst_frac"] : NaN,
        },
        "operating_mins": close_min - open_min,
        "total_workers": max_total_workers,
        "simulation_settings": {
            "num_replications": settings["num_replications"],
            "random_seed": settings["random_seed"],
        },
    };
}

// how far a station's percentages may be from 100 and still count as 100 (typed decimals like 33.3 + 33.3 + 33.4
// don't add up exactly in floating point)
export const PERCENT_TOLERANCE = 1e-6;

/**
 * Checks a graph run's station ids and routes, adding a message to errors for each problem.
 * @returns {{entrance_next: object[], next: object[][]}|null} The routes as indexes and fractions (see the output shape
 *     above), or null if there were problems.
 */
function check_graph(stations_in, routes_in, errors)
{
    const errors_before = errors.length;

    // station ids: non-empty strings, unique, and not the names of the fixed Entrance and Exit
    const index_of = new Map();
    for (let i=0; i<stations_in.length; i++)
    {
        const id = stations_in[i]?.["id"];
        const name = `stations[${i}]`;
        if (typeof id !== "string" || id === "")
            errors.push(`${name}.id must be a non-empty string in a graph run (got ${JSON.stringify(id)})`);
        else if (id === "entrance" || id === "exit")
            errors.push(`${name}.id can't be "${id}", which is reserved for the fixed ${id === "entrance" ? "Entrance" : "Exit"}`);
        else if (index_of.has(id))
            errors.push(`${name}.id "${id}" is used by more than one station`);
        else
            index_of.set(id, i);
    }

    if (!Array.isArray(routes_in))
    {
        errors.push(`routes must be an array in a graph run (got ${JSON.stringify(routes_in)})`);
        return null;
    }

    // each route on its own
    const n = stations_in.length;
    const EXIT = n;
    const ENTRANCE = -1;
    const node_name = (k) => k === ENTRANCE ? "the Entrance" : k === EXIT ? "the Exit" : `station "${stations_in[k]["id"]}"`;
    const outs = new Map();   // from index (ENTRANCE for the Entrance) -> [{ to, percent }]
    for (let i=0; i<routes_in.length; i++)
    {
        const r = routes_in[i];
        const name = `routes[${i}]`;
        if (typeof r !== "object" || r === null)
        {
            errors.push(`${name} must be an object like { "from": "entrance", "to": "s1", "percent": 100 } (got ${JSON.stringify(r)})`);
            continue;
        }
        const from = r["from"], to = r["to"];
        let ok = true;
        let from_k = null, to_k = null;
        if (from === "exit")
        {
            errors.push(`${name} leads out of the Exit, where customers leave`);
            ok = false;
        }
        else if (from === "entrance")
            from_k = ENTRANCE;
        else if (index_of.has(from))
            from_k = index_of.get(from);
        else
        {
            errors.push(`${name}.from ${JSON.stringify(from)} isn't "entrance" or a station id`);
            ok = false;
        }
        if (to === "entrance")
        {
            errors.push(`${name} leads back into the Entrance`);
            ok = false;
        }
        else if (to === "exit")
            to_k = EXIT;
        else if (index_of.has(to))
            to_k = index_of.get(to);
        else
        {
            errors.push(`${name}.to ${JSON.stringify(to)} isn't "exit" or a station id`);
            ok = false;
        }
        if (ok && from === to)
        {
            errors.push(`${name} leads from station "${from}" back to itself`);
            ok = false;
        }
        const percent = r["percent"];
        if (!(typeof percent === "number" && Number.isFinite(percent)))
        {
            errors.push(`${name}.percent must be a finite number (got ${JSON.stringify(percent)})`);
            ok = false;
        }
        else if (!(percent > 0 && percent <= 100))
        {
            errors.push(`${name}.percent must be more than 0 and at most 100 (got ${percent})`);
            ok = false;
        }
        if (!ok)
            continue;

        const list = outs.get(from_k) ?? [];
        if (list.some((x) => x.to === to_k))
            errors.push(`${name} repeats the route from ${node_name(from_k)} to ${node_name(to_k)}`);
        else
            list.push({ to: to_k, percent: percent });
        outs.set(from_k, list);
    }

    // every station and the Entrance need somewhere to go, and their percentages must add up to 100
    for (const k of [ENTRANCE, ...stations_in.map((_, i) => i)])
    {
        if (k !== ENTRANCE && !index_of.has(stations_in[k]?.["id"]))
            continue;   // its id was already reported
        const list = outs.get(k) ?? [];
        if (list.length === 0)
            errors.push(`${node_name(k)} has no route out`);
        else
        {
            const sum = list.reduce((a, x) => a + x.percent, 0);
            if (Math.abs(sum - 100) > PERCENT_TOLERANCE)
                errors.push(`the routes out of ${node_name(k)} add up to ${sum}%, not 100%`);
        }
    }

    if (errors.length !== errors_before)
        return null;

    // no loops (depth-first search; "visiting" marks the stations on the current path)
    const state = new Array(n).fill("new");
    const loop = (k) =>
    {
        state[k] = "visiting";
        for (const { to } of outs.get(k))
        {
            if (to === EXIT || state[to] === "done")
                continue;
            if (state[to] === "visiting" || loop(to))
                return true;
        }
        state[k] = "done";
        return false;
    };
    for (let k=0; k<n; k++)
    {
        if (state[k] === "new" && loop(k))
        {
            errors.push("the routes form a loop, so some customers could go round forever");
            return null;
        }
    }

    // every station can be reached from the Entrance (breadth-first search). With no loops, and a route out of
    // every station, every path then ends at the Exit too, so that doesn't need a separate check.
    const reached = new Set();
    const queue = outs.get(ENTRANCE).map((x) => x.to);
    while (queue.length !== 0)
    {
        const k = queue.shift();
        if (k === EXIT || reached.has(k))
            continue;
        reached.add(k);
        for (const { to } of outs.get(k))
            queue.push(to);
    }
    for (let k=0; k<n; k++)
    {
        if (!reached.has(k))
            errors.push(`${node_name(k)} can't be reached from the Entrance`);
    }
    if (errors.length !== errors_before)
        return null;

    // percentages -> fractions of the station's total, so each list adds up to (as near as possible) exactly 1
    const as_fractions = (list) =>
    {
        const sum = list.reduce((a, x) => a + x.percent, 0);
        return list.map((x) => ({ "to": x.to, "prob": x.percent / sum }));
    };
    return {
        entrance_next: as_fractions(outs.get(ENTRANCE)),
        next: stations_in.map((_, k) => as_fractions(outs.get(k))),
    };
}
