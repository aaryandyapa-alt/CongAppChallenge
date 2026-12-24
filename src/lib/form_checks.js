"use strict";

import { station_list, visit_shares } from "./flow.js";
import { check_flow, MAX_STATIONS } from "./flow_checks.js";

/**
 * Checks run while the user types, with messages for the review screens.
 * convert_check_schema still checks the final schema before simulating; these are the friendly versions.
 */

export { MAX_STATIONS };

const is_blank = (v) => v === null || v === undefined || Number.isNaN(v);
const is_whole = (v) => Number.isInteger(v);

// TimeInput reports null when it's empty, and NaN when something is typed but isn't a real time
function time_error(v, blank_message)
{
    if (v === null || v === undefined)
        return blank_message;
    if (Number.isNaN(v))
        return "That isn't a real time. Use an hour from 1 to 12 and minutes from 0 to 59.";
    return null;
}

/**
 * @param {object} form - The form, in the shape described in form_to_schema.js.
 * @param {string} mode - "simple" or "pro".
 * @returns {object} Problems found, mapping form paths like "stations.s2.minutes" to a message (and flow problems,
 *     see check_flow in flow_checks.js). Empty if there are none.
 */
export function check_form(form, mode)
{
    const errors = {};
    const simple = mode === "simple";
    const b = form.basics;
    const a = form.arrivals;

    // establishment basics
    const open_error = time_error(b.open_time, "Enter an opening time.");
    const close_error = time_error(b.close_time, "Enter a closing time.");
    if (open_error)
        errors["basics.open_time"] = open_error;
    if (close_error)
        errors["basics.close_time"] = close_error;
    const hours_ok = !open_error && !close_error && b.close_time > b.open_time;
    if (!open_error && !close_error && !hours_ok)
        errors["basics.close_time"] = "Closing time must be after opening time.";

    // arrivals
    if (is_blank(a.type))
        errors["arrivals.type"] = "Choose how customers arrive.";
    if (is_blank(a.per_hour))
        errors["arrivals.per_hour"] = "Enter about how many customers come in per hour.";
    else if (a.per_hour <= 0)
        errors["arrivals.per_hour"] = "Customers per hour must be more than 0.";

    // the peak and how strong it is only matter for bursts
    if (a.type === "bursty")
    {
        const peak_error = time_error(a.peak_time, "Enter the busiest time of day.");
        if (peak_error)
            errors["arrivals.peak_time"] = peak_error;
        else if (hours_ok && (a.peak_time < b.open_time || a.peak_time > b.close_time))
            errors["arrivals.peak_time"] = "The busiest time must be between opening and closing.";

        if (simple && is_blank(a.burst_level))
            errors["arrivals.burst_level"] = "Choose how much busier the busiest time is.";
        if (!simple)
        {
            if (is_blank(a.burst_frac))
                errors["arrivals.burst_frac"] = "Enter the burst fraction.";
            else if (a.burst_frac < 0 || a.burst_frac > 1)
                errors["arrivals.burst_frac"] = "Burst fraction must be between 0 and 1.";
        }
    }

    // each station's own boxes
    for (const s of station_list(form))
    {
        const p = `stations.${s.id}.`;

        if (!s.name || s.name.trim() === "")
            errors[p + "name"] = "Enter a name for this station.";

        // customer-led stations have no workers
        if (!s.customer_led)
        {
            if (is_blank(s.workers))
                errors[p + "workers"] = "Enter the number of workers.";
            else if (!is_whole(s.workers) || s.workers < 1)
                errors[p + "workers"] = "A staffed station needs at least 1 worker (a whole number).";
        }

        if (is_blank(s.minutes))
            errors[p + "minutes"] = "Enter about how many minutes each customer spends here.";
        else if (s.minutes <= 0)
            errors[p + "minutes"] = "Minutes must be more than 0.";

        if (simple && is_blank(s.variance_level))
            errors[p + "variance_level"] = "Choose how much the time varies.";
        if (!simple)
        {
            if (s.distribution !== "lognormal" && s.distribution !== "exponential")
                errors[p + "distribution"] = "Choose a distribution.";
            else if (s.distribution === "lognormal")
            {
                if (is_blank(s.stddev))
                    errors[p + "stddev"] = "Enter the standard deviation.";
                else if (s.stddev < 0)
                    errors[p + "stddev"] = "Standard deviation can't be negative.";
            }
        }
    }

    // Pro only; Simple uses fixed settings
    if (!simple)
    {
        if (is_blank(form.sim.replications) || !is_whole(form.sim.replications) || form.sim.replications < 1)
            errors["sim.replications"] = "Replications must be a whole number of at least 1.";
        if (is_blank(form.sim.seed) || !is_whole(form.sim.seed))
            errors["sim.seed"] = "Random seed must be a whole number.";
    }

    // the stations and routes between them
    Object.assign(errors, check_flow(form));

    return errors;
}

