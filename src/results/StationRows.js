import { StyleSheet, Text, View } from "react-native";

import { VARIANCE_OPTIONS } from "../components/LevelPicker.js";
import { busy_text, change_text, share_text, worker_text } from "../lib/result_rows.js";
import { CENTERED_TEXT, FONTS, RADIUS } from "../components/theme.js";
import { useThemedStyles } from "../components/ThemeContext.js";

/**
 * A setup's stations as a list, in the order people meet them (lib/result_rows.js scenario_rows): each one's workers
 * (large on the right, with the change from now), minutes and how much they vary, how busy it was, and, in a flow
 * that branches, how many customers come to it. Stations whose workers changed get a soft lime tint so they stand out. The map of the same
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
                        <View style={styles.info}>
                            <Text style={styles.name}>{r.name}</Text>
                            <Text style={styles.detail}>{r.minutes} mins  ·  {variance}</Text>
                            {busy ? <Text style={styles.detail}>{busy}</Text> : null}
                            {share ? <Text style={styles.detail}>{share}</Text> : null}
                        </View>
                        {/* the workers are the point of the results, so they get the big number */}
                        <View style={styles.count}>
                            {r.workers > 0 ? (
                                <>
                                    <Text style={styles.count_value}>{r.workers}</Text>
                                    <Text style={styles.count_label}>{r.workers === 1 ? "worker" : "workers"}</Text>
                                </>
                            ) : (
                                <Text style={styles.count_led}>{worker_text(0)}</Text>
                            )}
                            {r.change ? <Text style={styles.change}>{`${r.change > 0 ? "+" : "−"}${Math.abs(r.change)}`}</Text> : null}
                        </View>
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
        flexDirection: "row", alignItems: "center", gap: 14, paddingLeft: 18, paddingRight: 16, paddingVertical: 16, borderRadius: RADIUS.card,
        backgroundColor: COLORS.surface, borderWidth: 1.5, borderColor: COLORS.glass_edge, ...CARD_SHADOW,
    },
    // stations whose workers changed get a soft lime tint and a lime edge so they stand out
    row_changed: { backgroundColor: COLORS.accent_light, borderColor: COLORS.accent },
    info: { flex: 1, gap: 6 },
    name: { fontSize: 17, fontFamily: FONTS.bold, color: COLORS.text },
    detail: { fontFamily: FONTS.regular, fontSize: 15, color: COLORS.text_secondary },
    // the worker count, large on the right like a scoreboard
    count: { alignItems: "center", minWidth: 64, maxWidth: 104 },
    count_value: { fontSize: 36, lineHeight: 40, fontFamily: FONTS.extrabold, color: COLORS.text, letterSpacing: -1 },
    count_label: { fontSize: 13, fontFamily: FONTS.semibold, color: COLORS.text_secondary },
    count_led: { fontSize: 14, fontFamily: FONTS.bold, color: COLORS.text, textAlign: "center" },
    // "+1" as a solid lime chip: dark ink on lime reads in both themes, even on the changed row's tint
    change: {
        marginTop: 6, paddingHorizontal: 10, paddingVertical: 3, borderRadius: RADIUS.pill, overflow: "hidden",
        fontSize: 13, fontFamily: FONTS.bold, color: COLORS.on_accent, backgroundColor: COLORS.accent, ...CENTERED_TEXT,
    },
});
