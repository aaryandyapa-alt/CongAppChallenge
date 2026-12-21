"use strict";

import { can_insert, ENTRANCE, EXIT, flow_order, routes_in, routes_out, station_ids } from "./flow.js";

/**
 * Where the flow map draws things (app/flow-editor.js's Map view, flow/FlowMap.js). Pure functions, so they're tested
 * on their own (tests/flow_map.test.mjs).
 *
 * Positions are box CENTRES in map points, { x, y }, with y growing downwards, saved in form.layout by id. The
 * Entrance and Exit have a saved position once they've been moved (or once anything on the map has: then they stay
 * put too, so nothing jumps while something else is dragged); until then, and after Tidy up, the Entrance sits
 * centred above the highest station and the Exit centred below the lowest.
 *
 * The functions marked "worklet" also run on the UI thread while something is being dragged (Reanimated), so they only
 * use numbers and plain objects, and call nothing but other worklets.
 */

// box sizes: stations, and the smaller Entrance and Exit
export const STATION_W = 150;
export const STATION_H = 64;
export const END_W = 128;
export const END_H = 46;
// how far apart Tidy up puts boxes: centre to centre across a row, and from one row to the next
export const COL = 176;
// (rows leave a good stretch of line between boxes, so a box can easily be dropped on one to go in between)
export const ROW = 156;

// Constants used by the worklets below must be declared ABOVE them: Reanimated copies a worklet's outside values
// when the function is created at load time, so one declared further down would be copied empty (and lines drawn
// with it come out as NaN). tests/flow_map.test.mjs checks this.
// how far a line going round boxes stays clear of them, and how far apart side-by-side ones run
const BYPASS_CLEAR = 26;
const LANE = 16;
// the most room between lines leaving (or arriving at) the same edge of a box
const PORT_GAP = 26;
export const NO_PLAN = Object.freeze({ out_dx: 0, in_dx: 0, side: 0, bulge: 0 });

// a box's width and height
export function box_size(id)
{
    return id === ENTRANCE || id === EXIT ? { w: END_W, h: END_H } : { w: STATION_W, h: STATION_H };
}

// a box's text: room at its sides, the gap between the name and the line under it, and the ! after a bad box's name
export const BOX_PAD = 10;
export const BOX_LINE_GAP = 2;
export const BOX_ICON = 16;
export const BOX_ICON_GAP = 4;

// how wide a box's name can be before it's cut short with "…" (less when the ! has to fit after it)
export function box_name_room(w, icon)
{
    return w - 2 * BOX_PAD - (icon ? BOX_ICON + BOX_ICON_GAP : 0);
}

/**
 * Where a box's text goes, from the box's top left corner: the name (with the ! after it when icon), and the line
 * under it when sub_h > 0, the two together centred top to bottom. Stations start their text at the left; the
 * Entrance and Exit (centred) put the name and ! in the middle.
 *
 * @param {number} w, h - The box's size.
 * @param {object} name - { w, h }: how wide the name came out (at most box_name_room) and how tall.
 * @param {number} sub_h - How tall the line under the name is (0 when there's none).
 * @returns {object} { name_x, name_y, icon_x, icon_y (the !'s centre), sub_x, sub_y }
 */
export function box_text_place(w, h, name, sub_h, centred, icon)
{
    const total = name.h + (sub_h > 0 ? BOX_LINE_GAP + sub_h : 0);
    const top = (h - total) / 2;
    const name_w = Math.min(name.w, box_name_room(w, icon));
    const row = name_w + (icon ? BOX_ICON_GAP + BOX_ICON : 0);
    const left = centred ? (w - row) / 2 : BOX_PAD;
    return {
        name_x: left, name_y: top,
        icon_x: left + row - BOX_ICON / 2, icon_y: top + name.h / 2,
        sub_x: BOX_PAD, sub_y: top + name.h + BOX_LINE_GAP,
    };
}

// a row of n boxes centred on x = 0: the centre of the i-th
const slot = (i, n) => (i - (n - 1) / 2) * COL;

