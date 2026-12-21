"use strict";

import { add_route, add_station, ENTRANCE, EXIT, fill_route, insert_station, move_station, remove_route, remove_station, set_route_percent, station_ids } from "../lib/flow.js";
import { MAX_STATIONS } from "../lib/flow_checks.js";
import { node_positions, tidy_layout } from "../lib/flow_geometry.js";
import { blank_form, blank_station, schema_to_form } from "../lib/form_to_schema.js";

/**
 * The run being set up (the draft) and every change to it. Kept apart from DraftRunContext.js, with no React, so it
 * can be tested on its own.
 *
 * Draft shape (null when there's no draft):
 * {
 *   name, mode,              // mode is "simple" or "pro"; name is null for a duplicate until it's named
 *   start_state,             // "pro", "skipped", "ai-full", "ai-partial", "ai-failed", "duplicate" or "sample"; null before the questions
 *   hints,                   // sample run only: practice callouts by form path (see lib/sample_run.js)
 *   page,                    // the review page being shown
 *   form,                    // see lib/form_to_schema.js
 *   starred,                 // form paths like "stations.s2.minutes" -> true, for fields the AI couldn't fill;
 *                            // a field's star clears as soon as the user sets it (even to the same value)
 *   history,                 // while the flow editor is open: { past, future, typing }, for its Undo and Redo buttons
 *                            // (null otherwise). past and future hold { form, starred, hints } snapshots, newest last;
 *                            // typing is the path of the box last typed in, so a run of typing undoes in one step
 *   answers,                 // Simple mode: the five question answers, once submitted (missing before then)
 *   finished,                // true once the simulation is done and the run is saved (missing before then)
 * }
 */

// how many steps Undo can go back
export const HISTORY_LIMIT = 100;

function new_draft(name, mode, start_state, form, starred)
{
    return { name: name, mode: mode, start_state: start_state, page: 0, form: form, starred: starred, history: null };
}

// a copy of obj with the value at path (a list of keys) replaced; only the objects along the path are copied
function set_path(obj, path, value)
{
    if (path.length === 0)
        return value;
    const copy = { ...obj };
    copy[path[0]] = set_path(obj?.[path[0]], path.slice(1), value);
    return copy;
}

// a copy of a path -> value map without the paths of a removed station (its boxes) or route (its percent)
function without_paths(map, removed)
{
    if (!map)
        return map;
    const keep = Object.entries(map).filter(([path]) => !removed(path));
    return keep.length === Object.keys(map).length ? map : Object.fromEntries(keep);
}

// paths that belong to a station: its own boxes, and its routes in and out
const station_paths = (id) => (path) =>
{
    const [kind, a, b] = path.split(".");
    return (kind === "stations" && a === id) || (kind === "routes" && (a === id || b === id));
};

// a route's star (an AI guess at its percent) only means something while the route is there and is one of a choice
// (a station's only route out is everyone, with no box to check): the others go
function settle_route_stars(map, form)
{
    return without_paths(map, (path) =>
    {
        const [kind, from, to] = path.split(".");
        if (kind !== "routes")
            return false;
        const out = form.routes[from] ?? {};
        return !(to in out) || Object.keys(out).length < 2;
    });
}

const snapshot = (draft) => ({ form: draft.form, starred: draft.starred, hints: draft.hints });

/**
 * The draft after a change: changed holds the new form (and starred / hints, if they changed too).
 * While the editor is open, the draft as it was goes on the Undo history, and Redo is cleared.
 * typing is the box's path when the change is typing in a box: more typing in the same box joins the same step.
 */
function change(draft, changed, typing = null)
{
    const out = { ...draft, ...changed };
    if (out.form === draft.form && out.starred === draft.starred && out.hints === draft.hints)
        return draft;
    const h = draft.history;
    if (!h)
        return out;
    if (typing !== null && h.typing === typing)
        return { ...out, history: { ...h, future: [] } };
    const past = [...h.past, snapshot(draft)].slice(-HISTORY_LIMIT);
    return { ...out, history: { past: past, future: [], typing: typing } };
}

