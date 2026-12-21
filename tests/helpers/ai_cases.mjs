// Inputs for the AI extraction's frozen baseline (tests/tools/make_ai_v1_baseline.mjs and tests/ai_extraction.test.mjs):
// model answers in the original (version 1) shape, and request bodies. Only ever add to the end of these lists,
// and re-record the baseline only from the code as it was before a change.

const station = (name, customer_led, workers, minutes, variance) => ({ name, customer_led, workers, minutes, variance });

const answers = (steps, rest = "") => ({ steps: steps, workers: rest, times: rest, arrivals: rest, hours: rest });

export const AI_V1_EXTRACTIONS = [
    // everything filled, bursty
    {
        stations: [station("Intake", false, 2, 3, "medium"), station("Groceries", true, 0, 8, "high"), station("Checkout", false, 1, 1.5, "low")],
        arrival_type: "bursty", arrivals_per_hour: 30, peak_time: 11.5, burst_level: "high", open_time: 9, close_time: 16.5,
    },
    // everything filled, consistent (the peak and burst are dropped)
    {
        stations: [station("Check-in", false, 1, 2, "low")],
        arrival_type: "consistent", arrivals_per_hour: 12, peak_time: 12, burst_level: "low", open_time: 10, close_time: 14,
    },
    // blanks everywhere
    {
        stations: [station(null, null, null, null, null), station("  ", false, null, 4, null)],
        arrival_type: null, arrivals_per_hour: null, peak_time: null, burst_level: null, open_time: null, close_time: null,
    },
    // no stations
    { stations: null, arrival_type: "bursty", arrivals_per_hour: 20, peak_time: 12, burst_level: "low", open_time: 9, close_time: 12 },
    { stations: [], arrival_type: null, arrivals_per_hour: null, peak_time: null, burst_level: null, open_time: null, close_time: null },
    // values that aren't usable: zero or fractional workers, negative minutes, unknown levels, times out of range
    {
        stations: [station(" Intake ", false, 0, -2, "extreme"), station("Pantry", false, 2.5, 0, "medium"), station("Exit desk", true, 3, 5, "low")],
        arrival_type: "sometimes", arrivals_per_hour: -5, peak_time: 30, burst_level: "huge", open_time: -1, close_time: 25,
    },
    // bursty with unknown peak and burst
    {
        stations: [station("Intake", false, 3, 2.5, "high"), station("Shopping", true, null, 10, "medium")],
        arrival_type: "bursty", arrivals_per_hour: 45.5, peak_time: null, burst_level: null, open_time: 8, close_time: 20,
    },
    // a broken answer: not an object at all
    null,
    // the edge of the day
    {
        stations: [station("Only step", false, 4, 0.5, "low")],
        arrival_type: "bursty", arrivals_per_hour: 1, peak_time: 0, burst_level: "medium", open_time: 0, close_time: 24,
    },
];

export const AI_V1_BODIES = [
    { answers: answers("Intake, then groceries, then checkout", "two each") },
    { answers: answers("Intake", "") },
    { answers: answers("   ", "x") },
    { answers: { steps: "a", workers: "b", times: "c", arrivals: "d" } },
    { answers: { steps: "a", workers: 3, times: "c", arrivals: "d", hours: "e" } },
    { answers: answers("x".repeat(1001)) },
    { answers: answers("x".repeat(1000)) },
    { answers: "text" },
    {},
    null,
];
