// Checks for the flow map's logic: putting a station in between two others (lib/flow.js), where the map draws things
// (lib/flow_geometry.js), and the map's draft actions (state/draft_reducer.js).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { can_insert, ENTRANCE, EXIT, insert_choices, insert_station, routes_out, station_ids } from "../src/lib/flow.js";
import { check_flow } from "../src/lib/flow_checks.js";
import { blank_form, blank_station, form_to_schema, schema_to_form } from "../src/lib/form_to_schema.js";
import {
    box_at, box_list, box_name_room, box_size, box_text_place, BOX_ICON, BOX_LINE_GAP, BOX_PAD, clamp_offset, COL, SCROLL_ROOM, END_H, END_W, curve_between, curve_point, distance_to_curve, end_positions, free_spot, line_under,
    map_bounds, node_positions, ROW, route_curve, route_plans, route_shape, station_layout, STATION_H, STATION_W,
    tidy_layout,
} from "../src/lib/flow_geometry.js";
import { draft_reducer } from "../src/state/draft_reducer.js";

// a form with the given stations (filled in, so only flow problems show) and routes ({ from: { to: percent } })
function flow(ids, routes, layout = null)
{
    const form = blank_form();
    form.stations = Object.fromEntries(ids.map((id) => [id, { ...blank_station(), name: id, minutes: 3, workers: 1 }]));
    form.routes = structuredClone(routes);
    form.layout = layout;
    return form;
}

// entrance -> s1 -> (s2 60% | s3 40%) -> s4 -> exit, plus s5 with no routes
const DIAMOND = () => flow(["s1", "s2", "s3", "s4", "s5"], {
    entrance: { s1: 100 }, s1: { s2: 60, s3: 40 }, s2: { s4: 100 }, s3: { s4: 100 }, s4: { exit: 100 },
});

// --- putting a station in between ----------------------------------------------------------------------------------

test("insert_station puts a station on a route: it takes the route's percent and place, and goes on 100%", () =>
{
    const form = insert_station(DIAMOND(), "s5", "s1", "s2");
    assert.deepEqual(routes_out(form, "s1"), [["s5", 60], ["s3", 40]]);
    assert.deepEqual(form.routes.s5, { s2: 100 });
    assert.deepEqual(check_flow(form), {}, "a flow with no problems still has none");
});

test("a connected station keeps its routes and gains the new ones", () =>
{
    const start = DIAMOND();
    start.routes.s5 = { exit: 100 };
    start.routes.entrance = { s1: 70, s5: 30 };
    const form = insert_station(start, "s5", "s1", "s2");
    assert.deepEqual(form.routes.entrance, { s1: 70, s5: 30 }, "its route in stays");
    assert.deepEqual(routes_out(form, "s5"), [["exit", 100], ["s2", null]], "its route out stays, the new one is blank");
    assert.deepEqual(routes_out(form, "s1"), [["s5", 60], ["s3", 40]]);
});

test("a route the station already had into it is joined with the one it's put on", () =>
{
    // s1 already sends 40% to s3; putting s3 on s1 -> s2 (60%) gives s1 -> s3 100%
    const form = insert_station(DIAMOND(), "s3", "s1", "s2");
    assert.deepEqual(routes_out(form, "s1"), [["s3", 100]]);
    assert.deepEqual(routes_out(form, "s3"), [["s4", 100], ["s2", null]]);
    // with a third route, the joined percent shows (not just the 100% a single route gets)
    const three = DIAMOND();
    three.routes.s1 = { s2: 50, s3: 30, s5: 20 };
    assert.deepEqual(routes_out(insert_station(three, "s3", "s1", "s2"), "s1"), [["s3", 80], ["s5", 20]]);
});

test("a route the station already had onwards stays as it was", () =>
{
    const start = DIAMOND();
    start.routes.s5 = { s2: 100 };
    const form = insert_station(start, "s5", "s1", "s2");
    assert.deepEqual(form.routes.s5, { s2: 100 });
    assert.deepEqual(routes_out(form, "s1"), [["s5", 60], ["s3", 40]]);
});

test("blank percents are kept blank, or take the other's number", () =>
{
    const start = DIAMOND();
    start.routes.s1 = { s2: null, s3: 40 };
    assert.deepEqual(routes_out(insert_station(start, "s5", "s1", "s2"), "s1"), [["s5", null], ["s3", 40]]);
    // joining: blank + 60 = 60
    const joined = DIAMOND();
    joined.routes.s1 = { s2: 60, s3: null };
    assert.deepEqual(routes_out(insert_station(joined, "s3", "s1", "s2"), "s1"), [["s3", 100]], "a single route out is 100%");
});

