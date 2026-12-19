"use strict";

import { flow_order } from "./flow.js";

/**
 * The review pages, in order (used by src/app/review.js). No React, so it can be tested.
 *
 *   Your day  - opening hours and arrivals
 *   Your flow - the stations and routes at a glance, and the things to check
 *   (TEMPORARY until the flow editor, step 4 of the branching plan: one page per station, in the order customers
 *    meet them, since the editor isn't there yet to change their details)
 *   Simulation settings - Pro only
 *   Summary
 *
 * Each page: { name, kind, prefixes, id }. prefixes are the starts of the form paths (and problem keys) the page is
 * responsible for, which color its progress circle; id is the station, for station pages.
 */
export function build_pages(draft)
{
    const ids = flow_order(draft.form);
    const pages = [
        { name: "Your day", kind: "day", prefixes: ["basics.", "arrivals."] },
        // the whole flow: its own problems, the routes' percentages, and every station's boxes
        { name: "Your flow", kind: "flow", prefixes: ["flow.", "routes.", "stations."] },
    ];
    ids.forEach((id, i) => pages.push({ name: `Station ${i + 1} of ${ids.length}`, kind: "station", prefixes: [`stations.${id}.`], id: id }));
    if (draft.mode === "pro")
        pages.push({ name: "Simulation settings", kind: "sim", prefixes: ["sim."] });
    pages.push({ name: "Summary", kind: "summary", prefixes: null });
    return pages;
}

/**
 * A page's progress circle: "error" if anything it's responsible for has a problem, else "starred" if anything
 * there was guessed by the AI, else null.
 */
export function page_status(page, errors, starred)
{
    if (!page.prefixes)
        return null;
    const has = (map) => Object.keys(map).some((path) => page.prefixes.some((prefix) => path.startsWith(prefix)));
    if (has(errors))
        return "error";
    return has(starred) ? "starred" : null;
}
