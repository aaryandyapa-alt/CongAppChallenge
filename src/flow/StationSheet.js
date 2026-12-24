import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, FadeOut, LayoutAnimationConfig, LinearTransition } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@react-native-vector-icons/ionicons";

import NumberInput from "../components/NumberInput.js";
import ChoiceMenu from "../components/ChoiceMenu.js";
import RoundButton from "../components/RoundButton.js";
import { StarredContext } from "../components/StarredField.js";
import { ENTRANCE, insert_choices, route_balance, route_sources, route_targets, routes_in, routes_out } from "../lib/flow.js";
import { station_label } from "../lib/flow_checks.js";
import { useKeyboardHeight } from "../lib/keyboard.js";
import StationPage from "../review/StationPage.js";
import { useDraftRun } from "../state/DraftRunContext.js";
import SplitBar, { route_colour } from "./SplitBar.js";
import { FONTS, RADIUS } from "../components/theme.js";
import { useTheme, useThemedStyles } from "../components/ThemeContext.js";

// the station problems shown as headings in the red box, in this order (see check_flow)
const KINDS = ["out", "sum", "reach", "loop"];

// 33.400000000000006 -> 33.4
const tidy = (v) => Number(v.toFixed(3));

// rows and notes that come and go fade, and the rows below slide to make room (not when the sheet first opens: see
// LayoutAnimationConfig below). Reduce Motion puts them straight in place
const SHOW = FadeIn.duration(200);
const HIDE = FadeOut.duration(150);
const SLIDE = LinearTransition.duration(200);

/**
 * The details sheet for one station (or the Entrance), sliding up over the flow editor.
 *
 *   - a red box at the top with its route and connection problems as short headings, plus "N boxes below need
 *     fixing" when boxes have problems (those messages show under their boxes, as on the review pages)
 *   - the station's own boxes (StationPage: name, type, workers, minutes, spread)
 *   - where people go next: one row per route, with its percentage when there's a choice (and a bar above showing
 *     how they share out 100%), a line saying how much is left to place (or how many too many) while they don't add
 *     up, and buttons to add a route to each station it can lead to
 *   - where people come from, with buttons to add a route from each station that can lead here
 * The header has the station's name, a red bin to remove it (stations only; Undo in the editor's top bar brings
 * it back) and a button to close the sheet.
 *
 * @param {string|null} id - The station id or "entrance" to show; null hides the sheet.
 * @param {Function} on_close
 */
