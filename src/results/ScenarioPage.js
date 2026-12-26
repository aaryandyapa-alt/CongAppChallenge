import { StyleSheet, Text, View } from "react-native";

import InfoBubble from "../components/InfoBubble.js";
import OutlineButton from "../components/OutlineButton.js";
import { scenario_rows } from "../lib/result_rows.js";
import { BALANCE_EXPLAINED, compared_with_current, measures, scenario_sentence, TITLES } from "../lib/result_sentences.js";
import StationRows from "./StationRows.js";
import { CENTERED_TEXT, FONTS, RADIUS } from "../components/theme.js";
import { useThemedStyles } from "../components/ThemeContext.js";

// the "i" next to Workload difference, wherever it's shown
const balance_info = <InfoBubble text={BALANCE_EXPLAINED} label="What workload difference means" />;

/**
 * One results page: the current setup, or the setup that does best on one measure.
 *
 * @param {string} scenario_key - "current", "mean_wait", "p90_wait" or "balance".
 * @param {object} output - The run's output.json.
 * @param {object} form - The run's input as a form (schema_to_form), for station names, minutes and variance.
 * @param {boolean} pro - The run was made in Pro mode.
 * @param {Function} on_map - "View on the map": opens this setup on the flow's map.
 */
export default function ScenarioPage({ scenario_key, output, form, pro, on_map })
{
    const styles = useThemedStyles(make_styles);
    const scenario = output[scenario_key];
    const current = output["current"];
    const all = measures(scenario["metrics"]);
    // the current setup leads with its average wait; the others lead with the measure they're best at
    const headline_key = scenario_key === "current" ? "mean_wait" : scenario_key;
    const others = Object.keys(all).filter((k) => k !== headline_key);

    // the stations in the order people meet them, each with its own numbers from the results
    const rows = scenario_rows(form, scenario, current);

    return (
        <>
            <Text style={styles.title}>{TITLES[scenario_key]}</Text>

            <View style={styles.headline} accessible={headline_key !== "balance"}>
                <View style={styles.label_row}>
                    <Text style={styles.headline_label}>{all[headline_key].label}</Text>
                    {headline_key === "balance" ? balance_info : null}
                </View>
                <Text style={styles.headline_value}>{all[headline_key].value}</Text>
                {scenario_key !== "current" ? (
                    <Text style={styles.compared}>
                        {compared_with_current(headline_key, scenario["metrics"][headline_key], current["metrics"][headline_key])}
                    </Text>
                ) : null}
            </View>

            <Text style={styles.sentence}>{scenario_sentence(scenario_key, scenario, current)}</Text>

            <View style={styles.others}>
                {others.map((k, i) => (
                    <View key={k} style={[styles.other, i > 0 && styles.other_divided]}>
                        <View style={styles.other_left}>
                            <Text style={styles.other_label} accessibilityLabel={`${all[k].label}: ${all[k].value}`}>{all[k].label}</Text>
                            {k === "balance" ? balance_info : null}
                        </View>
                        <Text style={styles.other_value} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>{all[k].value}</Text>
                    </View>
                ))}
            </View>

            <Text style={styles.heading}>{scenario_key === "current" ? "How your workers are split now" : "How to split your workers"}</Text>
            <StationRows rows={rows} pro={pro} />
            {/* the same setup on the flow's map, a smaller button since the list says it all */}
            <OutlineButton label="View on the map" icon="git-network-outline" on_press={on_map} compact style={styles.map_button} hint="Shows this setup's workers on a map of your flow" />
        </>
    );
}

const make_styles = ({ COLORS, EYEBROW, CARD_SHADOW }) => StyleSheet.create({
    title: { fontSize: 26, fontFamily: FONTS.extrabold, color: COLORS.text, marginBottom: 16, letterSpacing: -0.5, lineHeight: 32 },
    // the big glass panel with the headline number
    headline: {
        padding: 22, gap: 6, marginBottom: 18, borderRadius: RADIUS.panel,
        backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.glass_edge, ...CARD_SHADOW,
    },
    headline_label: { ...EYEBROW },
    headline_value: { fontSize: 40, fontFamily: FONTS.extrabold, color: COLORS.text, letterSpacing: -1 },
    // "down from 6.8 min" as a soft lime chip
    compared: {
        alignSelf: "flex-start", marginTop: 4, paddingHorizontal: 12, paddingVertical: 6, borderRadius: RADIUS.pill, overflow: "hidden",
        fontSize: 14, fontFamily: FONTS.bold, color: COLORS.accent_deep, backgroundColor: COLORS.accent_tint, ...CENTERED_TEXT,
    },
    sentence: { fontFamily: FONTS.regular, fontSize: 17, lineHeight: 25, color: COLORS.text, marginBottom: 18 },
    // the other two measures, on one glass card
    others: {
        paddingHorizontal: 18, paddingVertical: 4, marginBottom: 24, borderRadius: RADIUS.card,
        backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.glass_edge, ...CARD_SHADOW,
    },
    other: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 12, paddingVertical: 12 },
    other_divided: { borderTopWidth: 1, borderTopColor: COLORS.divider },
    other_left: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
    other_label: { fontFamily: FONTS.medium, fontSize: 15, color: COLORS.text_secondary, flexShrink: 1 },
    other_value: { fontSize: 18, fontFamily: FONTS.bold, color: COLORS.text },
    label_row: { flexDirection: "row", alignItems: "center", gap: 6 },
    heading: { ...EYEBROW, marginBottom: 4, paddingHorizontal: 4 },
    map_button: { marginTop: 8, alignSelf: "center" },
});