/**
 * The stations in an order where each comes after every station leading to it (ties in flow order), so rows can be
 * worked out top to bottom. Unlike flow_order, this also orders the stations the Entrance can't reach among
 * themselves; a loop is broken by taking its first station in flow order as if the route into it weren't there.
 */
function layout_order(form)
{
    const order = flow_order(form);
    const into = new Map(order.map((id) => [id, routes_in(form, id).filter((from) => from !== ENTRANCE)]));
    const left = new Set(order);
    const out = [];
    while (left.size !== 0)
    {
        const next = order.find((id) => left.has(id) && into.get(id).every((from) => !left.has(from)))
            ?? order.find((id) => left.has(id));
        out.push(next);
        left.delete(next);
    }
    return out;
}

/**
 * Tidy up: every station placed in rows, top to bottom in the order customers meet them. A station's row is one
 * below the lowest station (or the Entrance) leading to it; within a row, stations sit under the stations they come
 * from as far as they can, so lines cross as little as they can. Stations the Entrance can't reach, or stuck in a
 * loop, still get a row (as if the routes that close the loop weren't there). Always gives the same result for the
 * same flow.
 * @returns {Object<string, {x: number, y: number}>} by station id
 */
export function tidy_layout(form)
{
    const order = layout_order(form);

    // rows: 1 + the lowest row among the stations before it that lead to it (the Entrance is row 0)
    const row = new Map();
    for (const id of order)
    {
        let r = 1;
        for (const from of routes_in(form, id))
        {
            if (from !== ENTRANCE && row.has(from))
                r = Math.max(r, row.get(from) + 1);
        }
        row.set(id, r);
    }
    const rows = [];
    for (const id of order)
    {
        const r = row.get(id);
        (rows[r] ??= []).push(id);
    }
    // a row only exists if a station is in it (keeps the numbering free of gaps)
    const filled = rows.filter((r) => r !== undefined);

    // x of each placed station, for ordering the rows around it
    const x = new Map();
    const place_row = (ids) => ids.forEach((id, i) => x.set(id, slot(i, ids.length)));
    filled.forEach(place_row);

    // the average x of a station's neighbours (from, or going to) in other rows; null without any
    const middle = (id, neighbours) =>
    {
        const xs = neighbours.filter((n) => x.has(n) && row.get(n) !== row.get(id)).map((n) => x.get(n));
        if (neighbours.includes(ENTRANCE))
            xs.push(0);
        return xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length;
    };
    const into = (id) => routes_in(form, id);
    const out_of = (id) => routes_out(form, id).map(([to]) => to).filter((to) => to !== EXIT);
    // sort a row by where its neighbours are; stations with none, and ties, keep their order
    const sort_row = (ids, neighbours) =>
    {
        const keyed = ids.map((id, i) => ({ id: id, i: i, m: middle(id, neighbours(id)) }));
        keyed.sort((a, b) => (a.m === null || b.m === null || a.m === b.m) ? a.i - b.i : a.m - b.m);
        return keyed.map((k) => k.id);
    };
    // a few passes down (by where they come from) and up (by where they go), the usual way of untangling layers
    for (let pass = 0; pass < 3; pass++)
    {
        for (let r = 0; r < filled.length; r++)
        {
            filled[r] = sort_row(filled[r], into);
            place_row(filled[r]);
        }
        for (let r = filled.length - 1; r >= 0; r--)
        {
            filled[r] = sort_row(filled[r], out_of);
            place_row(filled[r]);
        }
    }

    const layout = {};
    filled.forEach((ids, r) => ids.forEach((id, i) => layout[id] = { x: slot(i, ids.length), y: (r + 1) * ROW }));
    // in the stations' own list order, so the same flow always gives an equal object
    return Object.fromEntries(station_ids(form).map((id) => [id, layout[id]]).filter(([, p]) => p !== undefined));
}

// is a spot clear of every box in positions (with a gap around it)?
function spot_free(positions, p)
{
    for (const q of Object.values(positions))
    {
        if (Math.abs(q.x - p.x) < STATION_W + 16 && Math.abs(q.y - p.y) < STATION_H + 30)
            return false;
    }
    return true;
}

