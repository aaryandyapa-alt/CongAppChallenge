"use strict";

import { PERCENT_TOLERANCE } from "../convert_check_schema.js";
import { ENTRANCE, EXIT, reachable, routes_out, station_ids } from "./flow.js";

export const MAX_STATIONS = 15;

const is_blank = (v) => v === null || v === undefined || Number.isNaN(v);

// 33.3 + 33.3 + 33.4 shows as 100, not 99.99999999999999
const percent_text = (v) => `${Number(v.toFixed(3))}%`;

/**
 * Problems with the flow (the stations and routes), as friendly messages, merged into check_form's problems.
 * convert_check_schema checks the same things again before simulating.
 *
 * Keys:
 *   "routes.<from>.<to>"  a route's percent box (blank, 0 or less, over 100); shown under the box
 *   "flow.<node>.<kind>"  a problem with one station or the Entrance, shown as a heading in its details sheet:
 *                           out   - no route out
 *                           sum   - its routes don't add up to 100% (only checked once none of its boxes has a problem)
 *                           reach - customers can't get to it
 *                           loop  - it's part of a loop
 *   "flow.stations"       too few or too many stations
 *
 * @param {object} form - The form (see form_to_schema.js).
 * @returns {Object<string, string>} Problems by key. Empty if there are none.
 */
export function check_flow(form)
{
    const errors = {};
    const ids = station_ids(form);

    if (ids.length === 0)
        errors["flow.stations"] = "Add at least one station.";
    else if (ids.length > MAX_STATIONS)
        errors["flow.stations"] = `There can be at most ${MAX_STATIONS} stations.`;

    // each station's (and the Entrance's) routes out
    for (const from of [ENTRANCE, ...ids])
    {
        const out = routes_out(form, from);
        if (out.length === 0)
        {
            errors[`flow.${from}.out`] = "No route out";
            continue;
        }
        let boxes_ok = true;
        for (const [to, p] of out)
        {
            const key = `routes.${from}.${to}`;
            if (is_blank(p))
                errors[key] = "Enter a percentage.";
            else if (p <= 0)
                errors[key] = "Must be more than 0%.";
            else if (p > 100)
                errors[key] = "Can't be more than 100%.";
            else
                continue;
            boxes_ok = false;
        }
        if (!boxes_ok)
            continue;
        const sum = out.reduce((a, [, p]) => a + p, 0);
        if (Math.abs(sum - 100) > PERCENT_TOLERANCE)
            errors[`flow.${from}.sum`] = `Routes add up to ${percent_text(sum)}, not 100%`;
    }

    // stations no route leads to (from the Entrance, through any stations)
    const reached = reachable(form);
    for (const id of ids)
    {
        if (!reached.has(id))
            errors[`flow.${id}.reach`] = "Customers can't get here";
    }

    for (const id of stations_in_loops(form))
        errors[`flow.${id}.loop`] = "Part of a loop";

    return errors;
}

// every station on a loop (a station that can get back to itself by following routes)
function stations_in_loops(form)
{
    const ids = station_ids(form);
    const in_loop = [];
    for (const start of ids)
    {
        // can start be reached again from its own routes?
        const seen = new Set();
        const stack = routes_out(form, start).map(([to]) => to);
        while (stack.length !== 0)
        {
            const id = stack.pop();
            if (id === start)
            {
                in_loop.push(start);
                break;
            }
            if (id === EXIT || seen.has(id) || !(id in form.stations))
                continue;
            seen.add(id);
            for (const [to] of routes_out(form, id))
                stack.push(to);
        }
    }
    return in_loop;
}

// the kinds of station problems, in the order they're listed
const NODE_KINDS = ["out", "sum", "reach", "loop"];

// a station's name for lists, or a stand-in while it's blank
export function station_label(form, id)
{
    if (id === ENTRANCE)
        return "Entrance";
    if (id === EXIT)
        return "Exit";
    const name = form.stations[id]?.name?.trim();
    return name ? name : "Unnamed station";
}

/**
 * The "Things to check" list on the Your flow page: every problem with the flow and its stations, then every
 * station with values the AI guessed. Problems with boxes (a station's own, or its routes' percentages) are counted
 * rather than listed, since they show under their boxes.
 *
 * @param {object} form - The form.
 * @param {object} errors - From check_form.
 * @param {object} starred - The draft's starred paths.
 * @param {string[]} order - The station ids in the order to list them (flow_order).
 * @returns {{id: string|null, label: string, kind: "error"|"starred", text: string}[]} id is the station (or "entrance")
 *     to open; null for a problem with the whole flow.
 */
export function check_items(form, errors, starred, order)
{
    const items = [];
    if (errors["flow.stations"])
        items.push({ id: null, label: "Stations", kind: "error", text: errors["flow.stations"] });

    const count = (map, prefixes) => Object.keys(map).filter((path) => prefixes.some((p) => path.startsWith(p))).length;
    const nodes = [ENTRANCE, ...order];
    for (const id of nodes)
    {
        const label = station_label(form, id);
        for (const kind of NODE_KINDS)
        {
            const text = errors[`flow.${id}.${kind}`];
            if (text)
                items.push({ id: id, label: label, kind: "error", text: text });
        }
        const boxes = count(errors, [`stations.${id}.`, `routes.${id}.`]);
        if (boxes > 0)
            items.push({ id: id, label: label, kind: "error", text: boxes === 1 ? "1 box needs fixing" : `${boxes} boxes need fixing` });
    }
    for (const id of nodes)
    {
        // its own boxes and the percentages of its routes out
        const stars = count(starred, [`stations.${id}.`, `routes.${id}.`]);
        if (stars > 0)
            items.push({ id: id, label: station_label(form, id), kind: "starred", text: stars === 1 ? "1 value the AI guessed" : `${stars} values the AI guessed` });
    }
    return items;
}

/**
 * True if the flow has any problem (of any kind above).
 */
export function flow_has_problems(form)
{
    return Object.keys(check_flow(form)).length !== 0;
}