export default function StationSheet({ id, on_close })
{
    const { COLORS } = useTheme();
    const styles = useThemedStyles(make_styles);
    const insets = useSafeAreaInsets();
    const keyboard_height = useKeyboardHeight();
    const { draft, errors, edit_field, fill_route, add_route, remove_route, remove_station, insert_station } = useDraftRun();

    const form = draft.form;
    // the sheet stays open while its station exists (Undo can take a just-added station away again)
    const shown = id !== null && (id === ENTRANCE || id in form.stations);
    const is_entrance = id === ENTRANCE;
    const pro = draft.mode === "pro";

    let content = null;
    if (shown)
    {
        const headings = KINDS.map((kind) => errors[`flow.${id}.${kind}`]).filter(Boolean);
        const boxes = Object.keys(errors).filter((path) => path.startsWith(`stations.${id}.`) || path.startsWith(`routes.${id}.`)).length;
        const out = routes_out(form, id);
        const choice = out.length > 1;
        const { left } = route_balance(form, id);
        const targets = route_targets(form, id);
        const from = is_entrance ? [] : routes_in(form, id);
        const sources = is_entrance ? [] : route_sources(form, id);
        // routes this station could be put on, as on the map by dropping it on a line
        const between = is_entrance ? [] : insert_choices(form, id);

        // percentages the AI guessed (amber until they're set)
        const guessed = (to) => !!draft.starred[`routes.${id}.${to}`];
        const any_guessed = choice && out.some(([to]) => guessed(to));

        // only when the percentages are off; nothing shows once they add up
        let balance = null;
        if (choice && left > 0)
            balance = `${tidy(left)}% left to place`;
        else if (choice && left < 0)
            balance = `${tidy(-left)}% too many`;

        content = (
            <>
                {headings.length > 0 || boxes > 0 ? (
                    <View style={styles.problems} accessible accessibilityLiveRegion="polite">
                        {headings.map((text) => (
                            <View key={text} style={styles.problem_row}>
                                <Ionicons name="alert-circle" size={18} color={COLORS.error} />
                                <Text style={styles.problem}>{text}</Text>
                            </View>
                        ))}
                        {boxes > 0 ? (
                            <Text style={styles.problem_boxes}>{boxes === 1 ? "1 box below needs fixing" : `${boxes} boxes below need fixing`}</Text>
                        ) : null}
                    </View>
                ) : null}

                {is_entrance ? (
                    <Text style={styles.note}>Customers start here, arriving as set on the Your day page.</Text>
                ) : (
                    <StationPage draft={draft} errors={errors} edit_field={edit_field} id={id} />
                )}

                <Text style={styles.heading} accessibilityRole="header">{is_entrance ? (pro ? "Routes from the Entrance" : "Where do customers go first?") : (pro ? "Routes out" : "Where do customers go next?")}</Text>
                {out.length === 0 ? <Text style={styles.empty}>Nowhere yet. Add a route below.</Text> : null}
                {choice ? (
                    <Animated.View entering={SHOW} exiting={HIDE}>
                        <SplitBar values={out.map(([, p]) => p)} />
                    </Animated.View>
                ) : null}
                {out.map(([to, p], i) =>
                {
                    const error = errors[`routes.${id}.${to}`];
                    const name = station_label(form, to);
                    return (
                        <Animated.View key={to} style={styles.route} entering={SHOW} exiting={HIDE} layout={SLIDE}>
                            <View style={styles.route_row}>
                                <View style={styles.route_name}>
                                    <RoutePill label={name} icon="arrow-forward" colour={route_colour(COLORS, i)} />
                                </View>
                                {choice ? (
                                    <StarredContext value={guessed(to)}>
                                        <NumberInput
                                            label={`Percent of customers going to ${name}${guessed(to) ? ", guessed by the AI, please check it" : ""}`}
                                            suffix="%"
                                            value={p}
                                            on_change={(v) => edit_field(`routes.${id}.${to}`, v)}
                                            on_focus={() => fill_route(id, to)}
                                            has_error={!!error}
                                        />
                                    </StarredContext>
                                ) : (
                                    <Text style={styles.everyone}>All customers</Text>
                                )}
                                <RoundButton icon="close" label={`Remove the route to ${name}`} on_press={() => remove_route(id, to)} />
                            </View>
                            {error ? <Text style={styles.error} accessibilityLiveRegion="polite">{error}</Text> : null}
                        </Animated.View>
                    );
                })}
                {balance ? (
                    <Animated.View entering={SHOW} exiting={HIDE} layout={SLIDE}>
                        <Text style={styles.balance} accessibilityLiveRegion="polite">{balance}</Text>
                    </Animated.View>
                ) : null}
                {any_guessed ? (
                    <Animated.View entering={SHOW} exiting={HIDE} layout={SLIDE}>
                        <Text style={styles.guessed}>
                            <Text style={styles.star}>★ </Text>
                            The AI guessed the amber percentages. Please check them.
                        </Text>
                    </Animated.View>
                ) : null}

                {targets.length > 0 ? (
                    <Animated.View style={styles.menu} layout={SLIDE}>
                        <ChoiceMenu
                            label="Add a route to…"
                            icon="add"
                            options={targets.map((to) => ({ value: to, label: station_label(form, to) }))}
                            on_choose={(to) => add_route(id, to)}
                            hint="Opens a list of where customers could go next"
                        />
                    </Animated.View>
                ) : null}

                {is_entrance ? null : (
                    <>
                        <Text style={styles.heading} accessibilityRole="header">{pro ? "Routes in" : "Where do customers come from?"}</Text>
                        {from.length === 0 ? (
                            <Text style={styles.empty}>Nowhere yet, so nobody can get here. Add a route below.</Text>
                        ) : (
                            <View style={styles.pills}>
                                {from.map((f, i) => (
                                    <Animated.View key={f} entering={SHOW} exiting={HIDE} layout={SLIDE}>
                                        <RoutePill
                                            label={station_label(form, f)}
                                            icon="arrow-back"
                                            colour={route_colour(COLORS, i)}
                                            on_remove={() => remove_route(f, id)}
                                            remove_label={`Remove the route from ${station_label(form, f)}`}
                                        />
                                    </Animated.View>
                                ))}
                            </View>
                        )}
                        {sources.length > 0 ? (
                            <View style={styles.menu}>
                                <ChoiceMenu
                                    label="Add a route from…"
                                    icon="add"
                                    options={sources.map((f) => ({ value: f, label: station_label(form, f) }))}
                                    on_choose={(f) => add_route(f, id)}
                                    hint="Opens a list of where customers could come here from"
                                />
                            </View>
                        ) : null}
                        {between.length > 0 ? (
                            <View style={styles.menu}>
                                {/* the same as dropping this station on a line on the map */}
                                <ChoiceMenu
                                    label="Put between two stations…"
                                    icon="git-merge-outline"
                                    options={between.map(([f, t]) => ({ value: `${f}>${t}`, label: `${station_label(form, f)} → ${station_label(form, t)}` }))}
                                    on_choose={(pair) =>
                                    {
                                        const [f, t] = pair.split(">");
                                        insert_station(id, f, t);
                                    }}
                                    hint="Opens a list of routes this station could go in the middle of"
                                />
                            </View>
                        ) : null}
                    </>
                )}
            </>
        );
    }

    return (
        <Modal visible={shown} transparent animationType="slide" onRequestClose={on_close} statusBarTranslucent>
            <View style={styles.backdrop}>
                {/* tapping above the sheet closes it */}
                <Pressable style={styles.backdrop_tap} onPress={on_close} accessibilityLabel="Close details" accessibilityRole="button" />
                <View style={[styles.sheet, { paddingBottom: insets.bottom }]}>
                    <View style={styles.header}>
                        <Text style={styles.title} numberOfLines={2} accessibilityRole="header">{shown ? station_label(form, id) : ""}</Text>
                        {/* the bin sits right after the name, away from the close button, so it's hard to hit by mistake */}
                        {shown && !is_entrance ? (
                            <RoundButton
                                icon="trash-outline"
                                danger
                                label="Remove station"
                                hint="Removes this station and its routes. Undo at the top of the editor brings it back."
                                on_press={() =>
                                {
                                    on_close();
                                    remove_station(id);
                                }}
                            />
                        ) : null}
                        <View style={styles.header_gap} />
                        <RoundButton icon="close" label="Close details" on_press={on_close} />
                    </View>
                    <ScrollView
                        contentContainerStyle={[styles.body, { paddingBottom: 24 + keyboard_height }]}
                        keyboardShouldPersistTaps="handled"
                    >
                        {/* rows fade and slide when they change, but not all at once as the sheet opens */}
                        <LayoutAnimationConfig key={id ?? ""} skipEntering skipExiting>
                            {content}
                        </LayoutAnimationConfig>
                    </ScrollView>
                </View>
            </View>
        </Modal>
    );
}

