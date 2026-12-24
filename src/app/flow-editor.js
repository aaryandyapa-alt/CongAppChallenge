import { Redirect, router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { FadeInDown, FadeOutDown, LayoutAnimationConfig } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@react-native-vector-icons/ionicons";

import BottomBar from "../components/BottomBar.js";
import GlowBackground from "../components/GlowBackground.js";
import OutlineButton from "../components/OutlineButton.js";
import PrimaryButton from "../components/PrimaryButton.js";
import RoundButton from "../components/RoundButton.js";
import FlowMap from "../flow/FlowMap.js";
import FlowPreview from "../flow/FlowPreview.js";
import StationSheet from "../flow/StationSheet.js";
import { ENTRANCE, flow_order, new_station_id, station_ids } from "../lib/flow.js";
import { check_items, MAX_STATIONS } from "../lib/flow_checks.js";
import { free_spot, node_positions } from "../lib/flow_geometry.js";
import { useDraftRun } from "../state/DraftRunContext.js";
import { CENTERED_TEXT, FONTS, RADIUS } from "../components/theme.js";
import { useTheme, useThemedStyles } from "../components/ThemeContext.js";

/**
 * The flow editor, full screen so small phones and large text sizes get all the room (opened from the Your flow page).
 * A small back button, Undo and Redo, a red chip saying how many problems there are (none when it's fine), and the
 * flow as a Map (flow/FlowMap.js: drag, connect, bin) or a List (tapping a box opens it), switched at the top. Either
 * way, the Entrance or a station opens in its details sheet (flow/StationSheet.js), where its boxes and routes are
 * changed. Add station adds a blank one (on the map, in a free spot in the middle of what's showing) and opens it;
 * Tidy up (Map only) lays the map out again in neat rows. The List starts out shown when a screen reader is on.
 *
 * Undo and Redo cover every change made here, from when the editor opened; closing it keeps the changes.
 *
 * Params: open (optional) - "entrance" or a station id whose sheet opens straight away (from Things to check).
 */
export default function FlowEditorScreen()
{
    const styles = useThemedStyles(make_styles);
    const insets = useSafeAreaInsets();
    const { open } = useLocalSearchParams();
    const { draft, errors, add_station, start_editing, stop_editing, undo, redo, tidy_up } = useDraftRun();
    const [sheet, set_sheet] = useState(typeof open === "string" ? open : null);
    // how much of the bottom the floating bar covers; the list gets that much room at its end
    const [bar_height, set_bar_height] = useState(0);
    const [view, set_view] = useState("map");
    // a station being dragged on the map: the bin takes the bar's place
    const [dragging, set_dragging] = useState(false);
    const map = useRef(null);

    // with a screen reader on, the List is easier to use, so it starts there
    useEffect(() =>
    {
        let current = true;
        AccessibilityInfo.isScreenReaderEnabled().then((on) =>
        {
            if (on && current)
                set_view("list");
        });
        return () =>
        {
            current = false;
        };
    }, []);

    // Undo and Redo start from here, and their history goes when the editor closes
    useEffect(() =>
    {
        start_editing();
        return () => stop_editing();
    }, [start_editing, stop_editing]);

    // the sheet covers Undo and Redo while it's open, so its station can't be undone away under it; just in case,
    // a sheet whose station is gone isn't shown
    const sheet_gone = sheet !== null && sheet !== ENTRANCE && draft !== null && !(sheet in draft.form.stations);

    // opened with no run being set up (for example from a stale link)
    if (draft === null)
        return <Redirect href="/" />;

    const form = draft.form;
    const count = station_ids(form).length;
    const full = count >= MAX_STATIONS;
    const problems = check_items(form, errors, draft.starred, flow_order(form)).filter((i) => i.kind === "error").length;
    const can_undo = (draft.history?.past.length ?? 0) > 0;
    const can_redo = (draft.history?.future.length ?? 0) > 0;

    function press_add()
    {
        const id = new_station_id(form);
        // on the map, in a free spot in the middle of what's showing; in the List, the map finds it a spot later
        const centre = view === "map" ? map.current?.centre() : null;
        const position = centre ? free_spot(node_positions(form), { x: Math.round(centre.x), y: Math.round(centre.y) }) : undefined;
        add_station(id, position);
        set_sheet(id);
    }

    return (
        <View style={styles.screen}>
            <GlowBackground />

            <View style={[styles.top, { paddingTop: insets.top + 8 }]}>
                <RoundButton icon="arrow-back" label="Back to the review pages" on_press={() => router.back()} />
                <View style={styles.heading}>
                    <Text style={styles.title} accessibilityRole="header">Your flow</Text>
                    {/* only when something's wrong */}
                    {problems > 0 ? (
                        <Text style={styles.chip} accessibilityLiveRegion="polite">
                            {problems === 1 ? "1 problem" : `${problems} problems`}
                        </Text>
                    ) : null}
                </View>
                <RoundButton icon="arrow-undo" label="Undo" on_press={undo} disabled={!can_undo} />
                <RoundButton icon="arrow-redo" label="Redo" on_press={redo} disabled={!can_redo} />
            </View>

            <View style={styles.main}>
                {view === "map" ? (
                    <FlowMap
                        ref={map}
                        form={form}
                        errors={errors}
                        starred={draft.starred}
                        on_open={set_sheet}
                        bottom_room={bar_height}
                        on_dragging={set_dragging}
                    />
                ) : (
                    <ScrollView contentContainerStyle={[styles.body, { paddingBottom: bar_height + 20 }]}>
                        <Text style={styles.intro}>Tap a station to change it and where customers go next.</Text>
                        <FlowPreview form={form} errors={errors} starred={draft.starred} on_open={set_sheet} />
                        {full ? <Text style={styles.full}>{`That's the most stations a run can have (${MAX_STATIONS}).`}</Text> : null}
                    </ScrollView>
                )}

                {/* Map / List, floating at the top of either view */}
                <View style={styles.switch_row} pointerEvents="box-none">
                    <ViewSwitch view={view} on_change={set_view} />
                </View>
            </View>

            {/* slides down out of the way while a station is dragged (the bin comes up in its place), and back after;
                just there when the editor opens */}
            <LayoutAnimationConfig skipEntering>
                {dragging ? null : (
                    <Animated.View style={StyleSheet.absoluteFill} pointerEvents="box-none" entering={FadeInDown.duration(BAR_MS)} exiting={FadeOutDown.duration(BAR_MS)}>
                        <BottomBar on_height={set_bar_height} style={styles.bar_row}>
                            <PrimaryButton label="Add station" icon="add" on_press={press_add} disabled={full} style={styles.bar_main} />
                            {view === "map" ? <OutlineButton label="Tidy up" icon="grid-outline" on_press={tidy_up} compact style={styles.bar_side} hint="Lays the map out again in neat rows" /> : null}
                        </BottomBar>
                    </Animated.View>
                )}
            </LayoutAnimationConfig>

            <StationSheet id={sheet_gone ? null : sheet} on_close={() => set_sheet(null)} />
        </View>
    );
}

// how long the bottom bar takes to slide away while a station is dragged, and back
const BAR_MS = 220;

// the Map / List switch: a pill with the chosen one in lime ink
function ViewSwitch({ view, on_change })
{
    const { COLORS } = useTheme();
    const styles = useThemedStyles(make_styles);
    const options = [{ value: "map", label: "Map", icon: "git-network-outline" }, { value: "list", label: "List", icon: "list-outline" }];
    return (
        <View style={styles.switch} accessibilityRole="radiogroup" accessibilityLabel="Show the flow as">
            {options.map((o) =>
            {
                const chosen = view === o.value;
                return (
                    <Pressable
                        key={o.value}
                        onPress={() => on_change(o.value)}
                        style={[styles.switch_option, chosen && styles.switch_chosen]}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: chosen }}
                        accessibilityLabel={o.label}
                    >
                        <Ionicons name={o.icon} size={16} color={chosen ? COLORS.on_accent : COLORS.text_secondary} />
                        <Text style={[styles.switch_text, chosen && styles.switch_text_chosen]}>{o.label}</Text>
                    </Pressable>
                );
            })}
        </View>
    );
}