/**
 * The free spot nearest near (on Tidy up's grid around it) where a new station's box fits without covering another.
 */
export function free_spot(positions, near)
{
    if (spot_free(positions, near))
        return { x: near.x, y: near.y };
    // rings of grid spots around near, closest first
    for (let ring = 1; ring <= 12; ring++)
    {
        const spots = [];
        for (let dx = -ring; dx <= ring; dx++)
        {
            for (let dy = -ring; dy <= ring; dy++)
            {
                if (Math.max(Math.abs(dx), Math.abs(dy)) === ring)
                    spots.push({ x: near.x + dx * COL, y: near.y + dy * ROW, d: Math.hypot(dx * COL, dy * ROW) });
            }
        }
        // closest first; ties go below, then to the right, so the result never depends on the sort
        spots.sort((a, b) => a.d - b.d || b.y - a.y || b.x - a.x);
        const found = spots.find((s) => spot_free(positions, s));
        if (found)
            return { x: found.x, y: found.y };
    }
    return { x: near.x, y: near.y };
}

// a saved position, if it's a usable one
function saved(form, id)
{
    const p = form.layout?.[id];
    return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null;
}

/**
 * Every station's position: the saved layout (or Tidy up's, if it was never laid out). Stations missing from a saved
 * layout (added in the List view) go in free spots below the rest (clear of a moved Entrance or Exit too), in list
 * order; positions of stations that are gone are left out.
 */
export function station_layout(form)
{
    if (form.layout === null)
        return tidy_layout(form);
    const placed = {};
    const missing = [];
    for (const id of station_ids(form))
    {
        const p = saved(form, id);
        if (p)
            placed[id] = p;
        else
            missing.push(id);
    }
    const ends = {};
    for (const id of [ENTRANCE, EXIT])
    {
        if (saved(form, id))
            ends[id] = saved(form, id);
    }
    for (const id of missing)
    {
        const ys = Object.values(placed).map((p) => p.y);
        const xs = Object.values(placed).map((p) => p.x);
        const below = ys.length === 0 ? { x: 0, y: ROW } : { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: Math.max(...ys) + ROW };
        placed[id] = free_spot({ ...placed, ...ends }, below);
    }
    return placed;
}

/**
 * Where the Entrance and Exit go for these station positions: centred over all of them, one row above the highest
 * and one below the lowest.
 */
export function end_positions(stations)
{
    const all = Object.values(stations);
    if (all.length === 0)
        return { [ENTRANCE]: { x: 0, y: 0 }, [EXIT]: { x: 0, y: 2 * ROW } };
    const xs = all.map((p) => p.x);
    const ys = all.map((p) => p.y);
    const x = (Math.min(...xs) + Math.max(...xs)) / 2;
    return { [ENTRANCE]: { x: x, y: Math.min(...ys) - ROW }, [EXIT]: { x: x, y: Math.max(...ys) + ROW } };
}

// every box's position: the stations, the Entrance and the Exit (where they were moved to, if they were)
export function node_positions(form)
{
    const stations = station_layout(form);
    const ends = end_positions(stations);
    for (const id of [ENTRANCE, EXIT])
        ends[id] = saved(form, id) ?? ends[id];
    return { ...stations, ...ends };
}

// --- lines ----------------------------------------------------------------------------------------------------------

/**
 * The curve of a route's line from box A (centre ax, ay; size aw x ah) to box B, as a cubic Bézier:
 * { sx, sy, c1x, c1y, c2x, c2y, ex, ey }.
 * B well below A: out of A's bottom, into B's top. B beside or above A: out of the side facing B and into B's side
 * facing A; if they're stacked (B above A, overlapping across), out of A's right side and round into B's right side.
 */
