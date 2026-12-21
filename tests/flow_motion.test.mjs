// Checks for src/lib/flow_motion.js: the sums behind the map's movement.

import assert from "node:assert/strict";
import { test } from "node:test";

import { curve_shape, route_curve, route_shape } from "../src/lib/flow_geometry.js";
import {
    appear, blend, blend_curve, drawn_positions, EDGE_SPEED, EDGE_ZONE, edge_speed, gone, moving_point, same_plans,
    same_positions, split_segments,
} from "../src/lib/flow_motion.js";

const FROM = { entrance: { x: 0, y: 0 }, s1: { x: 100, y: 200 }, s2: { x: -50, y: 40 } };
const TO = { entrance: { x: 0, y: 0 }, s1: { x: 300, y: 100 }, s3: { x: 10, y: 10 } };

test("blend goes from a to b", () =>
{
    assert.equal(blend(10, 30, 0), 10);
    assert.equal(blend(10, 30, 1), 30);
    assert.equal(blend(10, 30, 0.25), 15);
    assert.equal(blend(30, 10, 0.5), 20);
});

test("a moved box glides from its old place to its new one", () =>
{
    assert.deepEqual(moving_point(FROM, TO, 0, "s1"), { x: 100, y: 200 });
    assert.deepEqual(moving_point(FROM, TO, 0.5, "s1"), { x: 200, y: 150 });
    assert.deepEqual(moving_point(FROM, TO, 1, "s1"), { x: 300, y: 100 });
    // one that didn't move stays put
    assert.deepEqual(moving_point(FROM, TO, 0.3, "entrance"), { x: 0, y: 0 });
});

test("a new box is in its place from the start (it fades in there), and a gone one isn't drawn", () =>
{
    assert.deepEqual(moving_point(FROM, TO, 0, "s3"), { x: 10, y: 10 });
    assert.deepEqual(moving_point(FROM, TO, 0.5, "s3"), { x: 10, y: 10 });
    assert.equal(moving_point(FROM, TO, 0.5, "s2"), null);
    assert.equal(moving_point(FROM, TO, 1, "s2"), null);
});

test("past the end it's simply the new place", () =>
{
    assert.deepEqual(moving_point(FROM, TO, 1.2, "s1"), { x: 300, y: 100 });
});

test("only something new fades in", () =>
{
    assert.equal(appear(true, 0), 1);
    assert.equal(appear(true, 0.4), 1);
    assert.equal(appear(false, 0), 0);
    assert.equal(appear(false, 0.4), 0.4);
    assert.equal(appear(false, 1), 1);
    // kept within 0 to 1
    assert.equal(appear(false, 1.3), 1);
    assert.equal(appear(false, -0.2), 0);
});

test("a new change starts from wherever things are drawn", () =>
{
    assert.deepEqual(drawn_positions(FROM, TO, 0.5), { entrance: { x: 0, y: 0 }, s1: { x: 200, y: 150 }, s3: { x: 10, y: 10 } });
    assert.deepEqual(drawn_positions(FROM, TO, 1), TO);
    // a copy: changing it leaves TO alone
    const d = drawn_positions(FROM, TO, 1);
    d.s1.x = 5;
    assert.equal(TO.s1.x, 300);
});

test("a line's curve blends point by point, and is drawn the same way as a whole one", () =>
{
    // diagonal lines, so every point of each curve is different from the others
    const a = route_curve(0, 0, 160, 60, 120, 260, 160, 60, 10, -10, 0, 0);
    const b = route_curve(0, 0, 160, 60, 300, 20, 160, 60, 0, 0, 0, 0);
    assert.equal(new Set(Object.values(a)).size > 4, true);
    assert.deepEqual(blend_curve(a, b, 0), a);
    assert.deepEqual(blend_curve(a, b, 1), b);
    const m = blend_curve(a, b, 0.5);
    for (const k of Object.keys(a))
        assert.equal(m[k], (a[k] + b[k]) / 2, k);
    assert.deepEqual(curve_shape(b), route_shape(0, 0, 160, 60, 300, 20, 160, 60, 0, 0, 0, 0));
    // route_shape is curve_shape of route_curve, whatever the plan
    const round = route_curve(0, 0, 160, 60, 0, 400, 160, 60, 6, -6, -1, 24);
    assert.deepEqual(route_shape(0, 0, 160, 60, 0, 400, 160, 60, 6, -6, -1, 24), curve_shape(round));
});

test("a line that starts going round a box bends there smoothly", () =>
{
    const straight = route_curve(0, 0, 160, 60, 0, 400, 160, 60, 0, 0, 0, 0);
    const round = route_curve(0, 0, 160, 60, 0, 400, 160, 60, 0, 0, 1, 20);
    // halfway, its middle is halfway out to the side
    const mid = curve_shape(blend_curve(straight, round, 0.5));
    const start = curve_shape(straight);
    const end = curve_shape(round);
    assert.ok(mid.mx > start.mx && mid.mx < end.mx);
    assert.match(mid.d, /^M[-\d.]+ [-\d.]+C/);
});

