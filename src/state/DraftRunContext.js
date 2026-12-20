import { createContext, useContext, useMemo, useReducer } from "react";

import { check_form } from "../lib/form_checks.js";
import { draft_reducer } from "./draft_reducer.js";

/**
 * The run being set up, kept in memory only. Nothing is saved until the simulation finishes (see lib/start_run.js),
 * so leaving partway just drops the draft. Its shape and every change to it are in draft_reducer.js.
 */

const DraftRunContext = createContext(null);

// wraps the whole app in src/app/_layout.js
export function DraftRunProvider({ children })
{
    const [draft, dispatch] = useReducer(draft_reducer, null);

    // dispatch never changes, so these are made once
    const actions = useMemo(() => ({
        begin_run: (name, mode) => dispatch({ type: "begin_run", name: name, mode: mode }),
        begin_duplicate: (mode, schema) => dispatch({ type: "begin_duplicate", mode: mode, schema: schema }),
        begin_sample: (schema, practice) => dispatch({ type: "begin_sample", schema: schema, practice: practice }),
        set_name: (name) => dispatch({ type: "set_name", name: name }),
        save_answers: (answers) => dispatch({ type: "save_answers", answers: answers }),
        skip_questions: () => dispatch({ type: "skip_questions" }),
        fill_from_ai: (schema) => dispatch({ type: "fill_from_ai", schema: schema }),
        edit_field: (path, value) => dispatch({ type: "edit_field", path: path, value: value }),
        fill_route: (from, to) => dispatch({ type: "fill_route", from: from, to: to }),
        add_station: (id, position) => dispatch({ type: "add_station", id: id, position: position }),
        remove_station: (id) => dispatch({ type: "remove_station", id: id }),
        add_route: (from, to) => dispatch({ type: "add_route", from: from, to: to }),
        remove_route: (from, to) => dispatch({ type: "remove_route", from: from, to: to }),
        move_station: (id, position) => dispatch({ type: "move_station", id: id, position: position }),
        set_layout: (layout) => dispatch({ type: "set_layout", layout: layout }),
        insert_station: (id, from, to, position) => dispatch({ type: "insert_station", id: id, from: from, to: to, position: position }),
        tidy_up: () => dispatch({ type: "tidy_up" }),
        start_editing: () => dispatch({ type: "start_editing" }),
        stop_editing: () => dispatch({ type: "stop_editing" }),
        undo: () => dispatch({ type: "undo" }),
        redo: () => dispatch({ type: "redo" }),
        go_to_page: (page) => dispatch({ type: "go_to_page", page: page }),
        finish_run: () => dispatch({ type: "finish" }),
        clear_draft: () => dispatch({ type: "clear" }),
    }), []);

    // checked on every change, so screens always show up-to-date problems
    const errors = useMemo(() => draft === null ? {} : check_form(draft.form, draft.mode), [draft]);

    const value = useMemo(() => ({ draft: draft, errors: errors, ...actions }), [draft, errors, actions]);
    return <DraftRunContext value={value}>{children}</DraftRunContext>;
}

/**
 * The star, error and practice callout for one field, ready to spread onto a StarredField:
 * <StarredField {...field_status(draft, errors, path)} />
 * The callout (sample run only) shows until it's dealt with: an amber one while the field is starred,
 * a red one while it has a problem.
 */
export function field_status(draft, errors, path)
{
    const starred = !!draft.starred[path];
    const error = errors[path] ?? null;
    const hint = draft.hints?.[path] ?? null;
    const show_hint = hint !== null && (hint.kind === "amber" ? starred : error !== null);
    return { starred: starred, error: error, hint: show_hint ? hint : null };
}

/**
 * For screens: const { draft, errors, edit_field, go_to_page, ... } = useDraftRun();
 * (React requires hook names to start with "use", so this one isn't snake_case.)
 */
export function useDraftRun()
{
    const value = useContext(DraftRunContext);
    if (value === null)
        throw new Error("useDraftRun must be used inside DraftRunProvider");
    return value;
}