test("insert_station refuses loops, missing routes, and the route's own ends", () =>
{
    const form = DIAMOND();
    // s4 comes after s2: s1 -> s4 -> s2 -> s4 would loop
    assert.equal(can_insert(form, "s4", "s1", "s2"), false);
    assert.equal(insert_station(form, "s4", "s1", "s2"), form, "nothing changes");
    // a station that already leads back to the route's start
    const back = DIAMOND();
    back.routes.s5 = { s1: 100 };
    assert.equal(can_insert(back, "s5", "s2", "s4"), false);
    // no such route, its own routes, the Entrance and Exit, unknown stations
    assert.equal(can_insert(form, "s5", "s2", "s3"), false);
    assert.equal(can_insert(form, "s2", "s1", "s2"), false);
    assert.equal(can_insert(form, "s1", "s1", "s2"), false);
    assert.equal(can_insert(form, ENTRANCE, "s1", "s2"), false);
    assert.equal(can_insert(form, EXIT, "s1", "s2"), false);
    assert.equal(can_insert(form, "s9", "s1", "s2"), false);
});

test("a station that already goes to the route's end can still go on it, unless that makes a loop", () =>
{
    // s3 already goes to s2: putting s3 on s1 -> s2 is fine
    const form = flow(["s1", "s2", "s3"], { entrance: { s1: 100 }, s1: { s2: 100 }, s2: { exit: 100 }, s3: { s2: 100 } });
    assert.equal(can_insert(form, "s3", "s1", "s2"), true);
    // and s2 -> s3 with s1 -> s3: putting s3 on s1 -> s2 would make s2 -> s3 -> s2
    const loop = flow(["s1", "s2", "s3"], { entrance: { s1: 100 }, s1: { s2: 100 }, s2: { s3: 100 }, s3: { exit: 100 } });
    assert.equal(can_insert(loop, "s3", "s1", "s2"), false);
});

test("insert_choices lists every route a station can go on, Entrance first, then flow order", () =>
{
    assert.deepEqual(insert_choices(DIAMOND(), "s5"), [
        ["entrance", "s1"], ["s1", "s2"], ["s1", "s3"], ["s2", "s4"], ["s3", "s4"], ["s4", "exit"],
    ]);
    // s4 can only go before the stations after it: there are none, and every route before it leads to it
    assert.deepEqual(insert_choices(DIAMOND(), "s4"), []);
    // s2 can go beside itself (s1 -> s3) or before s4 from s3, but not after s4 (s2 leads to s4) or before s1
    assert.deepEqual(insert_choices(DIAMOND(), "s2"), [["s1", "s3"], ["s3", "s4"]]);
});

// --- Tidy up -------------------------------------------------------------------------------------------------------

// do any two boxes in a positions map overlap?
function overlaps(positions)
{
    const ids = Object.keys(positions);
    for (let i = 0; i < ids.length; i++)
    {
        for (let j = i + 1; j < ids.length; j++)
        {
            const a = positions[ids[i]];
            const b = positions[ids[j]];
            if (Math.abs(a.x - b.x) < STATION_W && Math.abs(a.y - b.y) < STATION_H)
                return `${ids[i]} and ${ids[j]}`;
        }
    }
    return null;
}

test("tidy_layout puts a straight line in one column, top to bottom", () =>
{
    const form = flow(["s1", "s2", "s3"], { entrance: { s1: 100 }, s1: { s2: 100 }, s2: { s3: 100 }, s3: { exit: 100 } });
    assert.deepEqual(tidy_layout(form), { s1: { x: 0, y: ROW }, s2: { x: 0, y: 2 * ROW }, s3: { x: 0, y: 3 * ROW } });
});

test("tidy_layout puts a split side by side, centred", () =>
{
    const form = DIAMOND();
    delete form.stations.s5;
    assert.deepEqual(tidy_layout(form), {
        s1: { x: 0, y: ROW }, s2: { x: -COL / 2, y: 2 * ROW }, s3: { x: COL / 2, y: 2 * ROW }, s4: { x: 0, y: 3 * ROW },
    });
    // a station with no routes in goes in the top row, beside the first
    const layout = tidy_layout(DIAMOND());
    assert.equal(layout.s5.y, ROW);
    assert.equal(layout.s1.y, ROW);
    assert.equal(overlaps(layout), null);
});

test("tidy_layout puts stations under the ones they come from, so lines don't cross", () =>
{
    // s3 comes from s2 (right), s4 from s1 (left); in list order s3 would be first, crossing the lines
    const form = flow(["s1", "s2", "s3", "s4"], { entrance: { s1: 50, s2: 50 }, s1: { s4: 100 }, s2: { s3: 100 }, s3: { exit: 100 }, s4: { exit: 100 } });
    const layout = tidy_layout(form);
    assert.ok(layout.s1.x < layout.s2.x);
    assert.ok(layout.s4.x < layout.s3.x, "s4 goes under s1, s3 under s2");
});

