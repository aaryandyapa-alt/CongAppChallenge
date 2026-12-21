import { StyleSheet, Text, View } from "react-native";

import { VARIANCE_OPTIONS } from "../components/LevelPicker.js";
import { busy_text, change_text, share_text, worker_text } from "../lib/result_rows.js";
import { FONTS, RADIUS } from "../components/theme.js";
import { useThemedStyles } from "../components/ThemeContext.js";

/**
 * A setup's stations as a list, in the order people meet them (lib/result_rows.js scenario_rows): each one's workers
 * (with the change from now), minutes and how much they vary, how busy it was, and, in a flow that branches, how
 * many people come to it. Stations whose workers changed get a soft lime tint so they stand out. The map of the same
 * setup is a button away (ScenarioPage). It doesn't scroll by itself; put it inside the page's ScrollView.
 *
 * @param {object[]} rows - From scenario_rows.
 * @param {boolean} pro - The run was made in Pro mode (shows the distribution instead of the variance level).
 */
export default function StationRows({ rows, pro })
{
    const styles = useThemedStyles(make_styles);
    return (
        <View style={styles.list}>
            {rows.map((r) =>
            {
                const variance = variance_text(r.station, pro);
                const busy = has_busy(r) ? busy_text(r.busy) : null;
                const share = r.share === null ? null : share_text(r.share);
                return (
                    <View
                        key={r.id}
                        style={[styles.row, r.change ? styles.row_changed : null]}
                        accessible
                        accessibilityLabel={[`${r.name}: ${worker_text(r.workers)}${change_text(r.change, true)}`, `${r.minutes} minutes`, variance, busy, share].filter(Boolean).join(", ")}
                    >
                        <Text style={styles.name}>{r.name}</Text>
                        <Text style={styles.detail}>
                            {worker_text(r.workers)}
                            {r.change ? <Text style={styles.change}>{change_text(r.change, false)}</Text> : null}
                            {"  ·  "}{r.minutes} mins  ·  {variance}
                        </Text>
                        {busy ? <Text style={styles.detail}>{busy}</Text> : null}
                        {share ? <Text style={styles.detail}>{share}</Text> : null}
                    </View>
                );
            })}
        </View>
    );
}

// only staffed stations with a simulated value; customer-led stations and runs saved before it was kept have none
const has_busy = (r) => typeof r.busy === "number" && r.workers > 0;

/**
 * The variance text for a station, from a form station (see lib/form_to_schema.js).
 * Simple shows the plain level; Pro shows the distribution.
 */
export function variance_text(station, pro)
{
    if (pro)
        return station.distribution === "lognormal" ? `Lognormal, SD ${station.stddev ?? "–"} mins` : "Exponential";
    return VARIANCE_OPTIONS.find((o) => o.value === station.variance_level)?.label ?? "–";
}

const make_styles = ({ COLORS, CARD_SHADOW }) => StyleSheet.create({
    list: { paddingVertical: 8, gap: 10 },
    // glass cards
    row: {
        paddingHorizontal: 18, paddingVertical: 16, gap: 6, borderRadius: RADIUS.card,
        backgroundColor: COLORS.surface, borderWidth: 1.5, borderColor: COLORS.glass_edge, ...CARD_SHADOW,
    },
    // stations whose workers changed get a soft lime tint and a lime edge so they stand out
    row_changed: { backgroundColor: COLORS.accent_light, borderColor: COLORS.accent },
    name: { fontSize: 17, fontFamily: FONTS.bold, color: COLORS.text },
    detail: { fontFamily: FONTS.regular, fontSize: 15, color: COLORS.text_secondary },
    // charcoal, not green: green text is too faint on the changed row's green tint (4.3:1)
    change: { fontFamily: FONTS.bold, color: COLORS.text },
});