export function route_curve(ax, ay, aw, ah, bx, by, bw, bh, out_dx, in_dx, side, bulge)
{
    "worklet";
    // the route's plan (see route_plans); all 0 when it has none
    const odx = out_dx || 0;
    const idx = in_dx || 0;
    const sd = side || 0;
    const extra = bulge || 0;
    // going round the boxes in between: out of A's side and into B's same side, bulging out past them
    if (sd !== 0)
    {
        const sx = ax + sd * aw / 2;
        const ex = bx + sd * bw / 2;
        // the curve reaches about 3/4 of the way to its control points
        const reach = (BYPASS_CLEAR + extra) / 0.75;
        const out = sd > 0 ? Math.max(sx, ex) + reach : Math.min(sx, ex) - reach;
        return { sx: sx, sy: ay, c1x: out, c1y: ay, c2x: out, c2y: by, ex: ex, ey: by };
    }
    const gap = (by - bh / 2) - (ay + ah / 2);
    if (gap > 12)
    {
        const k = Math.max(24, gap * 0.5);
        const sx = ax + odx;
        const ex = bx + idx;
        return { sx: sx, sy: ay + ah / 2, c1x: sx, c1y: ay + ah / 2 + k, c2x: ex, c2y: by - bh / 2 - k, ex: ex, ey: by - bh / 2 };
    }
    if (Math.abs(bx - ax) < (aw + bw) / 2 + 12)
    {
        const sx = ax + aw / 2;
        const ex = bx + bw / 2;
        const k = 40 + Math.abs(by - ay) * 0.3;
        const out = Math.max(sx, ex) + k;
        return { sx: sx, sy: ay, c1x: out, c1y: ay, c2x: out, c2y: by, ex: ex, ey: by };
    }
    const dir = bx > ax ? 1 : -1;
    const sx = ax + dir * aw / 2;
    const ex = bx - dir * bw / 2;
    const k = Math.max(24, Math.abs(ex - sx) * 0.5);
    return { sx: sx, sy: ay, c1x: sx + dir * k, c1y: ay, c2x: ex - dir * k, c2y: by, ex: ex, ey: by };
}

// a point on a curve from route_curve, t from 0 to 1
export function curve_point(c, t)
{
    "worklet";
    const u = 1 - t;
    const a = u * u * u;
    const b = 3 * u * u * t;
    const d = 3 * u * t * t;
    const e = t * t * t;
    return { x: a * c.sx + b * c.c1x + d * c.c2x + e * c.ex, y: a * c.sy + b * c.c1y + d * c.c2y + e * c.ey };
}

// one decimal place, so path strings stay short
function n1(v)
{
    "worklet";
    return Math.round(v * 10) / 10;
}

// how far a line runs on into its arrowhead's base (see curve_shape)
const ARROW_JOIN = 0.5;

/**
 * What's drawn for a curve from route_curve (or one part of the way between two, while the map moves; see
 * flow_motion.js): { d, arrow, mx, my } as for route_shape.
 */
export function curve_shape(c)
{
    "worklet";
    // a number that isn't one would make the SVG path invalid, which crashes the app: draw nothing instead
    if (!Number.isFinite(c.sx + c.sy + c.c1x + c.c1y + c.c2x + c.c2y + c.ex + c.ey))
        return { d: "M0 0", arrow: "M0 0", mx: 0, my: 0 };
    // the arrowhead points the way the line arrives
    let dx = c.ex - c.c2x;
    let dy = c.ey - c.c2y;
    const len = Math.hypot(dx, dy);
    if (len < 0.001)
    {
        dx = 0;
        dy = 1;
    }
    else
    {
        dx /= len;
        dy /= len;
    }
    const L = 9;
    const W = 5.5;
    const bx1 = c.ex - dx * L - dy * W;
    const by1 = c.ey - dy * L + dx * W;
    const bx2 = c.ex - dx * L + dy * W;
    const by2 = c.ey - dy * L - dx * W;
    const m = curve_point(c, 0.5);
    // the line stops where the arrowhead starts (overlapping it a hair, so no seam shows), so it doesn't run through
    // the arrowhead and poke out past its tip; its last handle moves back the same way, so it still arrives straight
    const back = L - ARROW_JOIN;
    const ex = c.ex - dx * back;
    const ey = c.ey - dy * back;
    const c2x = c.c2x - dx * back;
    const c2y = c.c2y - dy * back;
    return {
        d: `M${n1(c.sx)} ${n1(c.sy)}C${n1(c.c1x)} ${n1(c.c1y)} ${n1(c2x)} ${n1(c2y)} ${n1(ex)} ${n1(ey)}`,
        arrow: `M${n1(c.ex)} ${n1(c.ey)}L${n1(bx1)} ${n1(by1)}L${n1(bx2)} ${n1(by2)}Z`,
        mx: m.x,
        my: m.y,
    };
}

