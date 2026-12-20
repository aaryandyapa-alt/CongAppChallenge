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

// can a customer get from start to target by following routes? (start itself counts)
export function leads_to(form, start, target)
{
    const seen = new Set();
    const stack = [start];
    while (stack.length !== 0)
    {
        const id = stack.pop();
        if (id === target)
            return true;
        if (id === EXIT || seen.has(id))
            continue;
        seen.add(id);
        for (const [to] of routes_out(form, id))
            stack.push(to);
    }
    return false;
}

// a route from -> to that could be added: not already there, not to itself, and not closing a loop
function route_allowed(form, from, to)
{
    if (from === to || from === EXIT || to === ENTRANCE || to in (form.routes[from] ?? {}))
        return false;
    // a route back to a station that leads here would let customers go round forever
    return to === EXIT || from === ENTRANCE || !leads_to(form, to, from);
}

/**
 * Where a new route out of from could go, in flow order with the Exit last (for the editor's "add a route" choices).
 * Leaves out stations already routed to, from itself, and any that would make a loop.
 */
export function route_targets(form, from)
{
    return [...flow_order(form), EXIT].filter((to) => route_allowed(form, from, to));
}

/**
 * Where a new route into to could come from, with the Entrance first and then flow order (the editor's
 * "people come here from" choices). Leaves out the same routes as route_targets.
 */
export function route_sources(form, to)
{
    return [ENTRANCE, ...flow_order(form)].filter((from) => route_allowed(form, from, to));
}

// the stations (and the Entrance) with a route into id, in flow order
export function routes_in(form, id)
{
    return [ENTRANCE, ...flow_order(form)].filter((from) => id in (form.routes[from] ?? {}));
}

// drops floating-point dust, like 100 - 33.3 - 33.3 = 33.400000000000006
const tidy = (v) => Number(v.toFixed(6));

/**
 * How the percentages out of from stand, for the line under its boxes: { filled, left }, where filled counts the
 * boxes with a number in them and left is 100 minus their total (negative when they're over 100).
 */
export function route_balance(form, from)
{
    let used = 0;
    let filled = 0;
    for (const [, p] of routes_out(form, from))
    {
        if (Number.isFinite(p))
        {
            used += p;
            filled++;
        }
    }
    return { filled: filled, left: tidy(100 - used) };
}

/**
 * Sets one route's percentage. With exactly two routes out, the other one becomes the rest (so nobody has to do the
 * sum), as long as the new value leaves something for it (more than 0 and less than 100). With three or more, the
 * others are never changed.
 */
export function set_route_percent(form, from, to, value)
{
    const out = form.routes[from] ?? {};
    if (!(to in out))
        return form;
    const next = { ...out, [to]: value };
    const others = Object.keys(out).filter((k) => k !== to);
    if (others.length === 1 && Number.isFinite(value) && value > 0 && value < 100)
        next[others[0]] = tidy(100 - value);
    return with_routes_out(form, from, next);
}

/**
 * Fills a blank route percentage with what's left to reach 100, if anything is (tapping a blank box).
 */
export function fill_route(form, from, to)
{
    const out = form.routes[from] ?? {};
    if (!(to in out) || Number.isFinite(out[to]))
        return form;
    const { left } = route_balance(form, from);
    return left > 0 ? with_routes_out(form, from, { ...out, [to]: left }) : form;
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

// --- putting a station in between two others ------------------------------------------------------------------------

/**
 * Can station id be put on the route from -> to (so people go from -> id -> to instead)? Only on a route that's
 * there, not touching id itself, and only if it wouldn't make a loop. id keeps any routes it already has, so with
 * those a loop is possible: id already leading back to from, or to already leading to id.
 * (The route being split can't be part of either path unless the flow already loops, so it needn't be left out.)
 */
export function can_insert(form, id, from, to)
{
    if (!(id in form.stations) || from === id || to === id || !(to in (form.routes[from] ?? {})))
        return false;
    return !leads_to(form, id, from) && !leads_to(form, to, id);
}

/**
 * The routes station id could be put on (see can_insert), as [from, to] pairs: the Entrance's routes first, then
 * each station's in flow order. For the details sheet's "Put between" choices, which do what dropping it on a line does.
 */
export function insert_choices(form, id)
{
    const pairs = [];
    for (const from of [ENTRANCE, ...flow_order(form)])
    {
        for (const [to] of routes_out(form, from))
        {
            if (can_insert(form, id, from, to))
                pairs.push([from, to]);
        }
    }
    return pairs;
}

/**
 * Puts station id on the route from -> to: from -> to is replaced by from -> id (taking its percent, in the same
 * place in from's list) and id -> to is added. id keeps the routes it already had (dropping a connected station on a
 * line is a quick way to give it more routes): if from already went to id, the two percents are added together; if
 * id already went to to, that route stays as it was; otherwise id -> to is added like any new route (100% when it's
 * id's only route out). Does nothing when can_insert says no.
 */
export function insert_station(form, id, from, to)
{
    if (!can_insert(form, id, from, to))
        return form;
    const percent = form.routes[from][to];
    const before = form.routes[from][id];
    let joined = percent;
    if (before !== undefined)
        joined = Number.isFinite(before) && Number.isFinite(percent) ? tidy(before + percent) : before ?? percent;

    // rebuilt so id takes to's place in the list (and isn't listed twice if it was there already)
    const out = {};
    for (const [k, p] of routes_out(form, from))
    {
        if (k === to)
            out[id] = joined;
        else if (k !== id)
            out[k] = p;
    }
    let next = settle_single_route(with_routes_out(form, from, out), from);
    if (!(to in (next.routes[id] ?? {})))
        next = add_route(next, id, to);
    return next;
}
