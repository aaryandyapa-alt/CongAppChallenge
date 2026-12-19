"use strict";

import { ENTRANCE, EXIT, add_route, add_station, flow_order, move_station, new_station_id, remove_route, remove_station, routes_out, station_ids } from "../lib/flow.js";
import { MAX_STATIONS } from "../lib/flow_checks.js";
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
 *   undo,                    // { label, form, starred, hints } just before the last removal, for its Undo button; null if none
 *   answers,                 // Simple mode: the five question answers, once submitted (missing before then)
 *   finished,                // true once the simulation is done and the run is saved (missing before then)
 * }
 */

function new_draft(name, mode, start_state, form, starred)
{
    return { name: name, mode: mode, start_state: start_state, page: 0, form: form, starred: starred, undo: null };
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

// the draft after a removal: the new form, with an Undo that puts everything back as it was
function with_undo(draft, label, form, removed_paths)
{
    return {
        ...draft,
        form: form,
        starred: without_paths(draft.starred, removed_paths),
        hints: without_paths(draft.hints, removed_paths),
        undo: { label: label, form: draft.form, starred: draft.starred, hints: draft.hints },
    };
}

// any other change to the form: a removal can't be undone after it (the Undo would also undo the change)
const with_form = (draft, form) => ({ ...draft, form: form, undo: null });

/**
 * TEMPORARY (until the flow editor, step 4 of the branching plan): the old "Number of stations" box, kept so the
 * current review pages still work. Makes the flow a straight line of n stations, adding blank ones at the end or
 * removing the last ones. Only meant for straight lines, which is all those pages can make.
 */
function set_station_count(form, n)
{
    const wanted = Math.min(n, MAX_STATIONS);
    let order = flow_order(form);
    while (order.length > wanted)
    {
        const last = order.pop();
        form = remove_station(form, last);
        const before = order.at(-1) ?? ENTRANCE;
        if (routes_out(form, before).length === 0)
            form = add_route(form, before, EXIT);
    }
    while (order.length < wanted)
    {
        const before = order.at(-1) ?? ENTRANCE;
        const id = new_station_id(form);
        form = add_station(form, id, blank_station());
        form = remove_route(form, before, EXIT);
        form = add_route(form, before, id);
        form = add_route(form, id, EXIT);
        order.push(id);
    }
    return form;
}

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

        // one box: a path like "basics.open_time", "stations.s2.minutes" or "routes.s1.s3" (a route's percent)
        case "edit_field":
        {
            const form = set_path(draft.form, action.path.split("."), action.value);

            // a starred field loses its star as soon as the user deliberately sets it, even to the value it already had:
            // choosing the AI's guess again in a dropdown (or tapping the AM / PM already chosen) confirms the guess.
            // Typed boxes only report when their text changes, so just looking at one doesn't clear it
            let starred = draft.starred;
            if (starred[action.path])
            {
                starred = { ...starred };
                delete starred[action.path];
            }

            return { ...with_form(draft, form), starred: starred };
        }

        // TEMPORARY: see set_station_count above
        case "set_station_count":
        {
            if (!Number.isInteger(action.count) || action.count < 1)
                return draft;
            const form = set_station_count(draft.form, action.count);
            const kept = new Set(station_ids(form));
            const removed = (path) => path.startsWith("stations.") && !kept.has(path.split(".")[1]);
            return { ...with_form(draft, form), starred: without_paths(draft.starred, removed), hints: without_paths(draft.hints, removed) };
        }

        // a new blank station with no routes (none past MAX_STATIONS); action.id must be new_station_id(form),
        // worked out by the caller so it can select the new station. position is where the map puts it (optional)
        case "add_station":
        {
            if (station_ids(draft.form).length >= MAX_STATIONS || action.id in draft.form.stations)
                return draft;
            return with_form(draft, add_station(draft.form, action.id, blank_station(), action.position ?? null));
        }

        case "remove_station":
        {
            if (!(action.id in draft.form.stations))
                return draft;
            const name = draft.form.stations[action.id].name?.trim();
            return with_undo(draft, `Removed ${name ? name : "station"}`, remove_station(draft.form, action.id), station_paths(action.id));
        }

        case "add_route":
            return with_form(draft, add_route(draft.form, action.from, action.to));

        case "remove_route":
        {
            if (!(action.to in (draft.form.routes[action.from] ?? {})))
                return draft;
            const path = `routes.${action.from}.${action.to}`;
            return with_undo(draft, "Removed route", remove_route(draft.form, action.from, action.to), (p) => p === path);
        }

        // a station dropped after dragging it on the map
        case "move_station":
            return with_form(draft, move_station(draft.form, action.id, action.position));

        // every station's map position at once (Tidy up)
        case "set_layout":
            return with_form(draft, { ...draft.form, layout: action.layout });

        // puts back what the last removal took away
        case "undo":
        {
            if (!draft.undo)
                return draft;
            const { form, starred, hints } = draft.undo;
            return { ...draft, form: form, starred: starred, hints: hints, undo: null };
        }

        // the Undo button went away without being used
        case "drop_undo":
            return draft.undo ? { ...draft, undo: null } : draft;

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