/**
 * What's drawn for a route from box A to box B (see route_curve): { d, arrow, mx, my } - the SVG path of the line,
 * the SVG path of the arrowhead at B, and the middle of the line (where its percentage label goes).
 */
export function route_shape(ax, ay, aw, ah, bx, by, bw, bh, out_dx, in_dx, side, bulge)
{
    "worklet";
    return curve_shape(route_curve(ax, ay, aw, ah, bx, by, bw, bh, out_dx, in_dx, side, bulge));
}

// the curve between two boxes in a positions map, following the route's plan if it has one
export function curve_between(positions, from, to, plan = NO_PLAN)
{
    const a = box_size(from);
    const b = box_size(to);
    const p = positions[from];
    const q = positions[to];
    return route_curve(p.x, p.y, a.w, a.h, q.x, q.y, b.w, b.h, plan.out_dx, plan.in_dx, plan.side, plan.bulge);
}

/**
 * How each route's line is drawn, so lines don't pile up or run through boxes:
 * { "from>to": { out_dx, in_dx, side, bulge } } (see route_curve).
 *   - Lines leaving the bottom of the same box (or arriving at the top of the same box) are spread along that edge,
 *     each at out_dx / in_dx from its middle, in the order of where their other ends are, so they don't cross there.
 *   - A line that would run through another box (like one skipping a station in a column) goes round the side
 *     instead (side 1 = right, -1 = left, whichever is the shorter way round), bulging out far enough to clear them;
 *     lines going round on the same side over the same stretch get their own lanes, further out.
 * Worked out on the JS thread from where the boxes are; while something is dragged, the plans from before it stay.
 */