test("tidy_layout gives every station a place, even in loops or unreachable", () =>
{
    const form = flow(["s1", "s2", "s3", "s4"], { entrance: { s1: 100 }, s1: { s2: 100 }, s2: { s1: 100 }, s4: { s3: 100 } });
    const layout = tidy_layout(form);
    assert.deepEqual(Object.keys(layout), ["s1", "s2", "s3", "s4"]);
    assert.equal(overlaps(layout), null);
    assert.ok(layout.s3.y > layout.s4.y, "s3 still goes below what leads to it");
});

// a random flow with no loops: each station only goes to later ones (or the Exit)
function random_flow(seed, count)
{
    let s = seed;
    const rand = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
    const ids = Array.from({ length: count }, (_, i) => `s${i + 1}`);
    const routes = { entrance: {} };
    for (const id of ids)
    {
        if (rand() < 0.35 || Object.keys(routes.entrance).length === 0)
            routes.entrance[id] = 10;
    }
    ids.forEach((id, i) =>
    {
        routes[id] = {};
        for (let j = i + 1; j < count; j++)
        {
            if (rand() < 0.25)
                routes[id][ids[j]] = 10;
        }
        if (Object.keys(routes[id]).length === 0)
            routes[id].exit = 100;
    });
    // shuffle the list order, so it isn't the flow order
    const shuffled = [...ids].sort(() => rand() - 0.5);
    return flow(shuffled, routes);
}

test("tidy_layout on many random flows: every route goes down, nothing overlaps, same result every time", () =>
{
    for (let seed = 1; seed <= 200; seed++)
    {
        const form = random_flow(seed, 2 + (seed % 14));
        const layout = tidy_layout(form);
        assert.equal(Object.keys(layout).length, station_ids(form).length, `seed ${seed}: every station placed`);
        assert.equal(overlaps(layout), null, `seed ${seed}: overlap`);
        for (const from of station_ids(form))
        {
            for (const [to] of routes_out(form, from))
            {
                if (to !== EXIT)
                    assert.ok(layout[to].y > layout[from].y, `seed ${seed}: ${from} -> ${to} goes down`);
            }
        }
        assert.deepEqual(tidy_layout(form), layout, `seed ${seed}: same again`);
        // a whole number of rows and half-columns, so boxes line up
        for (const p of Object.values(layout))
        {
            assert.ok(p.y % ROW === 0 && (p.x * 2) % COL === 0, `seed ${seed}: on the grid`);
        }
    }
});

// --- positions -----------------------------------------------------------------------------------------------------

test("station_layout uses the saved layout, places stations it's missing, and drops ones that are gone", () =>
{
    const form = DIAMOND();
    assert.deepEqual(station_layout(form), tidy_layout(form), "never laid out: Tidy up's");
    form.layout = { s1: { x: 0, y: 100 }, s2: { x: -80, y: 220 }, s3: { x: 80, y: 220 }, s4: { x: 0, y: 340 }, gone: { x: 5, y: 5 } };
    const layout = station_layout(form);
    assert.deepEqual(Object.keys(layout).sort(), ["s1", "s2", "s3", "s4", "s5"]);
    assert.deepEqual(layout.s2, { x: -80, y: 220 });
    assert.ok(layout.s5.y > 340, "the missing one goes below the rest");
    assert.equal(overlaps(layout), null);
    assert.deepEqual(station_layout(form), layout, "and in the same place every time");
});

test("free_spot keeps a free spot, and finds the nearest free one otherwise", () =>
{
    const taken = { s1: { x: 0, y: 0 } };
    assert.deepEqual(free_spot(taken, { x: 400, y: 0 }), { x: 400, y: 0 });
    const spot = free_spot(taken, { x: 10, y: 10 });
    assert.equal(overlaps({ ...taken, s2: spot }), null);
    assert.ok(Math.hypot(spot.x - 10, spot.y - 10) <= Math.hypot(COL, ROW) + 1, "next to it, not far away");
});

test("the Entrance sits above the highest station and the Exit below the lowest, both centred", () =>
{
    const ends = end_positions({ s1: { x: -100, y: 50 }, s2: { x: 300, y: 400 } });
    assert.deepEqual(ends.entrance, { x: 100, y: 50 - ROW });
    assert.deepEqual(ends.exit, { x: 100, y: 400 + ROW });
    const empty = end_positions({});
    assert.ok(empty.exit.y > empty.entrance.y);
    const all = node_positions(DIAMOND());
    assert.deepEqual(Object.keys(all).sort(), ["entrance", "exit", "s1", "s2", "s3", "s4", "s5"]);
});

// --- lines and touches ---------------------------------------------------------------------------------------------