/**
 * A green pill with a station's name, for a route that's there: an arrow, the name, and (for routes in) a small ×
 * that removes the route. Given a colour (see route_colour: routes out and in each take one, in order), the pill takes
 * that colour instead, so a route out matches its segment in the split bar; the name stays in the usual text colour so
 * it reads on all.
 */
function RoutePill({ label, icon, colour = null, on_remove = null, remove_label })
{
    const { COLORS } = useTheme();
    const styles = useThemedStyles(make_styles);
    return (
        <View style={[styles.pill, on_remove && styles.pill_with_x, colour && { backgroundColor: colour + WASH, borderColor: colour }]}>
            <Ionicons name={icon} size={16} color={colour ?? COLORS.accent_deep} />
            <Text style={[styles.pill_text, colour && styles.pill_text_coloured]} numberOfLines={2}>{label}</Text>
            {on_remove ? (
                <Pressable
                    onPress={on_remove}
                    hitSlop={12}
                    style={({ pressed }) => [styles.pill_x, pressed && styles.pill_x_pressed]}
                    accessibilityRole="button"
                    accessibilityLabel={remove_label}
                >
                    <Ionicons name="close" size={16} color={colour ? COLORS.text_secondary : COLORS.accent_deep} />
                </Pressable>
            ) : null}
        </View>
    );
}

