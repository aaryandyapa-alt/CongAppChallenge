// Checks for lib/flow.js (the stations and routes in the form, and edits to them) and lib/flow_checks.js (their problems).

import assert from "node:assert/strict";
import { test } from "node:test";

import { add_route, add_station, fill_route, flow_order, leads_to, move_station, new_station_id, reachable, remove_route, remove_station, route_balance, route_sources, route_targets, routes_in, routes_out, set_route_percent, station_ids, station_list, visit_shares } from "../src/lib/flow.js";
import { check_flow, MAX_STATIONS } from "../src/lib/flow_checks.js";
import { blank_form, blank_station } from "../src/lib/form_to_schema.js";

// a form with the given stations (blank) and routes ({ from: { to: percent } })
function flow(ids, routes, layout = null)
{
    const form = blank_form();
    form.stations = Object.fromEntries(ids.map((id) => [id, { ...blank_station(), name: id }]));
    form.routes = structuredClone(routes);
    form.layout = layout;
    return form;
}

// entrance -> s1 -> (s2 60% | s3 40%) -> s4 -> exit
const DIAMOND = () => flow(["s1", "s2", "s3", "s4"], {
    entrance: { s1: 100 }, s1: { s2: 60, s3: 40 }, s2: { s4: 100 }, s3: { s4: 100 }, s4: { exit: 100 },
});

// --- reading the flow ----------------------------------------------------------------------------------------------

test("station_ids and station_list keep list order", () =>
{
    const form = flow(["s3", "s1", "s2"], {});
    assert.deepEqual(station_ids(form), ["s3", "s1", "s2"]);
    assert.deepEqual(station_list(form).map((s) => s.id), ["s3", "s1", "s2"]);
    assert.equal(station_list(form)[0].name, "s3");
});

test("new_station_id is one past the highest number used", () =>
{
    assert.equal(new_station_id(flow([], {})), "s1");
    assert.equal(new_station_id(flow(["s1", "s2"], {})), "s3");
    assert.equal(new_station_id(flow(["s1", "s7", "s3"], {})), "s8");
});

test("flow_order puts every station after the ones leading to it", () =>
{
    assert.deepEqual(flow_order(DIAMOND()), ["s1", "s2", "s3", "s4"]);
    // listed back to front, the order still follows the routes
    const form = flow(["s4", "s3", "s2", "s1"], DIAMOND().routes);
    assert.deepEqual(flow_order(form), ["s1", "s3", "s2", "s4"]);
});

test("flow_order follows a straight line whatever the list order", () =>
{
    const form = flow(["s2", "s3", "s1"], { entrance: { s3: 100 }, s3: { s1: 100 }, s1: { s2: 100 }, s2: { exit: 100 } });
    assert.deepEqual(flow_order(form), ["s3", "s1", "s2"]);
});

test("flow_order puts unreachable stations and loops last, in list order", () =>
{
    const form = flow(["s1", "s2", "s3", "s4"], { entrance: { s1: 100 }, s1: { s2: 100 }, s2: { s1: 100 }, s4: { exit: 100 } });
    assert.deepEqual(flow_order(form), ["s1", "s2", "s3", "s4"]);
    const form2 = flow(["s4", "s3", "s2", "s1"], { entrance: { s2: 100 }, s2: { exit: 100 } });
    assert.deepEqual(flow_order(form2), ["s2", "s4", "s3", "s1"]);
});

test("reachable follows routes of any percent, even blank", () =>
{
    const form = flow(["s1", "s2", "s3"], { entrance: { s1: null }, s1: { s2: 0 } });
    assert.deepEqual([...reachable(form)].sort(), ["s1", "s2"]);
});

