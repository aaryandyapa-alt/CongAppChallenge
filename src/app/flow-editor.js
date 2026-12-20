import { Redirect, router, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import BottomBar from "../components/BottomBar.js";
import GlowBackground from "../components/GlowBackground.js";
import PrimaryButton from "../components/PrimaryButton.js";
import RoundButton from "../components/RoundButton.js";
import FlowPreview from "../flow/FlowPreview.js";
import StationSheet from "../flow/StationSheet.js";
import { ENTRANCE, flow_order, new_station_id, station_ids } from "../lib/flow.js";
import { check_items, MAX_STATIONS } from "../lib/flow_checks.js";
import { useDraftRun } from "../state/DraftRunContext.js";
import { CENTERED_TEXT, FONTS, RADIUS } from "../components/theme.js";
import { useThemedStyles } from "../components/ThemeContext.js";

/**
 * The flow editor, full screen so small phones and large text sizes get all the room (opened from the Your flow page).
 * A small back button, Undo and Redo, a red chip saying how many problems there are (none when it's fine), and the
 * flow as a list: tapping
 * the Entrance or a station opens its details sheet (flow/StationSheet.js), where its boxes and routes are changed.
 * Add station adds a blank one and opens it. (The map view comes in step 5 of the branching plan.)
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
    const { draft, errors, add_station, start_editing, stop_editing, undo, redo } = useDraftRun();
    const [sheet, set_sheet] = useState(typeof open === "string" ? open : null);
    // how much of the bottom the floating bar covers; the list gets that much room at its end
    const [bar_height, set_bar_height] = useState(0);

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
        add_station(id);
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

            <ScrollView contentContainerStyle={[styles.body, { paddingBottom: bar_height + 20 }]}>
                <Text style={styles.intro}>Tap a station to change it and where people go next.</Text>
                <FlowPreview form={form} errors={errors} starred={draft.starred} on_open={set_sheet} />
                {full ? <Text style={styles.full}>{`That's the most stations a run can have (${MAX_STATIONS}).`}</Text> : null}
            </ScrollView>

            <BottomBar on_height={set_bar_height}>
                <PrimaryButton label="Add station" icon="add" on_press={press_add} disabled={full} />
            </BottomBar>

            <StationSheet id={sheet_gone ? null : sheet} on_close={() => set_sheet(null)} />
        </View>
    );
}

const make_styles = ({ COLORS, HEADER_SHADOW }) => StyleSheet.create({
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
    body: { paddingHorizontal: 16, paddingTop: 18 },
    intro: { fontFamily: FONTS.regular, fontSize: 16, lineHeight: 22, color: COLORS.text_secondary, marginBottom: 14, paddingHorizontal: 4 },
    full: { fontFamily: FONTS.medium, fontSize: 15, color: COLORS.text_muted, marginTop: 14, textAlign: "center" },
});