// the draft after a change made only to the form
const with_form = (draft, form) => change(draft, { form: form });

// the form with every box's map position written down (the ones it's drawn at now, the Entrance and Exit included),
// so placing or moving one box leaves the rest where they are, even on a flow that was never laid out
const laid_out = (form) => ({ ...form, layout: node_positions(form) });

export function draft_reducer(draft, action)
{
    switch (action.type)
    {
        case "begin_run":
            return new_draft(action.name, action.mode, action.mode === "pro" ? "pro" : null, blank_form(), {});

        // a saved run's input schema, copied into a new draft that keeps its mode
        case "begin_duplicate":
            return new_draft(null, action.mode, "duplicate", schema_to_form(action.schema).form, {});

        // the tutorial's sample run, as a Simple run with practice spots (lib/sample_run.js): some fields starred,
        // some left blank (so they show red), and a callout for each (draft.hints, read by field_status)
        case "begin_sample":
        {
            let form = schema_to_form(action.schema).form;
            for (const path of action.practice.blank)
                form = set_path(form, path.split("."), null);
            const starred = Object.fromEntries(action.practice.starred.map((path) => [path, true]));
            return { ...new_draft(null, "simple", "sample", form, starred), hints: action.practice.hints };
        }

        case "set_name":
            return { ...draft, name: action.name };

        // Simple mode: the five answers, kept so generating.js can send them (and send them again on Try again)
        case "save_answers":
            return { ...draft, answers: action.answers };

        // Simple mode: Skip on the questions screen
        case "skip_questions":
            return new_draft(draft.name, draft.mode, "skipped", blank_form(), {});

        // Simple mode: the AI's input schema, which may have null fields
        case "fill_from_ai":
        {
            const result = schema_to_form(action.schema);
            // no stations came back, so everything starts blank
            if (result === null)
                return new_draft(draft.name, draft.mode, "ai-failed", blank_form(), {});
            const start_state = Object.keys(result.starred).length === 0 ? "ai-full" : "ai-partial";
            return new_draft(draft.name, draft.mode, start_state, result.form, result.starred);
        }

        // one box: a path like "basics.open_time", "stations.s2.minutes" or "routes.s1.s3" (a route's percent; with
        // two routes out, the other one becomes the rest, see set_route_percent)
        case "edit_field":
        {
            const keys = action.path.split(".");
            // the same value again changes nothing (unless it confirms a star, below)
            const same = Object.is(keys.reduce((o, k) => o?.[k], draft.form), action.value);
            const form = same ? draft.form : keys[0] === "routes" && keys.length === 3
                ? set_route_percent(draft.form, keys[1], keys[2], action.value)
                : set_path(draft.form, keys, action.value);

            // a starred field loses its star as soon as the user deliberately sets it, even to the value it already had:
            // choosing the AI's guess again in a dropdown (or tapping the AM / PM already chosen) confirms the guess.
            // Typed boxes only report when their text changes, so just looking at one doesn't clear it
            let starred = draft.starred;
            if (starred[action.path])
            {
                starred = { ...starred };
                delete starred[action.path];
            }
            // with two routes out, setting one sets the other to the rest: that one's guess is replaced too
            if (keys[0] === "routes" && keys.length === 3)
            {
                const before = draft.form.routes[keys[1]] ?? {};
                const after = form.routes[keys[1]] ?? {};
                starred = without_paths(starred, (path) =>
                {
                    const [kind, from, to] = path.split(".");
                    return kind === "routes" && from === keys[1] && !Object.is(before[to], after[to]);
                });
            }

            return change(draft, { form: form, starred: starred }, action.path);
        }

        // tapping a blank route percentage: it becomes what's left to reach 100
        case "fill_route":
            return with_form(draft, fill_route(draft.form, action.from, action.to));

        // a new blank station with no routes (none past MAX_STATIONS); action.id must be new_station_id(form),
        // worked out by the caller so it can open the new station. position is where the map puts it (optional)
        case "add_station":
        {
            if (station_ids(draft.form).length >= MAX_STATIONS || action.id in draft.form.stations)
                return draft;
            const position = action.position ?? null;
            // a spot on the map: the others keep theirs (without one, the map finds it a free spot when it draws it)
            const form = position === null ? draft.form : laid_out(draft.form);
            return with_form(draft, add_station(form, action.id, blank_station(), position));
        }

        // removes a station with its routes, stars and practice hints (Undo puts them all back)
        case "remove_station":
        {
            if (!(action.id in draft.form.stations))
                return draft;
            const removed = station_paths(action.id);
            const form = remove_station(draft.form, action.id);
            return change(draft, {
                form: form,
                starred: settle_route_stars(without_paths(draft.starred, removed), form),
                hints: without_paths(draft.hints, removed),
            });
        }

        case "add_route":
            return with_form(draft, add_route(draft.form, action.from, action.to));

        // the route's star goes with it, and so does the last one left's (it becomes everyone)
        case "remove_route":
        {
            const form = remove_route(draft.form, action.from, action.to);
            return change(draft, { form: form, starred: settle_route_stars(draft.starred, form) });
        }

        // a station (or the Entrance or Exit) dropped after dragging it on the map (the others stay where they're drawn)
        case "move_station":
        {
            if (!(action.id in draft.form.stations) && action.id !== ENTRANCE && action.id !== EXIT)
                return draft;
            return with_form(draft, move_station(laid_out(draft.form), action.id, action.position));
        }

        // a station dropped on a line (or "Put between" in its sheet): from -> to becomes from -> id -> to, as one step
        // (see insert_station). position is where it was dropped on the map (optional). The split route's star goes
        // with it, as its percent now belongs to from -> id
        case "insert_station":
        {
            const inserted = insert_station(draft.form, action.id, action.from, action.to);
            if (inserted === draft.form)
                return draft;
            const form = action.position ? move_station(laid_out(inserted), action.id, action.position) : inserted;
            const split = `routes.${action.from}.${action.to}`;
            return change(draft, {
                form: form,
                starred: without_paths(draft.starred, (path) => path === split),
                hints: without_paths(draft.hints, (path) => path === split),
            });
        }

        // every station's map position at once
        case "set_layout":
            return with_form(draft, { ...draft.form, layout: action.layout });

        // Tidy up: every station placed again in neat rows (see tidy_layout), with the Entrance and Exit back above and
        // below them
        case "tidy_up":
        {
            // already tidy (and saved that way): nothing to undo
            const layout = tidy_layout(draft.form);
            if (draft.form.layout !== null && JSON.stringify(layout) === JSON.stringify(draft.form.layout))
                return draft;
            return with_form(draft, { ...draft.form, layout: layout });
        }

        // the flow editor opened: Undo and Redo start from here
        case "start_editing":
            return { ...draft, history: { past: [], future: [], typing: null } };

        // the flow editor closed: its history goes with it
        case "stop_editing":
            return draft.history ? { ...draft, history: null } : draft;

        case "undo":
        {
            const h = draft.history;
            if (!h || h.past.length === 0)
                return draft;
            return {
                ...draft, ...h.past.at(-1),
                history: { past: h.past.slice(0, -1), future: [...h.future, snapshot(draft)], typing: null },
            };
        }

        case "redo":
        {
            const h = draft.history;
            if (!h || h.future.length === 0)
                return draft;
            return {
                ...draft, ...h.future.at(-1),
                history: { past: [...h.past, snapshot(draft)], future: h.future.slice(0, -1), typing: null },
            };
        }

        // Next, tapping a progress circle and Back all go through here
        case "go_to_page":
            return { ...draft, page: action.page };

        // the simulation finished and the run is saved; the review screens stop blocking Back so they can be closed
        case "finish":
            return { ...draft, finished: true };

        case "clear":
            return null;

        default:
            throw new Error(`Unknown draft action "${action.type}"`);
    }
}