test("a line downwards leaves the bottom of one box and arrives at the top of the other, with the arrow there", () =>
{
    const c = route_curve(0, 0, 100, 50, 40, 200, 100, 50);
    assert.deepEqual([c.sx, c.sy, c.ex, c.ey], [0, 25, 40, 175]);
    const shape = route_shape(0, 0, 100, 50, 40, 200, 100, 50);
    assert.match(shape.d, /^M0 25C/);
    assert.match(shape.arrow, /^M40 175L/, "the arrow's tip is where the line arrives");
    // the line itself stops at the arrowhead's base (9 back from the tip, less a hair of overlap), still heading the
    // same way, so it doesn't show through the arrowhead or poke out past its tip
    const nums = shape.d.slice(shape.d.indexOf("C") + 1).split(/[ ]/).map(Number);
    const [c2x, c2y, ex, ey] = nums.slice(2);
    assert.ok(Math.abs(Math.hypot(ex - c.ex, ey - c.ey) - 8.5) < 0.15, `the line ends 8.5 short of the tip, not at (${ex}, ${ey})`);
    const along = ((c.ex - c.c2x) * (ex - c2x) + (c.ey - c.c2y) * (ey - c2y)) / (Math.hypot(c.ex - c.c2x, c.ey - c.c2y) * Math.hypot(ex - c2x, ey - c2y));
    assert.ok(along > 0.9999, "the line still arrives heading the way the arrow points");
    assert.ok(shape.my > 25 && shape.my < 175, "the middle is between the boxes");
});

test("a line with a broken number is drawn as nothing instead of an invalid path", () =>
{
    const shape = route_shape(0, 0, 100, 50, NaN, 200, 100, 50);
    assert.deepEqual(shape, { d: "M0 0", arrow: "M0 0", mx: 0, my: 0 });
    assert.ok(!route_shape(0, 0, 100, 50, 300, 0, 100, 50, 0, 0, 1, undefined).d.includes("NaN"), "a missing bulge counts as 0");
});

test("lines sideways and upwards use the boxes' sides", () =>
{
    // B to the right, same row: out of A's right side, into B's left side
    const right = route_curve(0, 0, 100, 50, 300, 0, 100, 50);
    assert.deepEqual([right.sx, right.ex], [50, 250]);
    // B to the left
    const left = route_curve(0, 0, 100, 50, -300, 0, 100, 50);
    assert.deepEqual([left.sx, left.ex], [-50, -250]);
    // B straight above: round the right-hand side
    const up = route_curve(0, 200, 100, 50, 0, 0, 100, 50);
    assert.deepEqual([up.sx, up.sy, up.ex, up.ey], [50, 200, 50, 0]);
    assert.ok(up.c1x > 50, "bulges out to the right");
});

test("distance_to_curve is about 0 on the line and grows away from it", () =>
{
    const c = route_curve(0, 0, 100, 50, 0, 300, 100, 50);
    const mid = curve_point(c, 0.5);
    assert.ok(distance_to_curve(c, mid) < 0.5);
    assert.ok(Math.abs(distance_to_curve(c, { x: mid.x + 30, y: mid.y }) - 30) < 1);
});

test("line_under finds the line under a dragged station's centre, only where it can go", () =>
{
    const form = DIAMOND();
    const positions = node_positions(form);
    const on = (from, to) =>
    {
        const a = box_size(from);
        const b = box_size(to);
        const p = positions[from];
        const q = positions[to];
        return curve_point(route_curve(p.x, p.y, a.w, a.h, q.x, q.y, b.w, b.h), 0.5);
    };
    assert.deepEqual(line_under(form, positions, "s5", on("s1", "s2")), { from: "s1", to: "s2" });
    assert.deepEqual(line_under(form, positions, "s5", on("s4", "exit")), { from: "s4", to: "exit" });
    const near = on("s1", "s3");
    assert.deepEqual(line_under(form, positions, "s5", { x: near.x + 10, y: near.y }), { from: "s1", to: "s3" }, "close is enough");
    assert.equal(line_under(form, positions, "s5", { x: near.x + 200, y: near.y }), null, "far away is nothing");
    assert.equal(line_under(form, positions, "s4", on("s1", "s2")), null, "s4 there would make a loop");
    assert.equal(line_under(form, positions, "s4", on("s4", "exit")), null, "its own lines don't count");
});

// does the curve of from -> to (as planned) go through any box other than its own two?
function runs_through(form, positions, plans, from, to)
{
    const c = curve_between(positions, from, to, plans[`${from}>${to}`]);
    return box_list(positions).filter((box) => box.id !== from && box.id !== to).filter((box) =>
    {
        for (let i = 1; i < 24; i++)
        {
            const p = curve_point(c, i / 24);
            if (Math.abs(p.x - box.x) <= box.w / 2 && Math.abs(p.y - box.y) <= box.h / 2)
                return true;
        }
        return false;
    }).map((box) => box.id);
}