export function route_plans(form, positions)
{
    const routes = [];
    for (const from of [ENTRANCE, ...station_ids(form)])
    {
        for (const [to] of routes_out(form, from))
        {
            if (positions[from] && positions[to])
                routes.push({ from: from, to: to, key: `${from}>${to}` });
        }
    }
    const boxes = box_list(positions);
    const plans = {};
    const down = [];
    const round = { "1": [], "-1": [] };

    for (const r of routes)
    {
        const a = box_size(r.from);
        const b = box_size(r.to);
        const p = positions[r.from];
        const q = positions[r.to];
        plans[r.key] = { ...NO_PLAN };
        // only lines going down use the top and bottom edges (the others use the sides already)
        if ((q.y - b.h / 2) - (p.y + a.h / 2) <= 12)
            continue;
        const c = route_curve(p.x, p.y, a.w, a.h, q.x, q.y, b.w, b.h);
        const blockers = boxes.filter((box) => box.id !== r.from && box.id !== r.to && curve_hits(c, box));
        if (blockers.length === 0)
        {
            down.push(r);
            continue;
        }
        // how far past the two boxes each side has to bulge to clear the boxes in the way
        const right = Math.max(0, Math.max(...blockers.map((box) => box.x + box.w / 2)) - Math.max(p.x + a.w / 2, q.x + b.w / 2));
        const left = Math.max(0, Math.min(p.x - a.w / 2, q.x - b.w / 2) - Math.min(...blockers.map((box) => box.x - box.w / 2)));
        // the shorter way round first; going round can meet other boxes, so bulge further out (or try the other
        // side) until the line is clear, or take the shorter way if nothing clears it
        const others = boxes.filter((box) => box.id !== r.from && box.id !== r.to);
        const tries = [[right <= left ? 1 : -1, Math.min(right, left)], [right <= left ? -1 : 1, Math.max(right, left)]];
        let chosen = null;
        for (let step = 0; step <= 8 && chosen === null; step++)
        {
            for (const [side, base] of tries)
            {
                const bulge = base + step * COL / 2;
                const curve = route_curve(p.x, p.y, a.w, a.h, q.x, q.y, b.w, b.h, 0, 0, side, bulge);
                if (!others.some((box) => curve_hits(curve, box)))
                {
                    chosen = [side, bulge];
                    break;
                }
            }
        }
        const [side, bulge] = chosen ?? tries[0];
        plans[r.key].side = side;
        plans[r.key].bulge = bulge;
        round[String(side)].push({ key: r.key, top: Math.min(p.y, q.y), bottom: Math.max(p.y, q.y) });
    }

    // lanes: on each side, shorter lines go round closer in; a line moves out one lane for each one already placed
    // that runs alongside it
    for (const list of Object.values(round))
    {
        list.sort((x, y) => (x.bottom - x.top) - (y.bottom - y.top) || (x.key < y.key ? -1 : 1));
        list.forEach((r, i) =>
        {
            const beside = list.slice(0, i).filter((o) => o.top < r.bottom && r.top < o.bottom).length;
            plans[r.key].bulge += beside * LANE;
        });
    }

    // spread the ends of the lines going down along each box's bottom (out) and top (in) edges
    const spread = (group, end, sort_by) =>
    {
        for (const [id, list] of group)
        {
            list.sort(sort_by);
            const w = box_size(id).w;
            const step = list.length < 2 ? 0 : Math.min(PORT_GAP, (w - 32) / (list.length - 1));
            list.forEach((r, i) => plans[r.key][end] = (i - (list.length - 1) / 2) * step);
        }
    };
    const group_by = (pick) =>
    {
        const m = new Map();
        for (const r of down)
            m.set(pick(r), [...(m.get(pick(r)) ?? []), r]);
        return m;
    };
    // by where the other end is: left to right, then top to bottom; then by id so it's always the same
    const by_other = (other) => (x, y) =>
    {
        const px = positions[other(x)];
        const py = positions[other(y)];
        return px.x - py.x || px.y - py.y || (x.key < y.key ? -1 : 1);
    };
    spread(group_by((r) => r.from), "out_dx", by_other((r) => r.to));
    spread(group_by((r) => r.to), "in_dx", by_other((r) => r.from));
    return plans;
}

// does a curve pass through a box (with a little room round it)? Its ends are inside their own boxes' edges, so
// only the boxes in between are checked
function curve_hits(c, box)
{
    const pad = 8;
    for (let i = 1; i < 24; i++)
    {
        const pt = curve_point(c, i / 24);
        if (Math.abs(pt.x - box.x) <= box.w / 2 + pad && Math.abs(pt.y - box.y) <= box.h / 2 + pad)
            return true;
    }
    return false;
}

// how far point is from a curve (measured along 24 straight pieces of it, close enough to touch with a finger)
export function distance_to_curve(c, point)
{
    let best = Infinity;
    let prev = curve_point(c, 0);
    for (let i = 1; i <= 24; i++)
    {
        const next = curve_point(c, i / 24);
        const vx = next.x - prev.x;
        const vy = next.y - prev.y;
        const len2 = vx * vx + vy * vy;
        const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - prev.x) * vx + (point.y - prev.y) * vy) / len2));
        best = Math.min(best, Math.hypot(point.x - (prev.x + t * vx), point.y - (prev.y + t * vy)));
        prev = next;
    }
    return best;
}

// how close (in map points) a dragged box's centre has to be to a line for dropping it there to put it in between
export const LINE_REACH = 22;

/**
 * The route a dragged station would be put on if dropped with its centre at point (see insert_station in flow.js):
 * { from, to } for the nearest line within LINE_REACH that it can go on, or null. positions is where every box is
 * drawn (node_positions), without the dragged station's own lines counting; plans is how the lines are drawn
 * (route_plans, worked out if not given).
 */
