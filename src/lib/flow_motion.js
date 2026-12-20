"use strict";

/**
 * The map's movement (src/flow/FlowMap.js), as plain sums with no React or Skia, so it can be tested on its own.
 *
 * When the flow changes (a station dropped, Tidy up, Undo, a route added), the map doesn't jump to the new picture:
 * one number, t, goes from 0 to 1 over MOVE_MS, and everything is drawn part of the way between where it was
 * ("from") and where it now belongs ("to"):
 *   - a box that moved glides there (moving_point)
 *   - a new box or line fades in (appear), and a removed one fades out (drawn by the map from what it was)
 *   - a line blends its old curve into its new one (blend_curve), so it bends smoothly even when it now goes round
 *     another box
 * With Reduce Motion on, Reanimated jumps t straight to 1, so everything is just in its new place.
 *
 * The functions marked "worklet" also run on the UI thread, every frame of the movement.
 */

// how long a change takes to settle, in milliseconds
export const MOVE_MS = 240;
// while a box is dragged near an edge of the map, the map scrolls: from this far in from the edge (in screen points),
// faster the closer the finger gets, up to EDGE_SPEED points a second at the edge itself
export const EDGE_ZONE = 56;
export const EDGE_SPEED = 700;

// part of the way from a to b (t from 0 to 1)
export function blend(a, b, t)
{
    "worklet";
    return a + (b - a) * t;
}

/**
 * Where box id is drawn at t: part of the way from its old place to its new one; its new place if it's new (it fades
 * in there instead, see appear) or t has reached 1; null if it's no longer on the map.
 * @param {object} from - Positions by id when the change started ({ x, y }).
 * @param {object} to - Positions by id after it.
 */
export function moving_point(from, to, t, id)
{
    "worklet";
    const b = to[id];
    if (b === undefined)
        return null;
    const a = from[id];
    if (a === undefined || t >= 1)
        return b;
    return { x: blend(a.x, b.x, t), y: blend(a.y, b.y, t) };
}

// how much of something to draw at t: a box (or line) that wasn't there before fades in; anything else is all there
export function appear(was_there, t)
{
    "worklet";
    return was_there ? 1 : Math.min(1, Math.max(0, t));
}

/**
 * A curve from route_curve (flow_geometry.js) part of the way to another: each of its points blended. A line that
 * changes which side of its boxes it leaves from, or starts going round a box, bends smoothly into its new shape.
 */
export function blend_curve(c0, c1, t)
{
    "worklet";
    return {
        sx: blend(c0.sx, c1.sx, t), sy: blend(c0.sy, c1.sy, t),
        c1x: blend(c0.c1x, c1.c1x, t), c1y: blend(c0.c1y, c1.c1y, t),
        c2x: blend(c0.c2x, c1.c2x, t), c2y: blend(c0.c2y, c1.c2y, t),
        ex: blend(c0.ex, c1.ex, t), ey: blend(c0.ey, c1.ey, t),
    };
}

/**
 * Where every box is drawn at t, by id: the "from" of a new change that comes while one is still moving, so it
 * carries on from where things are instead of jumping. Boxes that were on their way out are left out.
 */
export function drawn_positions(from, to, t)
{
    const out = {};
    for (const id of Object.keys(to))
    {
        const p = moving_point(from, to, t, id);
        out[id] = { x: p.x, y: p.y };
    }
    return out;
}

// do two positions maps have the same boxes in the same places?
export function same_positions(a, b)
{
    const ids = Object.keys(a);
    if (ids.length !== Object.keys(b).length)
        return false;
    return ids.every((id) => b[id] !== undefined && a[id].x === b[id].x && a[id].y === b[id].y);
}

// do two route_plans maps (flow_geometry.js) have the same routes, drawn the same way?
export function same_plans(a, b)
{
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length)
        return false;
    return keys.every((k) =>
    {
        const p = a[k];
        const q = b[k];
        return q !== undefined && p.out_dx === q.out_dx && p.in_dx === q.in_dx && p.side === q.side && p.bulge === q.bulge;
    });
}

// the keys of before that after doesn't have (the boxes or lines that went), in before's order
export function gone(before, after)
{
    return Object.keys(before).filter((k) => !(k in after));
}

/**
 * How fast to scroll while a dragged box's finger is at p, between the edges lo and hi of the space it can use (all
 * in screen points): 0 away from the edges; near one, up to EDGE_SPEED, negative towards lo. Also 0 if the space is
 * too small to have a middle that doesn't scroll.
 */
export function edge_speed(p, lo, hi)
{
    "worklet";
    if (hi - lo < 3 * EDGE_ZONE)
        return 0;
    if (p < lo + EDGE_ZONE)
        return -EDGE_SPEED * Math.min(1, (lo + EDGE_ZONE - p) / EDGE_ZONE);
    if (p > hi - EDGE_ZONE)
        return EDGE_SPEED * Math.min(1, (p - (hi - EDGE_ZONE)) / EDGE_ZONE);
    return 0;
}

/**
 * The split bar's segments (src/flow/SplitBar.js) for a station's route percentages, in order: { start, size } as
 * fractions of the bar. A blank or negative percentage is an empty segment (kept, so they stay in step with the
 * rows). Past 100% in all, the segments are shrunk to fit the bar, and over is true.
 * @param {(number|null)[]} values - The percentages as typed.
 * @returns {{segments: {start: number, size: number}[], total: number, over: boolean}}
 */
export function split_segments(values)
{
    const parts = values.map((v) => Number.isFinite(v) && v > 0 ? v : 0);
    // toFixed drops floating-point dust, like 33.3 + 33.3 + 33.4 = 99.99999999999999
    const total = Number(parts.reduce((a, b) => a + b, 0).toFixed(6));
    const scale = Math.max(100, total);
    let at = 0;
    const segments = parts.map((v) =>
    {
        const s = { start: at / scale, size: v / scale };
        at += v;
        return s;
    });
    return { segments: segments, total: total, over: total > 100 };
}