test("a line skipping a station in a column goes round it instead of through it", () =>
{
    // entrance -> s1 -> s2 -> s3 -> exit, and s1 -> s3 skipping s2: all in one column
    const form = flow(["s1", "s2", "s3"], { entrance: { s1: 100 }, s1: { s2: 50, s3: 50 }, s2: { s3: 100 }, s3: { exit: 100 } });
    form.layout = { s1: { x: 0, y: ROW }, s2: { x: 0, y: 2 * ROW }, s3: { x: 0, y: 3 * ROW } };
    const positions = node_positions(form);
    const plans = route_plans(form, positions);
    assert.notEqual(plans["s1>s3"].side, 0, "s1 -> s3 goes round");
    assert.equal(plans["s1>s2"].side, 0);
    assert.equal(plans["s2>s3"].side, 0);
    for (const [from, to] of [["entrance", "s1"], ["s1", "s2"], ["s1", "s3"], ["s2", "s3"], ["s3", "exit"]])
        assert.deepEqual(runs_through(form, positions, plans, from, to), [], `${from} -> ${to}`);
    // without its plan it would have gone straight through s2
    assert.deepEqual(runs_through(form, positions, {}, "s1", "s3"), ["s2"]);
});

test("lines going round on the same side over the same stretch get their own lanes", () =>
{
    // a column of five; s1 -> s4 and s1 -> s5 both skip s2 and s3
    const form = flow(["s1", "s2", "s3", "s4", "s5"], {
        entrance: { s1: 100 }, s1: { s2: 50, s4: 25, s5: 25 }, s2: { s3: 100 }, s3: { s4: 100 }, s4: { s5: 100 }, s5: { exit: 100 },
    });
    form.layout = Object.fromEntries(["s1", "s2", "s3", "s4", "s5"].map((id, i) => [id, { x: 0, y: (i + 1) * ROW }]));
    const positions = node_positions(form);
    const plans = route_plans(form, positions);
    const a = plans["s1>s4"];
    const b = plans["s1>s5"];
    assert.ok(a.side !== 0 && b.side !== 0);
    assert.ok(a.side !== b.side || Math.abs(a.bulge - b.bulge) >= 16, "they don't run on top of each other");
    for (const [from, to] of [["s1", "s4"], ["s1", "s5"]])
        assert.deepEqual(runs_through(form, positions, plans, from, to), [], `${from} -> ${to}`);
});

test("lines leaving or arriving at the same edge are spread out, in an order that doesn't cross", () =>
{
    const form = DIAMOND();
    delete form.stations.s5;
    const positions = node_positions(form);
    const plans = route_plans(form, positions);
    // s1 -> s2 (left) leaves left of s1 -> s3 (right); s2 -> s4 arrives left of s3 -> s4
    assert.ok(plans["s1>s2"].out_dx < 0 && plans["s1>s3"].out_dx > 0);
    assert.ok(plans["s2>s4"].in_dx < 0 && plans["s3>s4"].in_dx > 0);
    // a box's only line in or out stays in the middle
    assert.equal(plans["entrance>s1"].out_dx, 0);
    assert.equal(plans["entrance>s1"].in_dx, 0);
    assert.equal(plans["s4>exit"].in_dx, 0);
    // and the ends stay on the box
    for (const plan of Object.values(plans))
        assert.ok(Math.abs(plan.out_dx) < STATION_W / 2 && Math.abs(plan.in_dx) < STATION_W / 2);
});

test("route_plans gives the same plans for the same map", () =>
{
    for (let seed = 1; seed <= 40; seed++)
    {
        const form = random_flow(seed, 3 + (seed % 12));
        const positions = node_positions(form);
        assert.deepEqual(route_plans(form, positions), route_plans(form, positions));
    }
});

test("line_under follows a line that goes round", () =>
{
    const form = flow(["s1", "s2", "s3", "s4"], { entrance: { s1: 100 }, s1: { s2: 50, s3: 50 }, s2: { s3: 100 }, s3: { exit: 100 } });
    form.layout = { s1: { x: 0, y: ROW }, s2: { x: 0, y: 2 * ROW }, s3: { x: 0, y: 3 * ROW }, s4: { x: 600, y: 0 } };
    const positions = node_positions(form);
    const plans = route_plans(form, positions);
    const mid = curve_point(curve_between(positions, "s1", "s3", plans["s1>s3"]), 0.5);
    assert.deepEqual(line_under(form, positions, "s4", mid), { from: "s1", to: "s3" });
});

test("box_at finds the box under a point, the top one when they overlap, with an optional finger pad", () =>
{
    const boxes = box_list({ s1: { x: 0, y: 0 }, s2: { x: 20, y: 0 }, entrance: { x: 0, y: -200 }, exit: { x: 0, y: 200 } });
    assert.deepEqual(boxes.map((b) => b.id), ["entrance", "exit", "s1", "s2"], "stations are drawn last, on top");
    assert.equal(box_at(boxes, 10, 0), "s2");
    assert.equal(box_at(boxes, -60, 0), "s1");
    assert.equal(box_at(boxes, 0, -200), "entrance");
    assert.equal(box_at(boxes, 0, 100), null);
    assert.equal(box_at(boxes, -STATION_W / 2 - 6, 0), null);
    assert.equal(box_at(boxes, -STATION_W / 2 - 6, 0, 10), "s1");
});