export function line_under(form, positions, id, point, plans = route_plans(form, positions))
{
    let best = null;
    let best_d = LINE_REACH;
    for (const from of [ENTRANCE, ...station_ids(form)])
    {
        for (const [to] of routes_out(form, from))
        {
            if (from === id || to === id || !positions[from] || !positions[to])
                continue;
            const d = distance_to_curve(curve_between(positions, from, to, plans[`${from}>${to}`]), point);
            if (d <= best_d && can_insert(form, id, from, to))
            {
                best = { from: from, to: to };
                best_d = d;
            }
        }
    }
    return best;
}

/**
 * The box under a point, or null: boxes is a list of { id, x, y, w, h } (the last one drawn is on top, so it wins).
 * pad makes boxes a little bigger to a finger.
 */
export function box_at(boxes, px, py, pad = 0)
{
    "worklet";
    for (let i = boxes.length - 1; i >= 0; i--)
    {
        const b = boxes[i];
        if (Math.abs(px - b.x) <= b.w / 2 + pad && Math.abs(py - b.y) <= b.h / 2 + pad)
            return b.id;
    }
    return null;
}

// the boxes for box_at, from node_positions: the Entrance and Exit first, so stations are on top
export function box_list(positions)
{
    const ids = [ENTRANCE, EXIT, ...Object.keys(positions).filter((id) => id !== ENTRANCE && id !== EXIT)];
    return ids.filter((id) => positions[id]).map((id) => ({ id: id, ...positions[id], ...box_size(id) }));
}

/**
 * The map's edges around every box, with a margin: { left, top, right, bottom } in map points.
 */
export function map_bounds(positions, margin = 48)
{
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const [id, p] of Object.entries(positions))
    {
        const { w, h } = box_size(id);
        left = Math.min(left, p.x - w / 2);
        right = Math.max(right, p.x + w / 2);
        top = Math.min(top, p.y - h / 2);
        bottom = Math.max(bottom, p.y + h / 2);
    }
    if (left === Infinity)
        return { left: -margin, top: -margin, right: margin, bottom: margin };
    return { left: left - margin, top: top - margin, right: right + margin, bottom: bottom + margin };
}

// how far past the map's edges it can be scrolled: this share of what's showing (so zooming near an edge doesn't
// bump into it)
export const SCROLL_ROOM = 1 / 3;

/**
 * The map's offset on screen (tx, ty: a map point (x, y) is drawn at (x * z + tx, y * z + ty)) kept within reach at
 * zoom z. What's showing is the view (fit.w by fit.h) less fit.top_room at the top and fit.bottom_room at the bottom.
 * A map that fits there can go anywhere in it; a bigger one can be scrolled until SCROLL_ROOM of what's showing is
 * empty past its edge, but no further, so some of the map always shows.
 *
 * @param {object} fit - { left, right, top, bottom } (the map's edges, as map_bounds gives) and w, h, top_room,
 *                       bottom_room (the view).
 */
export function clamp_offset(fit, z, tx, ty)
{
    "worklet";
    const room_x = fit.w * SCROLL_ROOM;
    const room_y = (fit.h - fit.top_room - fit.bottom_room) * SCROLL_ROOM;
    // the offsets that put the map's left edge at the view's left, and its right edge at the view's right
    const at_left = -fit.left * z;
    const at_right = fit.w - fit.right * z;
    const at_top = fit.top_room - fit.top * z;
    const at_bottom = fit.h - fit.bottom_room - fit.bottom * z;
    const low_x = Math.min(at_left, at_right - room_x);
    const high_x = Math.max(at_right, at_left + room_x);
    const low_y = Math.min(at_top, at_bottom - room_y);
    const high_y = Math.max(at_bottom, at_top + room_y);
    return { x: Math.min(high_x, Math.max(low_x, tx)), y: Math.min(high_y, Math.max(low_y, ty)) };
}
