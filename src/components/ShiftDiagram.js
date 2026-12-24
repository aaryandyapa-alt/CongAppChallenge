import { useEffect } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, {
    Easing, cancelAnimation, useAnimatedStyle, useDerivedValue, useReducedMotion, useSharedValue, withRepeat, withTiming,
} from "react-native-reanimated";
import { Ionicons } from "@react-native-vector-icons/ionicons";

import { FONTS } from "./theme.js";
import { useTheme, useThemedStyles } from "./ThemeContext.js";

/**
 * The tutorial's "Test every arrangement" picture: three steps in a row (the sample run's Intake, Groceries and
 * Checkout), each with its workers (lime dots) and its line of people underneath. On a loop, one worker moves from
 * quiet Checkout to busy Intake and Intake's line shrinks, the same change the sample run's results recommend.
 *
 * Drawn at a fixed size (DIAGRAM_W x DIAGRAM_H) with every piece placed by hand, so the moving worker's path is
 * easy to work out; the tutorial scales the whole thing to fit. active starts the loop from the beginning (only the
 * slide on screen animates). With Reduce Motion on, it shows the finished change, still.
 *
 * One value, p (worked out from the loop timer by stage()), drives everything:
 *   0 to 1     the worker travels (on an arc over Groceries); the dots it leaves and joins slide over to make room
 *   1 to 2     Intake's line shrinks from the back; one person joins Checkout's, which now has one worker fewer
 *   2 to 3     a pause, then the picture fades out, resets while hidden (at 2.75) and fades back in, so the loop's
 *              jump from 3 to 0 can't be seen
 */

export const DIAGRAM_W = 330;
export const DIAGRAM_H = 212;

const TOP = 22;             // room above the cards for the worker's arc
const CARD_W = 96;
const CARD_H = 70;
const CARD_X = [0, 117, 234];
const DOT = 14;
const DOT_STEP = DOT + 6;   // from one worker dot's center to the next
const DOT_Y = TOP + 48;     // the worker dots' center line
const ARC_TOP = 10;         // the moving worker's center at the top of its arc, just above the cards
const PERSON = 15;
const PERSON_TOP = TOP + CARD_H + 10;
const PERSON_STEP = 21;
const NAMES = ["Intake", "Groceries", "Checkout"];

// the center of card i, and of slot k of n worker dots in it
const card_center = (i) => CARD_X[i] + CARD_W / 2;
const slot_x = (i, k, n) => card_center(i) + (k - (n - 1) / 2) * DOT_STEP;

// How long each part of the loop takes, in ms: a pause, the move, the line shrinking, a pause, fading out, fading in.
// The loop is one linear timer from 0 to 1 repeated (a repeated sequence of delays and timings can restart from the
// wrong value on its second time round), turned into p by stage() below.
const HOLD_MS = 1100;
const MOVE_MS = 1000;
const SHRINK_MS = 900;
const SHOW_MS = 2400;
const FADE_OUT_MS = 400;
const FADE_IN_MS = 300;
const LOOP_MS = HOLD_MS + MOVE_MS + SHRINK_MS + SHOW_MS + FADE_OUT_MS + FADE_IN_MS;

// Worklets, declared before the styles that use them.
function ease(x)
{
    "worklet";
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}
// the loop timer (0 to 1) as p: 0 to 1 the move, 1 to 2 the line, 2 to 2.75 fading out, 2.75 to 3 fading in
function stage(clock)
{
    "worklet";
    let ms = clock * LOOP_MS;
    if (ms < HOLD_MS)
        return 0;
    ms -= HOLD_MS;
    if (ms < MOVE_MS)
        return ease(ms / MOVE_MS);
    ms -= MOVE_MS;
    if (ms < SHRINK_MS)
        return 1 + ease(ms / SHRINK_MS);
    ms -= SHRINK_MS;
    if (ms < SHOW_MS)
        return 2;
    ms -= SHOW_MS;
    if (ms < FADE_OUT_MS)
        return 2 + 0.75 * ms / FADE_OUT_MS;
    ms -= FADE_OUT_MS;
    return Math.min(3, 2.75 + 0.25 * ms / FADE_IN_MS);
}
// the stages of p (see above)
function travel(p)
{
    "worklet";
    return p < 1 ? p : p < 2.75 ? 1 : 0;
}
function shrink(p)
{
    "worklet";
    return p < 1 ? 0 : p < 2 ? p - 1 : p < 2.75 ? 1 : 0;
}
function fade(p)
{
    "worklet";
    return p < 2 ? 1 : p < 2.75 ? 1 - (p - 2) / 0.75 : (p - 2.75) / 0.25;
}
function clamp01(x)
{
    "worklet";
    return Math.min(1, Math.max(0, x));
}