test("visit_shares multiplies the percentages along every route", () =>
{
    const share = visit_shares(DIAMOND());
    assert.equal(share.s1, 1);
    assert.ok(Math.abs(share.s2 - 0.6) < 1e-12);
    assert.ok(Math.abs(share.s3 - 0.4) < 1e-12);
    assert.ok(Math.abs(share.s4 - 1) < 1e-12);

    const form = flow(["a1", "a2", "a3"], {
        entrance: { a1: 50, a2: 50 }, a1: { a2: 50, exit: 50 }, a2: { a3: 20, exit: 80 }, a3: { exit: 100 },
    });
    // a2 gets 50% straight from the Entrance plus half of a1's 50%; a3 gets 20% of that
    const s = visit_shares(form);
    assert.ok(Math.abs(s.a1 - 0.5) < 1e-12);
    assert.ok(Math.abs(s.a2 - 0.75) < 1e-12);
    assert.ok(Math.abs(s.a3 - 0.15) < 1e-12);
});

test("visit_shares is exactly 1 for every station on a straight line", () =>
{
    const form = flow(["s1", "s2", "s3"], { entrance: { s1: 100 }, s1: { s2: 100 }, s2: { s3: 100 }, s3: { exit: 100 } });
    assert.deepEqual(visit_shares(form), { s1: 1, s2: 1, s3: 1 });
});

// --- edits ---------------------------------------------------------------------------------------------------------

test("edits never change the form they're given", () =>
{
    const form = DIAMOND();
    form.layout = { s1: { x: 1, y: 2 } };
    const copy = structuredClone(form);
    add_station(form, "s5", blank_station(), { x: 0, y: 0 });
    remove_station(form, "s2");
    add_route(form, "s2", "exit");
    remove_route(form, "s1", "s3");
    move_station(form, "s1", { x: 9, y: 9 });
    assert.deepEqual(form, copy);
});

test("add_station adds a station with no routes, and a map position only once the map has a layout", () =>
{
    const added = add_station(DIAMOND(), "s5", blank_station(), { x: 3, y: 4 });
    assert.deepEqual(station_ids(added), ["s1", "s2", "s3", "s4", "s5"]);
    assert.deepEqual(routes_out(added, "s5"), []);
    assert.equal(added.layout, null);

    const laid_out = { ...DIAMOND(), layout: {} };
    assert.deepEqual(add_station(laid_out, "s5", blank_station(), { x: 3, y: 4 }).layout, { s5: { x: 3, y: 4 } });
});

test("remove_station removes its routes in and out and its position", () =>
{
    const form = { ...DIAMOND(), layout: { s1: { x: 0, y: 0 }, s3: { x: 1, y: 1 } } };
    const out = remove_station(form, "s3");
    assert.deepEqual(station_ids(out), ["s1", "s2", "s4"]);
    assert.equal("s3" in out.routes, false);
    // s1 is left with one route out, so all its customers take it
    assert.deepEqual(out.routes.s1, { s2: 100 });
    assert.deepEqual(out.layout, { s1: { x: 0, y: 0 } });
});

test("remove_station leaves stations that only led there with no route out", () =>
{
    const out = remove_station(DIAMOND(), "s4");
    assert.equal("s2" in out.routes, false);
    assert.equal("s3" in out.routes, false);
    assert.equal(check_flow(out)["flow.s2.out"], "No route out");
});

test("add_route: the first route out is 100%, later ones get what's left, or blank", () =>
{
    let form = flow(["s1", "s2", "s3", "s4"], {});
    form = add_route(form, "entrance", "s1");
    assert.deepEqual(form.routes.entrance, { s1: 100 });

    form = add_route(form, "s1", "s2");
    form = { ...form, routes: { ...form.routes, s1: { s2: 33.3 } } };
    form = add_route(form, "s1", "s3");
    assert.deepEqual(form.routes.s1, { s2: 33.3, s3: 66.7 });
    form = add_route(form, "s1", "s4");
    assert.deepEqual(form.routes.s1, { s2: 33.3, s3: 66.7, s4: null });
});

test("add_route ignores blank and broken percentages when working out what's left", () =>
{
    let form = flow(["s1", "s2", "s3"], { s1: { s2: null } });
    form = add_route(form, "s1", "s3");
    assert.deepEqual(form.routes.s1, { s2: null, s3: 100 });
});

