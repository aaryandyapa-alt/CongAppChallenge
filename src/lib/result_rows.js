"use strict";

import { flow_order, station_ids, visit_shares } from "./flow.js";

/**
 * What the results pages show for each station: the list under a setup's numbers (results/StationRows.js) and the
 * notes on its read-only map (app/run-map.js).
 *
 * output.json lists each setup's workers (and how busy each station was) in the stations' list order, which is the
 * order of the form's station ids (station_ids). The rows come in flow order instead, the order people meet them,
 * so each row looks its numbers up by the station's place in the list, never by its place in the rows.
 */

// a flow where some stations aren't visited by everyone (a straight line has every share at 1)
function branches(shares)
{
    return Object.values(shares).some((share) => share < 0.9995);
}

/**
 * One row per station, in flow order.
 *
 * @param {object} form - The run's input as a form (schema_to_form).
 * @param {object} scenario - One setup from output.json: { workers, metrics: { utilization? } }.
 * @param {object} current - The current setup from output.json (what the changes are counted from).
 * @returns {object[]} { id, name, workers, change, minutes, busy, share } where change is workers gained (+) or
 *     lost (-) compared with now, busy is 0 to 1 (undefined for runs saved before it was kept), and share is the part
 *     of all customers who visit it (0 to 1), or null for a straight line (where it's everyone).
 */
export function scenario_rows(form, scenario, current)
{
    const ids = station_ids(form);
    const place = new Map(ids.map((id, i) => [id, i]));
    const shares = visit_shares(form);
    const show_share = branches(shares);
    return flow_order(form).map((id) =>
    {
        const i = place.get(id);
        const s = form.stations[id];
        const workers = scenario["workers"][i];
        return {
            id: id,
            name: s.name,
            workers: workers,
            change: workers - current["workers"][i],
            minutes: s.minutes,
            busy: scenario["metrics"]["utilization"]?.[i] ?? undefined,
            share: show_share ? shares[id] : null,
            station: s,
        };
    });
}

// "Customer-led", "1 worker" or "3 workers"
export function worker_text(workers)
{
    if (workers === 0)
        return "Customer-led";
    return workers === 1 ? "1 worker" : `${workers} workers`;
}

// " (+1)" on screen, or ", 1 more than now" for screen readers ("" when nothing changed)
export function change_text(change, spoken)
{
    if (!change)
        return "";
    if (spoken)
        return `, ${Math.abs(change)} ${change > 0 ? "more" : "fewer"} than now`;
    return ` (${change > 0 ? "+" : "−"}${Math.abs(change)})`;
}

// "Busy 82% of the time" (only staffed stations have a busy share)
export function busy_text(busy)
{
    const percent = Math.round(busy * 100);
    return `Busy ${percent < 1 ? "under 1" : percent}% of the time`;
}

// "60% of customers come here", "All customers come here" or "Under 1% of customers come here"
export function share_text(share)
{
    const percent = Math.round(share * 100);
    if (percent >= 100)
        return "All customers come here";
    return `${percent < 1 ? "Under 1" : percent}% of customers come here`;
}

/**
 * The notes on a setup's read-only map: each station's workers there, with the change from now, and whether it
 * changed (those boxes stand out). By station id.
 */
export function map_notes(rows)
{
    return Object.fromEntries(rows.map((r) => [r.id, { text: `${worker_text(r.workers)}${change_text(r.change, false)}`, changed: r.change !== 0 }]));
}