// how strongly a coloured pill is filled with its colour (hex alpha, about 18%)
const WASH = "2E";

const make_styles = ({ COLORS, PANEL_SHADOW }) => StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: COLORS.backdrop, justifyContent: "flex-end" },
    backdrop_tap: { flex: 1, minHeight: 60 },
    sheet: {
        maxHeight: "90%", borderTopLeftRadius: RADIUS.panel, borderTopRightRadius: RADIUS.panel,
        backgroundColor: COLORS.background, ...PANEL_SHADOW,
    },
    header: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 18, paddingTop: 16, paddingBottom: 8 },
    // only as wide as the name (wrapping before it pushes the buttons off), so the bin sits right after it
    title: { flexShrink: 1, fontSize: 22, fontFamily: FONTS.extrabold, color: COLORS.text, letterSpacing: -0.4 },
    // pushes the close button to the right edge
    menu: { marginBottom: 4 },
    header_gap: { flex: 1 },
    body: { paddingHorizontal: 18, paddingTop: 8 },
    problems: { gap: 8, padding: 14, marginBottom: 20, borderRadius: RADIUS.card, borderWidth: 1.5, borderColor: COLORS.error, backgroundColor: COLORS.error_light },
    problem_row: { flexDirection: "row", alignItems: "center", gap: 8 },
    problem: { flex: 1, fontFamily: FONTS.bold, fontSize: 15, color: COLORS.error },
    problem_boxes: { fontFamily: FONTS.regular, fontSize: 14, color: COLORS.error },
    note: { fontFamily: FONTS.regular, fontSize: 16, lineHeight: 22, color: COLORS.text_secondary, marginBottom: 20 },
    // a section's heading, clearly bigger than the add buttons under it
    heading: { fontFamily: FONTS.bold, fontSize: 18, color: COLORS.text, letterSpacing: -0.2, marginTop: 16, marginBottom: 10 },
    empty: { fontFamily: FONTS.regular, fontSize: 15, lineHeight: 21, color: COLORS.text_muted, marginBottom: 12 },
    route: { marginBottom: 10 },
    route_row: { flexDirection: "row", alignItems: "center", gap: 10 },
    // the pill only as wide as the name, with the rest of the row's room after it
    route_name: { flex: 1, alignItems: "flex-start" },
    pills: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 },
    pill: {
        flexDirection: "row", alignItems: "center", gap: 6, minHeight: 40, paddingLeft: 12, paddingRight: 14,
        borderRadius: RADIUS.pill, backgroundColor: COLORS.accent_tint, borderWidth: 1.5, borderColor: "transparent",
    },
    pill_with_x: { paddingRight: 6 },
    pill_text: { flexShrink: 1, fontFamily: FONTS.semibold, fontSize: 16, color: COLORS.accent_deep },
    pill_text_coloured: { color: COLORS.text },
    pill_x: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
    pill_x_pressed: { backgroundColor: COLORS.accent_tint_strong },
    everyone: { fontFamily: FONTS.medium, fontSize: 15, color: COLORS.text_muted },
    error: { fontFamily: FONTS.regular, fontSize: 15, color: COLORS.error, marginTop: 6 },
    balance: { fontFamily: FONTS.semibold, fontSize: 15, color: COLORS.error, marginBottom: 8 },
    guessed: { fontFamily: FONTS.medium, fontSize: 15, lineHeight: 21, color: COLORS.warning_text, marginBottom: 8 },
    star: { color: COLORS.starred },
});