test("add_route does nothing for routes that can't exist or are already there", () =>
{
    const form = DIAMOND();
    for (const [from, to] of [["s1", "s1"], ["exit", "s1"], ["s1", "entrance"], ["s1", "nope"], ["nope", "s1"], ["s1", "s2"]])
        assert.equal(add_route(form, from, to), form, `${from} -> ${to}`);
});

test("add_route allows the Entrance straight to the Exit, and loops (check_flow reports those)", () =>
{
    const form = add_route(DIAMOND(), "s4", "s1");
    assert.deepEqual(form.routes.s4, { exit: 100, s1: null });
    assert.deepEqual(add_route(flow([], {}), "entrance", "exit").routes, { entrance: { exit: 100 } });
});

test("remove_route: a single route left becomes 100%, none left means no routes out", () =>
{
    let form = flow(["s1", "s2", "s3", "s4"], { s1: { s2: 50, s3: 30, s4: 20 } });
    form = remove_route(form, "s1", "s3");
    assert.deepEqual(form.routes.s1, { s2: 50, s4: 20 });
    form = remove_route(form, "s1", "s2");
    assert.deepEqual(form.routes.s1, { s4: 100 });
    form = remove_route(form, "s1", "s4");
    assert.equal("s1" in form.routes, false);
    assert.equal(remove_route(form, "s1", "s4"), form);
});

test("move_station starts a layout if there wasn't one", () =>
{
    assert.deepEqual(move_station(DIAMOND(), "s2", { x: 5, y: 6 }).layout, { s2: { x: 5, y: 6 } });
});

// --- problems ------------------------------------------------------------------------------------------------------

test("a finished flow has no problems", () =>
{
    assert.deepEqual(check_flow(DIAMOND()), {});
});

test("too few or too many stations", () =>
{
    assert.equal(check_flow(flow([], { entrance: { exit: 100 } }))["flow.stations"], "Add at least one station.");
    const ids = Array.from({ length: MAX_STATIONS + 1 }, (_, i) => `s${i + 1}`);
    const routes = { entrance: { s1: 100 } };
    ids.forEach((id, i) => { routes[id] = { [ids[i + 1] ?? "exit"]: 100 }; });
    assert.equal(check_flow(flow(ids, routes))["flow.stations"], `There can be at most ${MAX_STATIONS} stations.`);
    assert.deepEqual(check_flow(flow(ids.slice(0, MAX_STATIONS), { ...routes, [`s${MAX_STATIONS}`]: { exit: 100 } })), {});
});

test("no route out, for a station or the Entrance", () =>
{
    const errors = check_flow(flow(["s1"], {}));
    assert.equal(errors["flow.entrance.out"], "No route out");
    assert.equal(errors["flow.s1.out"], "No route out");
});

test("percent boxes: blank, 0 or less, over 100", () =>
{
    const errors = check_flow(flow(["s1", "s2", "s3", "s4", "s5"], {
        entrance: { s1: 100 }, s1: { s2: null, s3: 0, s4: -5, s5: 150 }, s2: { exit: 100 }, s3: { exit: 100 }, s4: { exit: 100 }, s5: { exit: 100 },
    }));
    assert.equal(errors["routes.s1.s2"], "Enter a percentage.");
    assert.equal(errors["routes.s1.s3"], "Must be more than 0%.");
    assert.equal(errors["routes.s1.s4"], "Must be more than 0%.");
    assert.equal(errors["routes.s1.s5"], "Can't be more than 100%.");
    // the sum isn't reported on top of box problems
    assert.equal("flow.s1.sum" in errors, false);
    assert.equal(Object.keys(errors).length, 4);
});

test("NaN in a percent box counts as blank", () =>
{
    assert.equal(check_flow(flow(["s1"], { entrance: { s1: NaN }, s1: { exit: 100 } }))["routes.entrance.s1"], "Enter a percentage.");
});