// a worker dot whose center goes from (x0, DOT_Y) to (x1, DOT_Y) with travel(p), rising by `rise` halfway
function Worker({ p, x0, x1, rise = 0 })
{
    const styles = useThemedStyles(make_styles);
    const style = useAnimatedStyle(() =>
    {
        const t = travel(p.value);
        return {
            transform: [
                { translateX: x0 + (x1 - x0) * t - DOT / 2 },
                { translateY: DOT_Y - rise * Math.sin(Math.PI * t) - DOT / 2 },
            ],
        };
    });
    return <Animated.View style={[styles.worker, style]} />;
}

// one person in a line: card `i`, place `k` from the front. `leaves` fades it out as shrink(p) goes from
// `from` to `from + 0.3`; `joins` fades it in the same way
function Person({ p, i, k, leaves = null, joins = null })
{
    const { COLORS } = useTheme();
    const style = useAnimatedStyle(() =>
    {
        const s = shrink(p.value);
        let opacity = 1;
        if (leaves !== null)
            opacity = 1 - clamp01((s - leaves) / 0.3);
        else if (joins !== null)
            opacity = clamp01((s - joins) / 0.3);
        return { opacity: opacity };
    });
    return (
        <Animated.View style={[{ position: "absolute", left: card_center(i) - PERSON / 2, top: PERSON_TOP + k * PERSON_STEP }, style]}>
            <Ionicons name="person" size={PERSON} color={COLORS.text_secondary} />
        </Animated.View>
    );
}

export default function ShiftDiagram({ active })
{
    const { COLORS } = useTheme();
    const styles = useThemedStyles(make_styles);
    const reduce_motion = useReducedMotion();
    // the loop timer, 0 to 1; p is where that puts the picture (with Reduce Motion, the finished change, still)
    const clock = useSharedValue(0);
    const p = useDerivedValue(() => reduce_motion ? 2 : stage(clock.value), [reduce_motion]);

    // starts from the beginning each time the slide comes back into view
    useEffect(() =>
    {
        cancelAnimation(clock);
        clock.set(0);
        if (!active || reduce_motion)
            return;
        clock.set(withRepeat(withTiming(1, { duration: LOOP_MS, easing: Easing.linear }), -1, false));
        return () => cancelAnimation(clock);
    }, [active, reduce_motion, clock]);

    const whole = useAnimatedStyle(() => ({ opacity: fade(p.value) }));

    return (
        <Animated.View style={[styles.diagram, whole]} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            {NAMES.map((name, i) => (
                <View key={name} style={[styles.card, { left: CARD_X[i] }]}>
                    <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={1}>{name}</Text>
                </View>
            ))}
            {/* the order a visitor goes in */}
            {[0, 1].map((i) => (
                <View key={i} style={[styles.arrow, { left: CARD_X[i] + CARD_W }]}>
                    <Ionicons name="chevron-forward" size={16} color={COLORS.text_secondary} />
                </View>
            ))}

            {/* Intake: 1 worker, joined by a second; a line of 5 that drops to 1 */}
            <Worker p={p} x0={slot_x(0, 0, 1)} x1={slot_x(0, 0, 2)} />
            {[0, 1, 2, 3, 4].map((k) => (
                <Person key={k} p={p} i={0} k={k} leaves={k === 0 ? null : (4 - k) * 0.2} />
            ))}
            {/* Groceries: 2 workers and 1 person, unchanged */}
            <Worker p={p} x0={slot_x(1, 0, 2)} x1={slot_x(1, 0, 2)} />
            <Worker p={p} x0={slot_x(1, 1, 2)} x1={slot_x(1, 1, 2)} />
            <Person p={p} i={1} k={0} />
            {/* Checkout: 2 workers, one of whom moves to Intake; then 1 person waits */}
            <Worker p={p} x0={slot_x(2, 0, 2)} x1={slot_x(2, 0, 1)} />
            <Person p={p} i={2} k={0} joins={0.6} />
            {/* the worker who moves, drawn last so it passes over Groceries */}
            <Worker p={p} x0={slot_x(2, 1, 2)} x1={slot_x(0, 1, 2)} rise={DOT_Y - ARC_TOP} />
        </Animated.View>
    );
}

const make_styles = ({ COLORS, CARD_SHADOW }) => StyleSheet.create({
    diagram: { width: DIAGRAM_W, height: DIAGRAM_H },
    card: {
        position: "absolute", top: TOP, width: CARD_W, height: CARD_H, borderRadius: 16, paddingTop: 11, alignItems: "center",
        backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.glass_edge, ...CARD_SHADOW,
    },
    name: { fontFamily: FONTS.bold, fontSize: 13, color: COLORS.text },
    arrow: { position: "absolute", top: TOP + CARD_H / 2 - 8, width: CARD_X[1] - CARD_X[0] - CARD_W, alignItems: "center" },
    worker: {
        position: "absolute", left: 0, top: 0, width: DOT, height: DOT, borderRadius: DOT / 2,
        backgroundColor: COLORS.accent, borderWidth: 1.5, borderColor: COLORS.accent_deep,
    },
});
