"use strict";

/**
 * The review pages, in order (used by src/app/review.js). No React, so it can be tested.
 *
 *   Your day  - opening hours and arrivals
 *   Your flow - the stations and routes at a glance, the things to check, and the way into the flow editor
 *               (src/app/flow-editor.js), where stations and routes are changed
 *   Simulation settings - Pro only
 *   Summary
 *
 * Each page: { name, kind, prefixes }. prefixes are the starts of the form paths (and problem keys) the page is
 * responsible for, which color its progress circle.
 */
export function build_pages(draft)
{
    const pages = [
        { name: "Your day", kind: "day", prefixes: ["basics.", "arrivals."] },
        // the whole flow: its own problems, the routes' percentages, and every station's boxes
        { name: "Your flow", kind: "flow", prefixes: ["flow.", "routes.", "stations."] },
    ];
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
