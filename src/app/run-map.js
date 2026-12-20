import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import GlowBackground from "../components/GlowBackground.js";
import { BackButton } from "../components/RoundButton.js";
import TopBar from "../components/TopBar.js";
import FlowMap from "../flow/FlowMap.js";
import { schema_to_form } from "../lib/form_to_schema.js";
import { map_notes, scenario_rows } from "../lib/result_rows.js";
import { SCENARIOS, TITLES } from "../lib/result_sentences.js";
import { load_input, load_output } from "../storage.js";
import { FONTS, RADIUS } from "../components/theme.js";
import { useThemedStyles } from "../components/ThemeContext.js";

/**
 * A saved run's flow on the map, only for looking: from the saved run screen (its stations as they were set up), or
 * from a results page (?scenario=mean_wait and so on: that setup's workers on each station, the ones that changed in
 * lime). The map scrolls and zooms; tapping a station shows where people go next from it.
 */
export default function RunMapScreen()
{
    const styles = useThemedStyles(make_styles);
    const insets = useSafeAreaInsets();
    const { name, scenario } = useLocalSearchParams();
    const setup = SCENARIOS.includes(scenario) ? scenario : null;
    // null while loading, then { input, output }, or { missing: true }
    const [run, set_run] = useState(null);

    useEffect(() =>
    {
        Promise.all([load_input(name), setup === null ? null : load_output(name)])
            .then(([input, output]) => set_run(input && (setup === null || output) ? { input, output } : { missing: true }))
            .catch(() => set_run({ missing: true }));
    }, [name, setup]);

    const form = useMemo(() => run?.input ? schema_to_form(run.input).form : null, [run]);
    const notes = useMemo(() =>
        form !== null && setup !== null ? map_notes(scenario_rows(form, run.output[setup], run.output["current"])) : null, [form, run, setup]);

    const title = setup === null ? "Your flow" : TITLES[setup];
    if (run === null)
        return <View style={styles.screen} />;

    return (
        <View style={styles.screen}>
            <GlowBackground />
            <TopBar left={<BackButton />} eyebrow={name} title={title} />
            {run.missing ? (
                <View style={styles.missing}>
                    <Text style={styles.missing_text}>This run couldn&apos;t be found.</Text>
                </View>
            ) : (
                <View style={styles.main}>
                    <FlowMap form={form} read_only notes={notes} top_room={CAPTION_ROOM} bottom_room={Math.max(insets.bottom, 12)} />
                    <View style={styles.caption_row} pointerEvents="none">
                        <Text style={styles.caption}>
                            {setup !== null && Object.values(notes).some((n) => n.changed)
                                ? "Stations in lime have a different number of workers than now. Tap one to see where people go next."
                                : "Tap a station to see where people go next."}
                        </Text>
                    </View>
                </View>
            )}
        </View>
    );
}

// room at the top of the map for the caption
const CAPTION_ROOM = 64;

const make_styles = ({ COLORS, CARD_SHADOW }) => StyleSheet.create({
    screen: { flex: 1, backgroundColor: COLORS.background },
    main: { flex: 1 },
    caption_row: { position: "absolute", top: 10, left: 16, right: 16, alignItems: "center" },
    caption: {
        fontFamily: FONTS.medium, fontSize: 13, lineHeight: 18, color: COLORS.text_secondary, textAlign: "center",
        paddingHorizontal: 14, paddingVertical: 8, borderRadius: RADIUS.card, backgroundColor: COLORS.surface_solid, overflow: "hidden",
        ...CARD_SHADOW,
    },
    missing: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
    missing_text: { fontFamily: FONTS.regular, fontSize: 17, color: COLORS.text, textAlign: "center" },
});