test("map_bounds covers every box with a margin", () =>
{
    const b = map_bounds({ s1: { x: 0, y: 0 }, exit: { x: 0, y: 300 } }, 10);
    assert.deepEqual(b, { left: -STATION_W / 2 - 10, top: -STATION_H / 2 - 10, right: STATION_W / 2 + 10, bottom: 300 + box_size(EXIT).h / 2 + 10 });
});

test("a moved Entrance or Exit stays where it was put; otherwise they follow the stations", () =>
{
    const form = DIAMOND();
    form.layout = { ...tidy_layout(form), entrance: { x: -300, y: 40 } };
    const all = node_positions(form);
    assert.deepEqual(all.entrance, { x: -300, y: 40 });
    assert.deepEqual(all.exit, end_positions(station_layout(form)).exit, "the Exit wasn't moved, so it's placed as usual");
    // a station added in the List view isn't put on top of a moved Exit
    const crowded = DIAMOND();
    const tidy = tidy_layout(crowded);
    delete tidy.s5;
    const below = { x: (Math.min(...Object.values(tidy).map((p) => p.x)) + Math.max(...Object.values(tidy).map((p) => p.x))) / 2, y: Math.max(...Object.values(tidy).map((p) => p.y)) + ROW };
    crowded.layout = { ...tidy, exit: below };
    const placed = node_positions(crowded);
    assert.equal(overlaps({ s5: placed.s5, exit: placed.exit }), null);
});

test("moved Entrance and Exit positions are saved with the run and come back when it's loaded", () =>
{
    const form = DIAMOND();
    form.layout = { ...tidy_layout(form), entrance: { x: 11, y: -22 }, exit: { x: 33, y: 999 } };
    const back = schema_to_form(form_to_schema(form, "pro")).form;
    assert.deepEqual(back.layout.entrance, { x: 11, y: -22 });
    assert.deepEqual(back.layout.exit, { x: 33, y: 999 });
    assert.deepEqual(node_positions(back), node_positions(form));
});

// --- the map's draft actions ---------------------------------------------------------------------------------------

// a draft with the editor open on the DIAMOND flow
function editing(form = DIAMOND())
{
    let draft = draft_reducer(null, { type: "begin_run", name: "Test", mode: "pro" });
    draft = { ...draft, form: form };
    return draft_reducer(draft, { type: "start_editing" });
}

test("moving a station on a never-laid-out flow keeps every other box where it was drawn, the Entrance and Exit too", () =>
{
    const draft = draft_reducer(editing(), { type: "move_station", id: "s2", position: { x: 999, y: 50 } });
    const tidy = tidy_layout(DIAMOND());
    assert.deepEqual(draft.form.layout, { ...tidy, ...end_positions(tidy), s2: { x: 999, y: 50 } });
    assert.deepEqual(node_positions(draft.form).entrance, end_positions(tidy).entrance, "the Entrance didn't jump");
    assert.equal(draft.history.past.length, 1);
    assert.equal(draft_reducer(draft, { type: "undo" }).form.layout, null, "Undo goes back to never laid out");
    assert.equal(draft_reducer(draft, { type: "move_station", id: "s9", position: { x: 0, y: 0 } }), draft, "no such station");
});

test("adding a station at a spot on the map keeps the others where they were drawn", () =>
{
    const draft = draft_reducer(editing(), { type: "add_station", id: "s6", position: { x: 500, y: 500 } });
    const tidy = tidy_layout(DIAMOND());
    assert.deepEqual(draft.form.layout, { ...tidy, ...end_positions(tidy), s6: { x: 500, y: 500 } });
    // without a spot (the List view), nothing is laid out
    assert.equal(draft_reducer(editing(), { type: "add_station", id: "s6" }).form.layout, null);
});

test("insert_station is one Undo step, takes its drop spot, and drops the split route's star", () =>
{
    let draft = editing();
    draft = { ...draft, starred: { "routes.s1.s2": true, "stations.s1.minutes": true } };
    const after = draft_reducer(draft, { type: "insert_station", id: "s5", from: "s1", to: "s2", position: { x: 7, y: 8 } });
    assert.deepEqual(after.form.routes.s1, { s5: 60, s3: 40 });
    assert.deepEqual(after.form.layout.s5, { x: 7, y: 8 });
    assert.deepEqual(after.starred, { "stations.s1.minutes": true });
    assert.equal(after.history.past.length, 1);
    const undone = draft_reducer(after, { type: "undo" });
    assert.deepEqual(undone.form, draft.form);
    assert.deepEqual(undone.starred, draft.starred);
    // without a spot (Put between, in the sheet) the layout isn't touched
    assert.equal(draft_reducer(draft, { type: "insert_station", id: "s5", from: "s1", to: "s2" }).form.layout, null);
    // a refused one changes nothing and records nothing
    assert.equal(draft_reducer(draft, { type: "insert_station", id: "s4", from: "s1", to: "s2" }), draft);
});