test("same_positions and same_plans notice any change", () =>
{
    assert.ok(same_positions(FROM, structuredClone(FROM)));
    assert.ok(!same_positions(FROM, TO));
    assert.ok(!same_positions(FROM, { ...FROM, s1: { x: 100, y: 201 } }));
    assert.ok(!same_positions(FROM, { ...FROM, s4: { x: 0, y: 0 } }));
    const { s2: _, ...fewer } = FROM;
    assert.ok(!same_positions(FROM, { ...fewer, s9: { x: -50, y: 40 } }));

    const plans = { "a>b": { out_dx: 0, in_dx: 0, side: 0, bulge: 0 }, "b>c": { out_dx: 4, in_dx: -4, side: 1, bulge: 12 } };
    assert.ok(same_plans(plans, structuredClone(plans)));
    for (const field of ["out_dx", "in_dx", "side", "bulge"])
    {
        assert.ok(!same_plans(plans, { ...plans, "b>c": { ...plans["b>c"], [field]: 99 } }), field);
        assert.ok(!same_plans(plans, { ...plans, "a>b": { ...plans["a>b"], [field]: 99 } }), field);
    }
    assert.ok(!same_plans(plans, { "a>b": plans["a>b"] }));
    assert.ok(!same_plans(plans, { "a>b": plans["a>b"], "a>c": plans["b>c"] }));
});

test("gone lists what was there and isn't now", () =>
{
    assert.deepEqual(gone(FROM, TO), ["s2"]);
    assert.deepEqual(gone(TO, FROM), ["s3"]);
    assert.deepEqual(gone(FROM, FROM), []);
});

test("dragging near an edge scrolls, faster closer to it", () =>
{
    const lo = 64;
    const hi = 700;
    assert.equal(edge_speed(380, lo, hi), 0);
    assert.equal(edge_speed(lo + EDGE_ZONE, lo, hi), 0);
    assert.equal(edge_speed(hi - EDGE_ZONE, lo, hi), 0);
    assert.equal(edge_speed(lo, lo, hi), -EDGE_SPEED);
    assert.equal(edge_speed(hi, lo, hi), EDGE_SPEED);
    assert.equal(edge_speed(lo + EDGE_ZONE / 2, lo, hi), -EDGE_SPEED / 2);
    assert.equal(edge_speed(hi - EDGE_ZONE / 4, lo, hi), EDGE_SPEED * 3 / 4);
    // past the edge (under the switch, or off the view): no faster than at it
    assert.equal(edge_speed(lo - 40, lo, hi), -EDGE_SPEED);
    assert.equal(edge_speed(hi + 40, lo, hi), EDGE_SPEED);
    // a view too small to have a middle doesn't scroll
    assert.equal(edge_speed(lo, lo, lo + 2.5 * EDGE_ZONE), 0);
});

test("the split bar's segments follow the percentages, in order", () =>
{
    const r = split_segments([60, 40]);
    assert.deepEqual(r.segments, [{ start: 0, size: 0.6 }, { start: 0.6, size: 0.4 }]);
    assert.equal(r.total, 100);
    assert.equal(r.over, false);
    // floating-point dust doesn't count as over (0.15 + 83.95 + 15.9 is 100.00000000000001 in JavaScript)
    assert.ok(0.15 + 83.95 + 15.9 > 100);
    const dusty = split_segments([0.15, 83.95, 15.9]);
    assert.equal(dusty.total, 100);
    assert.equal(dusty.over, false);
});

test("blanks are empty segments that keep the others in step, and room is left for what's not placed", () =>
{
    const r = split_segments([30, null, 20, -5, NaN]);
    assert.deepEqual(r.segments.map((s) => s.size), [0.3, 0, 0.2, 0, 0]);
    assert.deepEqual(r.segments.map((s) => s.start), [0, 0.3, 0.3, 0.5, 0.5]);
    assert.equal(r.total, 50);
    assert.equal(r.over, false);
    assert.deepEqual(split_segments([]), { segments: [], total: 0, over: false });
});

test("past 100% the segments shrink to fit and the bar says it's over", () =>
{
    const r = split_segments([80, 70]);
    assert.equal(r.total, 150);
    assert.equal(r.over, true);
    assert.deepEqual(r.segments, [{ start: 0, size: 80 / 150 }, { start: 80 / 150, size: 70 / 150 }]);
    const end = r.segments.at(-1);
    assert.ok(Math.abs(end.start + end.size - 1) < 1e-12);
});

test("a slanted line stops at its arrowhead's base and still arrives heading the way the arrow points", () =>
{
    // ends going down and to the right, so moving the last handle wrongly would bend the end
    const c = { sx: 0, sy: 0, c1x: 0, c1y: 80, c2x: 100, c2y: 100, ex: 160, ey: 180 };
    const shape = curve_shape(c);
    assert.match(shape.arrow, /^M160 180L/, "the arrow's tip is at the box");
    const [, , c2x, c2y, ex, ey] = shape.d.slice(shape.d.indexOf("C") + 1).split(" ").map(Number);
    assert.ok(Math.abs(Math.hypot(ex - c.ex, ey - c.ey) - 8.5) < 0.15, `ends 8.5 short of the tip, not at (${ex}, ${ey})`);
    const was = [c.ex - c.c2x, c.ey - c.c2y];
    const now = [ex - c2x, ey - c2y];
    const cos = (was[0] * now[0] + was[1] * now[1]) / (Math.hypot(...was) * Math.hypot(...now));
    assert.ok(cos > 0.9999, "the end of the line points the same way");
    assert.ok(Math.abs(Math.hypot(...now) - Math.hypot(...was)) < 0.15, "and its last handle keeps its length");
});
