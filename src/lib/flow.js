"use strict";

/**
 * The flow: which stations there are and the routes between them, as kept in the form (see form_to_schema.js).
 * Pure functions only (no React), so the editor, the review pages and the tests all share them.
 *
 *   form.stations  { s1: {...}, s2: {...} }             keyed by station id; the key order is the schema's list order
 *   form.routes    { entrance: { s1: 100 }, s1: { s2: 60, s3: 40 }, ... }
 *                  routes[from][to] is the percent as typed (null while blank). from is "entrance" or a station id,
 *                  to is a station id or "exit". A missing routes[from] means no routes out.
 *   form.layout    { s1: { x, y } } where the map draws each box, or null if it was never laid out (Tidy up then runs)
 *
 * Station ids are "s1", "s2", ... (never just digits, so objects keep them in the order they were added).
 */

export const ENTRANCE = "entrance";
export const EXIT = "exit";

// the station ids in list order (the schema's order, which is also the order in the simulation's results)
export function station_ids(form)
{
    return Object.keys(form.stations);
}

// { id, ...station } for each station, in list order (index i matches workers[i] in the results)
export function station_list(form)
{
    return Object.entries(form.stations).map(([id, s]) => ({ id: id, ...s }));
}

// the routes out of from, as [[to, percent], ...] in the order they were added
export function routes_out(form, from)
{
    return Object.entries(form.routes[from] ?? {});
}

// an id no station has: one past the highest number used
export function new_station_id(form)
{
    let max = 0;
    for (const id of station_ids(form))
    {
        const n = Number(id.slice(1));
        if (Number.isInteger(n) && n > max)
            max = n;
    }
    return `s${max + 1}`;
}

/**
 * The stations in the order customers meet them: each station comes after every station that leads to it, and
 * stations that are equally early keep their list order. Stations the Entrance can't reach, or that are stuck in a
 * loop, come last in list order. For a straight line this is just the line.
 */
export function flow_order(form)
{
    const ids = station_ids(form);
    const reached = reachable(form);
    // how many routes into each reachable station come from reachable stations (or the Entrance) not yet placed
    const waiting = new Map(ids.filter((id) => reached.has(id)).map((id) => [id, 0]));
    for (const from of [ENTRANCE, ...ids])
    {
        if (from !== ENTRANCE && !reached.has(from))
            continue;
        for (const [to] of routes_out(form, from))
        {
            if (waiting.has(to))
                waiting.set(to, waiting.get(to) + 1);
        }
    }

    const order = [];
    const placed = new Set();
    const place = (from) =>
    {
        for (const [to] of routes_out(form, from))
        {
            if (waiting.has(to))
                waiting.set(to, waiting.get(to) - 1);
        }
    };
    place(ENTRANCE);
    // repeatedly take the first station in list order with nothing left waiting
    for (;;)
    {
        const id = ids.find((x) => waiting.get(x) === 0 && !placed.has(x));
        if (id === undefined)
            break;
        order.push(id);
        placed.add(id);
        place(id);
    }
    // the rest: unreachable, or in a loop
    for (const id of ids)
    {
        if (!placed.has(id))
            order.push(id);
    }
    return order;
}

// the stations a customer could get to from the Entrance (following any route, whatever its percent)
export function reachable(form)
{
    const seen = new Set();
    const queue = routes_out(form, ENTRANCE).map(([to]) => to);
    while (queue.length !== 0)
    {
        const id = queue.shift();
        if (id === EXIT || seen.has(id) || !(id in form.stations))
            continue;
        seen.add(id);
        for (const [to] of routes_out(form, id))
            queue.push(to);
    }
    return seen;
}

/**
 * The share of all customers who visit each station (0 to 1), from the route percentages.
 * Only meaningful once check_flow finds no problems (no loops, every split adding up to 100); call it only then.
 * @returns {Object<string, number>} by station id
 */
export function visit_shares(form)
{
    const share = Object.fromEntries(station_ids(form).map((id) => [id, 0]));
    const pass_on = (from, amount) =>
    {
        const out = routes_out(form, from);
        const sum = out.reduce((a, [, p]) => a + p, 0);
        for (const [to, p] of out)
        {
            if (to !== EXIT)
                share[to] += amount * p / sum;
        }
    };
    pass_on(ENTRANCE, 1);
    // flow_order puts every station after all the stations that lead to it, so its share is complete when it's reached
    for (const id of flow_order(form))
        pass_on(id, share[id]);
    return share;
}

// --- edits: each returns a new form and leaves the one given unchanged ----------------------------------------------

// a copy of form with routes[from] replaced (removed if empty)
function with_routes_out(form, from, out)
{
    const routes = { ...form.routes };
    if (Object.keys(out).length === 0)
        delete routes[from];
    else
        routes[from] = out;
    return { ...form, routes: routes };
}

// when only one route is left out of a station, all its customers take it, so it becomes 100%
function settle_single_route(form, from)
{
    const out = routes_out(form, from);
    if (out.length !== 1 || out[0][1] === 100)
        return form;
    return with_routes_out(form, from, { [out[0][0]]: 100 });
}

/**
 * Adds a station with the given fields (and at a map position, if given). It has no routes yet.
 */
export function add_station(form, id, station, position = null)
{
    const out = { ...form, stations: { ...form.stations, [id]: station } };
    if (position !== null && form.layout !== null)
        out.layout = { ...form.layout, [id]: position };
    return out;
}

/**
 * Removes a station, every route into and out of it, and its map position. Routes into it aren't moved elsewhere:
 * the stations that led there just lose that route (and one left with a single route out has it set to 100%).
 */
export function remove_station(form, id)
{
    const stations = { ...form.stations };
    delete stations[id];
    let out = { ...form, stations: stations };

    const routes = { ...form.routes };
    delete routes[id];
    out.routes = routes;
    for (const from of Object.keys(routes))
    {
        if (id in routes[from])
            out = remove_route(out, from, id);
    }

    if (form.layout !== null && id in form.layout)
    {
        const layout = { ...form.layout };
        delete layout[id];
        out.layout = layout;
    }
    return out;
}

/**
 * Adds a route from one station (or the Entrance) to another (or the Exit). Its percent is what's left to reach 100
 * from the routes already there (so the first route out is 100%), or blank if they already add up to 100 or more.
 * Does nothing if the route is already there or can't exist (into the Entrance, out of the Exit, to itself, or
 * to or from a station that doesn't exist). Loops are allowed here; check_flow reports them.
 */
export function add_route(form, from, to)
{
    const known = (id) => id in form.stations;
    if (from === to || from === EXIT || to === ENTRANCE || (from !== ENTRANCE && !known(from)) || (to !== EXIT && !known(to)))
        return form;
    const out = form.routes[from] ?? {};
    if (to in out)
        return form;

    let used = 0;
    for (const p of Object.values(out))
        used += Number.isFinite(p) ? p : 0;
    // toFixed drops floating-point dust, like 100 - 33.3 - 33.3 = 33.400000000000006
    const left = Number((100 - used).toFixed(6));
    return with_routes_out(form, from, { ...out, [to]: left > 0 ? left : null });
}

/**
 * Removes a route. If the station is left with a single route out, that route becomes 100%.
 */
export function remove_route(form, from, to)
{
    const out = { ...(form.routes[from] ?? {}) };
    if (!(to in out))
        return form;
    delete out[to];
    return settle_single_route(with_routes_out(form, from, out), from);
}

// a station's map position, dropped after a drag
export function move_station(form, id, position)
{
    return { ...form, layout: { ...(form.layout ?? {}), [id]: position } };
}