test("the Entrance and Exit can be moved, as one Undo step; unknown ids can't", () =>
{
    const moved = draft_reducer(editing(), { type: "move_station", id: "entrance", position: { x: 5, y: 6 } });
    assert.deepEqual(node_positions(moved.form).entrance, { x: 5, y: 6 });
    const both = draft_reducer(moved, { type: "move_station", id: "exit", position: { x: 7, y: 800 } });
    assert.deepEqual(node_positions(both.form).exit, { x: 7, y: 800 });
    assert.deepEqual(node_positions(both.form).entrance, { x: 5, y: 6 }, "moving the Exit leaves the Entrance");
    assert.equal(draft_reducer(both, { type: "undo" }).form, moved.form);
    assert.equal(draft_reducer(both, { type: "move_station", id: "nowhere", position: { x: 0, y: 0 } }), both);
});

test("Tidy up puts a moved Entrance and Exit back above and below the stations", () =>
{
    const form = DIAMOND();
    form.layout = { ...tidy_layout(form), entrance: { x: 500, y: 900 }, exit: { x: -500, y: -900 } };
    const tidied = draft_reducer(editing(form), { type: "tidy_up" });
    assert.deepEqual(node_positions(tidied.form).entrance, end_positions(tidy_layout(form)).entrance);
    assert.deepEqual(node_positions(tidied.form).exit, end_positions(tidy_layout(form)).exit);
});

test("tidy_up lays everything out again as one step, and doing it twice records nothing more", () =>
{
    const messy = DIAMOND();
    messy.layout = { s1: { x: 900, y: 900 }, s2: { x: 0, y: 0 }, s3: { x: 5, y: 600 }, s4: { x: -400, y: 0 }, s5: { x: 1, y: 1 } };
    const tidied = draft_reducer(editing(messy), { type: "tidy_up" });
    assert.deepEqual(tidied.form.layout, tidy_layout(messy));
    assert.equal(tidied.history.past.length, 1);
    assert.equal(draft_reducer(tidied, { type: "tidy_up" }), tidied);
    // a never-laid-out flow gets its layout saved
    assert.deepEqual(draft_reducer(editing(), { type: "tidy_up" }).form.layout, tidy_layout(DIAMOND()));
});

// --- worklets ------------------------------------------------------------------------------------------------------