test("percentages that don't add up to 100, shown without floating-point dust", () =>
{
    const form = DIAMOND();
    form.routes.s1 = { s2: 60, s3: 30 };
    assert.equal(check_flow(form)["flow.s1.sum"], "Routes add up to 90%, not 100%");
    form.routes.s1 = { s2: 33.3, s3: 33.3 };
    form.routes.s4 = { exit: 100 };
    assert.equal(check_flow(form)["flow.s1.sum"], "Routes add up to 66.6%, not 100%");
    form.routes.s1 = { s2: 60, s3: 50 };
    assert.equal(check_flow(form)["flow.s1.sum"], "Routes add up to 110%, not 100%");
    // only just off still counts
    form.routes.s1 = { s2: 66.6, s3: 33.3 };
    assert.equal(check_flow(form)["flow.s1.sum"], "Routes add up to 99.9%, not 100%");
    form.routes.s1 = { s2: 60.001, s3: 40 };
    assert.equal(check_flow(form)["flow.s1.sum"], "Routes add up to 100.001%, not 100%");
});

test("typed decimals adding up to 100 are fine", () =>
{
    const form = flow(["s1", "s2", "s3"], { entrance: { s1: 33.3, s2: 33.3, s3: 33.4 }, s1: { exit: 100 }, s2: { exit: 100 }, s3: { exit: 100 } });
    assert.deepEqual(check_flow(form), {});
});

test("stations customers can't get to", () =>
{
    const form = DIAMOND();
    form.stations.s5 = blank_station();
    form.routes.s5 = { s4: 100 };
    assert.deepEqual(check_flow(form), { "flow.s5.reach": "Customers can't get here" });
});

test("every station on a loop is marked, and only those", () =>
{
    const form = DIAMOND();
    form.routes.s4 = { exit: 50, s1: 50 };
    const errors = check_flow(form);
    // s3 -> s4 -> s1 -> s3 is a loop too, so every station is on one
    assert.deepEqual(Object.keys(errors).sort(), ["flow.s1.loop", "flow.s2.loop", "flow.s3.loop", "flow.s4.loop"]);

    const form2 = DIAMOND();
    form2.routes.s2 = { s4: 50, s3: 50 };
    form2.routes.s3 = { s4: 50, s2: 50 };
    assert.deepEqual(Object.keys(check_flow(form2)).sort(), ["flow.s2.loop", "flow.s3.loop"]);
});

test("a loop nothing leads to is marked as a loop and unreachable", () =>
{
    const form = DIAMOND();
    form.stations.s5 = blank_station();
    form.stations.s6 = blank_station();
    form.routes.s5 = { s6: 100 };
    form.routes.s6 = { s5: 100 };
    assert.deepEqual(Object.keys(check_flow(form)).sort(), ["flow.s5.loop", "flow.s5.reach", "flow.s6.loop", "flow.s6.reach"]);
});

// --- the editor's helpers ------------------------------------------------------------------------------------------

test("leads_to follows routes, counting the start itself", () =>
{
    const form = DIAMOND();
    assert.equal(leads_to(form, "s1", "s4"), true);
    assert.equal(leads_to(form, "s2", "s3"), false);
    assert.equal(leads_to(form, "s2", "s2"), true);
    assert.equal(leads_to(form, "entrance", "exit"), true);
});

test("route_targets leaves out itself, existing routes and anything that would make a loop", () =>
{
    const form = DIAMOND();
    // s2 already goes to s4; s1 leads to s2 (a loop); s3 is fine; the Exit is fine
    assert.deepEqual(route_targets(form, "s2"), ["s3", "exit"]);
    // s4 leads nowhere but the Exit, which it already goes to: every station leads to s4
    assert.deepEqual(route_targets(form, "s4"), []);
    assert.deepEqual(route_targets(form, "entrance"), ["s2", "s3", "s4", "exit"]);
});