const make_styles = ({ COLORS, HEADER_SHADOW, CARD_SHADOW }) => StyleSheet.create({
    screen: { flex: 1, backgroundColor: COLORS.background },
    // above the list (zIndex) so its shadow isn't covered by it
    top: {
        flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingBottom: 12,
        backgroundColor: COLORS.surface, zIndex: 1, ...HEADER_SHADOW,
    },
    heading: { flex: 1, alignItems: "center", gap: 4 },
    title: { fontSize: 20, fontFamily: FONTS.extrabold, color: COLORS.text, letterSpacing: -0.4 },
    chip: {
        paddingHorizontal: 10, paddingVertical: 3, borderRadius: RADIUS.pill, overflow: "hidden",
        fontFamily: FONTS.bold, fontSize: 13, color: COLORS.error, backgroundColor: COLORS.error_light, ...CENTERED_TEXT,
    },
    body: { paddingHorizontal: 16, paddingTop: 70 },
    main: { flex: 1 },
    switch_row: { position: "absolute", top: 0, left: 0, right: 0, alignItems: "center", paddingTop: 10 },
    switch: {
        flexDirection: "row", padding: 4, gap: 4, borderRadius: RADIUS.pill,
        backgroundColor: COLORS.surface_solid, ...CARD_SHADOW,
    },
    switch_option: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, paddingVertical: 7, borderRadius: RADIUS.pill },
    switch_chosen: { backgroundColor: COLORS.accent },
    switch_text: { fontFamily: FONTS.semibold, fontSize: 14, color: COLORS.text_secondary },
    switch_text_chosen: { color: COLORS.on_accent },
    bar_row: { flexDirection: "row", alignItems: "center" },
    bar_main: { flex: 2 },
    bar_side: { flex: 1 },
    intro: { fontFamily: FONTS.regular, fontSize: 16, lineHeight: 22, color: COLORS.text_secondary, marginBottom: 14, paddingHorizontal: 4 },
    full: { fontFamily: FONTS.medium, fontSize: 15, color: COLORS.text_muted, marginTop: 14, textAlign: "center" },
});