// Reanimated copies a worklet's outside values when the function is created, as the file loads, so a module constant a
// worklet uses must be declared above it (one declared below is copied as undefined: lines came out as NaN and the
// app crashed). The same goes for the file's own functions it calls: Reanimated turns each worklet function into a
// value made in file order, so calling one defined further down failed with "undefined is not a function" (route_shape
// calling curve_shape). Node runs these functions without that step, so the other tests can't see it; this reads the
// files.
test("module constants and functions used by top-level worklets are declared above them", () =>
{
    for (const file of ["../src/lib/flow_geometry.js", "../src/flow/FlowMap.js", "../src/lib/flow_motion.js"])
    {
        const lines = readFileSync(new URL(file, import.meta.url), "utf8").split(/\r?\n/);
        const constants = new Map();
        lines.forEach((line, i) =>
        {
            const m = line.match(/^(?:export )?const ([A-Za-z_][A-Za-z0-9_]*) =/) ?? line.match(/^(?:export )?function ([A-Za-z_][A-Za-z0-9_]*)\(/);
            if (m)
                constants.set(m[1], i);
        });
        let checked = 0;
        lines.forEach((line, i) =>
        {
            const m = line.match(/^(?:export )?function ([A-Za-z_][A-Za-z0-9_]*)\(/);
            if (!m || !(lines[i + 2] ?? "").includes('"worklet"'))
                return;
            // the function's body: up to the closing brace at the start of a line
            const end = lines.findIndex((l, j) => j > i && l === "}");
            // (comments left out: they can mention anything)
            const body = lines.slice(i + 1, end).join("\n").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
            for (const [name, at] of constants)
            {
                if (name !== m[1] && new RegExp(`\\b${name}\\b`).test(body))
                    assert.ok(at < i, `${file}: worklet ${m[1]} uses ${name}, declared below it (line ${at + 1})`);
            }
            checked++;
        });
        assert.ok(checked >= 3, `${file}: found the worklets (${checked})`);
    }
});

test("a station's name and the line under it start at its left, centred top to bottom together", () =>
{
    const p = box_text_place(STATION_W, STATION_H, { w: 60, h: 20 }, 17, false, false);
    assert.equal(p.name_x, BOX_PAD);
    assert.equal(p.sub_x, BOX_PAD);
    // 20 + 2 + 17 tall in 64: 12.5 above and below
    assert.equal(p.name_y, (STATION_H - (20 + BOX_LINE_GAP + 17)) / 2);
    assert.equal(p.sub_y, p.name_y + 20 + BOX_LINE_GAP);
    assert.equal(STATION_H - (p.sub_y + 17), p.name_y);
});

test("the Entrance's name is centred both ways, with no line under it", () =>
{
    const p = box_text_place(END_W, END_H, { w: 60, h: 20 }, 0, true, false);
    assert.equal(p.name_x, (END_W - 60) / 2);
    assert.equal(p.name_y, (END_H - 20) / 2);
});

test("the ! goes right after the name, and a long name leaves room for it", () =>
{
    const short = box_text_place(STATION_W, STATION_H, { w: 50, h: 20 }, 17, false, true);
    assert.equal(short.icon_x, BOX_PAD + 50 + 4 + BOX_ICON / 2);
    assert.equal(short.icon_y, short.name_y + 10);
    // a name as wide as it can be: the ! ends at the box's padding, not past it
    const long = box_text_place(STATION_W, STATION_H, { w: 500, h: 20 }, 17, false, true);
    assert.equal(long.icon_x + BOX_ICON / 2, STATION_W - BOX_PAD);
    assert.equal(box_name_room(STATION_W, true), box_name_room(STATION_W, false) - BOX_ICON - 4);
    // centred, the name and ! together sit in the middle
    const mid = box_text_place(END_W, END_H, { w: 40, h: 20 }, 0, true, true);
    const row = 40 + 4 + BOX_ICON;
    assert.equal(mid.name_x, (END_W - row) / 2);
    assert.equal(mid.icon_x + BOX_ICON / 2, (END_W + row) / 2);
});

// a 400 x 800 view with 64 at the top and 100 at the bottom covered: 636 tall showing
const VIEW = { w: 400, h: 800, top_room: 64, bottom_room: 100 };
const SHOWING = VIEW.h - VIEW.top_room - VIEW.bottom_room;

test("a map smaller than the view can go anywhere in it, but not past its edges", () =>
{
    const fit = { ...VIEW, left: 0, right: 200, top: 0, bottom: 300 };
    // anywhere inside: left alone
    assert.deepEqual(clamp_offset(fit, 1, 50, 200), { x: 50, y: 200 });
    // pushed off: its edges stop at the view's
    const pushed = clamp_offset(fit, 1, -500, -500);
    assert.ok(pushed.x === 0 && pushed.y === VIEW.top_room);
    assert.deepEqual(clamp_offset(fit, 1, 900, 900), { x: VIEW.w - 200, y: VIEW.h - VIEW.bottom_room - 300 });
});

test("a map bigger than the view scrolls a third of the view past its edges, and no further", () =>
{
    const fit = { ...VIEW, left: -500, right: 500, top: 0, bottom: 2000 };
    const far_left = clamp_offset(fit, 1, 1e6, 1e6);
    const far_right = clamp_offset(fit, 1, -1e6, -1e6);
    // its left edge comes in to a third of the way across, and its right edge to two thirds
    assert.ok(Math.abs((-500 + far_left.x) - VIEW.w * SCROLL_ROOM) < 1e-9);
    assert.ok(Math.abs((500 + far_right.x) - VIEW.w * (1 - SCROLL_ROOM)) < 1e-9);
    // the same top and bottom, within what's showing between the bars
    assert.ok(Math.abs(far_left.y - (VIEW.top_room + SHOWING * SCROLL_ROOM)) < 1e-9);
    assert.ok(Math.abs((2000 + far_right.y) - (VIEW.h - VIEW.bottom_room - SHOWING * SCROLL_ROOM)) < 1e-9);
    // there really is room past the edges (a quarter of the view or more), not just none
    assert.ok(-500 + far_left.x >= VIEW.w / 4 && far_left.y >= VIEW.top_room + SHOWING / 4);
    // in between: left alone
    assert.deepEqual(clamp_offset(fit, 1, 300, -400), { x: 300, y: -400 });
});

test("the limits move smoothly with the zoom, so zooming never jolts the map", () =>
{
    for (const fit of [{ ...VIEW, left: -500, right: 500, top: 0, bottom: 2000 }, { ...VIEW, left: -60, right: 60, top: 0, bottom: 200 }])
    {
        for (const start of [[-1e6, -1e6], [1e6, 1e6], [0, 0], [200, 300]])
        {
            let last = clamp_offset(fit, 0.4, start[0], start[1]);
            for (let z = 0.41; z <= 2; z += 0.01)
            {
                const now = clamp_offset(fit, z, start[0], start[1]);
                // at most the map's size times the zoom step
                assert.ok(Math.abs(now.x - last.x) <= 0.01 * 1000 + 1e-6 && Math.abs(now.y - last.y) <= 0.01 * 2000 + 1e-6, `jump at zoom ${z}`);
                last = now;
            }
        }
    }
});