test("route_sources leaves out the same routes, from the other end", () =>
{
    const form = DIAMOND();
    form.stations.s5 = blank_station();
    // into s5: the Entrance and every station are fine (s5 leads nowhere)
    assert.deepEqual(route_sources(form, "s5"), ["entrance", "s1", "s2", "s3", "s4"]);
    // into s2: s1 already does; s4 would make a loop (s2 leads to s4); s3 and the new s5 are fine
    assert.deepEqual(route_sources(form, "s2"), ["entrance", "s3", "s5"]);
});

test("route_targets and route_sources never offer a route that check_flow calls a loop", () =>
{
    const form = DIAMOND();
    form.stations.s5 = blank_station();
    form.routes.s5 = { s4: 100 };
    form.routes.s1 = { s2: 60, s3: 20, s5: 20 };
    for (const from of ["entrance", ...station_ids(form)])
    {
        for (const to of route_targets(form, from))
        {
            const errors = check_flow(add_route(form, from, to));
            assert.equal(Object.keys(errors).some((k) => k.endsWith(".loop")), false, `${from} -> ${to}`);
        }
    }
    for (const to of station_ids(form))
    {
        for (const from of route_sources(form, to))
            assert.equal(Object.keys(check_flow(add_route(form, from, to))).some((k) => k.endsWith(".loop")), false, `${from} -> ${to}`);
    }
});

test("routes_in lists what leads to a station, in flow order", () =>
{
    assert.deepEqual(routes_in(DIAMOND(), "s4"), ["s2", "s3"]);
    assert.deepEqual(routes_in(DIAMOND(), "s1"), ["entrance"]);
});

test("route_balance counts the filled boxes and what's left (or over)", () =>
{
    const form = flow(["s1", "s2", "s3", "s4"], { s1: { s2: 33.3, s3: 33.3, s4: null } });
    assert.deepEqual(route_balance(form, "s1"), { filled: 2, left: 33.4 });
    form.routes.s1.s4 = 50;
    assert.deepEqual(route_balance(form, "s1"), { filled: 3, left: -16.6 });
    assert.deepEqual(route_balance(form, "s2"), { filled: 0, left: 100 });
});

test("set_route_percent: with two routes the other becomes the rest", () =>
{
    const form = flow(["s1", "s2", "s3"], { s1: { s2: 50, s3: 50 } });
    assert.deepEqual(set_route_percent(form, "s1", "s2", 72.5).routes.s1, { s2: 72.5, s3: 27.5 });
    assert.deepEqual(set_route_percent(form, "s1", "s3", 33.3).routes.s1, { s2: 66.7, s3: 33.3 });
    // nothing left over (or over 100, or blank): the other is left alone
    for (const v of [0, 100, 150, null, NaN])
        assert.equal(set_route_percent(form, "s1", "s2", v).routes.s1.s3, 50, String(v));
});

test("set_route_percent: with one or three routes, the others are never changed", () =>
{
    const three = flow(["s1", "s2", "s3", "s4"], { s1: { s2: 50, s3: 25, s4: 25 } });
    assert.deepEqual(set_route_percent(three, "s1", "s2", 10).routes.s1, { s2: 10, s3: 25, s4: 25 });
    const one = flow(["s1", "s2"], { s1: { s2: 100 } });
    assert.deepEqual(set_route_percent(one, "s1", "s2", 40).routes.s1, { s2: 40 });
    // a route that isn't there
    assert.equal(set_route_percent(one, "s1", "exit", 40), one);
});

test("fill_route fills a blank box with what's left, and only a blank one", () =>
{
    const form = flow(["s1", "s2", "s3", "s4"], { s1: { s2: 60, s3: null, s4: null } });
    // a box with a number is never changed, even with something left to place
    assert.equal(fill_route(form, "s1", "s2"), form);
    const filled = fill_route(form, "s1", "s3");
    assert.deepEqual(filled.routes.s1, { s2: 60, s3: 40, s4: null });
    assert.equal(fill_route(filled, "s1", "s4"), filled);
    assert.equal(fill_route(filled, "s1", "s2"), filled);
    assert.equal(fill_route(filled, "s1", "exit"), filled);
});