/**
 * Whether the stations can keep up with the arrivals, even with the workers split as well as possible.
 * Not a problem that blocks simulating, just a warning: waits will grow all day and the simulation takes longer.
 *
 * Each person needs, on average, the sum of (share of people who visit a station * its minutes) worker-minutes, over
 * the staffed stations (with a straight line every share is 1, so it's just the sum of their minutes). With the
 * workers split ideally, the site can serve at most 60 * workers / that many people per hour. Customer-led stations
 * have no worker limit, so they don't count. Only the average rate is used: queues building during a rush hour are normal.
 *
 * @returns {{arrivals: number, capacity: number}|null} The two rates if the stations can't keep up; null if they can,
 *     or if the numbers or routes needed aren't filled in correctly yet.
 */
export function check_overload(form)
{
    const per_hour = form.arrivals.per_hour;
    const stations = station_list(form);
    if (is_blank(per_hour) || per_hour <= 0 || stations.length === 0)
        return null;
    // the shares need finished routes
    if (Object.keys(check_flow(form)).length !== 0)
        return null;
    const share = visit_shares(form);

    let workers = 0;
    let minutes = 0;
    for (const s of stations)
    {
        if (s.customer_led)
            continue;
        if (!is_whole(s.workers) || s.workers < 1 || is_blank(s.minutes) || s.minutes <= 0)
            return null;
        workers += s.workers;
        minutes += share[s.id] * s.minutes;
    }
    // no staffed stations: nothing that can fall behind
    if (workers === 0)
        return null;

    const capacity = 60 * workers / minutes;
    return per_hour > capacity ? { arrivals: per_hour, capacity: capacity } : null;
}

/**
 * Whether there's only one way to place the workers, so the results can only show the current setup. The optimizer
 * keeps the total and gives every staffed station at least 1 worker (calculate_combinations in optimization.js), so
 * that happens when only one station is staffed, or when each staffed station has exactly 1.
 *
 * @returns {"one_station"|"one_each"|null} Which of the two it is; null if there's more than one way, or if a staffed
 *     station's workers aren't filled in correctly yet.
 */
export function single_arrangement(form)
{
    const staffed = station_list(form).filter((s) => !s.customer_led);
    if (staffed.length === 0 || staffed.some((s) => !is_whole(s.workers) || s.workers < 1))
        return null;
    if (staffed.length === 1)
        return "one_station";
    return staffed.every((s) => s.workers === 1) ? "one_each" : null;
}

/**
 * True if any problem is on the page whose fields start with prefix, like "basics." or "stations.s2.".
 */
export function has_errors(errors, prefix)
{
    return Object.keys(errors).some((path) => path.startsWith(prefix));
}

// characters that aren't allowed in folder names
const FORBIDDEN_CHARS = /[/\\:*?"<>|]/;

/**
 * Spaces at the start and end are ignored (phone keyboards often add one), so the run must be saved as name.trim().
 *
 * @param {string} name - The name the user typed.
 * @param {string[]} existing_names - Names of the saved runs, from storage.list_runs().
 * @returns {string|null} A message if the name can't be used, or null if it's fine.
 */
export function check_run_name(name, existing_names)
{
    name = (name ?? "").trim();
    if (name === "")
        return "Enter a name for this run.";
    if (FORBIDDEN_CHARS.test(name))
        return "Names can't contain any of these: / \\ : * ? \" < > |";
    if (name.startsWith(".") || name.endsWith("."))
        return "Names can't start or end with a dot.";
    // some phones treat "Test" and "test" as the same folder
    if (existing_names.some((n) => n.toLowerCase() === name.toLowerCase()))
        return "A run with this name already exists.";
    return null;
}
