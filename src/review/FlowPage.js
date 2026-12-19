import { Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@react-native-vector-icons/ionicons";

import NumberInput from "../components/NumberInput.js";
import StarredField from "../components/StarredField.js";
import FlowPreview from "../flow/FlowPreview.js";
import { flow_order, station_ids } from "../lib/flow.js";
import { check_items } from "../lib/flow_checks.js";
import { total_workers } from "../lib/form_to_schema.js";
import { field_status, useDraftRun } from "../state/DraftRunContext.js";
import { FONTS, RADIUS } from "../components/theme.js";
import { useTheme, useThemedStyles } from "../components/ThemeContext.js";

/**
 * Your flow: the stations and where people go after each one, at a glance, and a list of things to check.
 *
 * TEMPORARY until the flow editor (step 4 of the branching plan): the station count box (which makes a straight
 * line of stations), and tapping a thing to check goes to that station's own page (on_open) instead of the editor.
 *
 * @param {Function} on_open - Called with a station id when one of its things to check is tapped.
 */
export default function FlowPage({ draft, errors, on_open })
{
    const { COLORS } = useTheme();
    const styles = useThemedStyles(make_styles);
    const { set_station_count } = useDraftRun();
    const form = draft.form;
    const pro = draft.mode === "pro";
    const count = station_ids(form).length;
    const total = total_workers(form);
    const items = check_items(form, errors, draft.starred, flow_order(form));

    const stats = `${count === 1 ? "1 station" : `${count} stations`}  ·  ${total === 1 ? "1 worker" : `${total ?? "–"} workers`} in total`;

    return (
        <>
            <Text style={styles.intro}>Your stations and where people go after each one.</Text>

            {/* TEMPORARY: see above */}
            <View style={styles.card}>
                <StarredField label={pro ? "Number of stations" : "How many steps (stations) does each person go through?"} {...field_status(draft, errors, "flow.stations")}>
                    <NumberInput label="Number of stations" whole suffix={pro ? null : "stations"} value={count === 0 ? null : count} on_change={set_station_count} has_error={!!errors["flow.stations"]} />
                </StarredField>
            </View>

            <FlowPreview form={form} errors={errors} starred={draft.starred} />
            <Text style={styles.stats}>{stats}</Text>

            <Text style={styles.heading}>Things to check</Text>
            {items.length === 0 ? (
                <View style={styles.all_good} accessible>
                    <Ionicons name="checkmark" size={20} color={COLORS.accent_deep} />
                    <Text style={styles.all_good_text}>Every station is connected and every split adds up to 100%.</Text>
                </View>
            ) : (
                <View style={styles.items}>
                    {items.map((item, i) =>
                    {
                        const red = item.kind === "error";
                        // problems with the whole flow, or with the Entrance, have no station page to go to (yet)
                        const can_open = item.id !== null && item.id !== "entrance";
                        return (
                            <Pressable
                                key={i}
                                onPress={can_open ? () => on_open(item.id) : undefined}
                                disabled={!can_open}
                                style={[styles.item, red ? styles.item_error : styles.item_starred]}
                                accessibilityRole={can_open ? "button" : "text"}
                                accessibilityLabel={`${item.label}: ${item.text}`}
                            >
                                <View style={[styles.icon, red ? styles.icon_error : styles.icon_starred]}>
                                    <Text style={[styles.icon_text, red && styles.icon_text_error]}>{red ? "!" : "★"}</Text>
                                </View>
                                <Text style={styles.item_text}>
                                    <Text style={styles.item_label}>{item.label}</Text>{"  "}{item.text}
                                </Text>
                                {can_open ? <Ionicons name="chevron-forward" size={18} color={COLORS.accent_text} /> : null}
                            </Pressable>
                        );
                    })}
                </View>
            )}
        </>
    );
}

const make_styles = ({ COLORS, EYEBROW, CARD_SHADOW }) => StyleSheet.create({
    intro: { fontFamily: FONTS.regular, fontSize: 16, lineHeight: 22, color: COLORS.text_secondary, marginBottom: 14, paddingHorizontal: 4 },
    card: {
        paddingHorizontal: 18, paddingTop: 20, marginBottom: 18, borderRadius: RADIUS.panel,
        backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.glass_edge, ...CARD_SHADOW,
    },
    stats: { fontFamily: FONTS.medium, fontSize: 14, color: COLORS.text_muted, textAlign: "center", marginTop: 12 },
    heading: { ...EYEBROW, paddingHorizontal: 4, marginTop: 26, marginBottom: 10 },
    items: { gap: 8 },
    item: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingHorizontal: 14, paddingVertical: 12, borderRadius: RADIUS.card, borderWidth: 1.5 },
    item_error: { backgroundColor: COLORS.error_light, borderColor: COLORS.error },
    item_starred: { backgroundColor: COLORS.starred_light, borderColor: COLORS.starred },
    icon: { width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center" },
    icon_error: { backgroundColor: COLORS.error },
    icon_starred: { backgroundColor: COLORS.starred },
    // dark ink on the amber circle in both themes (the dark theme's light text would be faint on amber)
    icon_text: { fontFamily: FONTS.extrabold, fontSize: 13, color: COLORS.on_accent },
    icon_text_error: { color: COLORS.surface_solid },
    item_text: { flex: 1, fontFamily: FONTS.regular, fontSize: 15, lineHeight: 21, color: COLORS.text },
    item_label: { fontFamily: FONTS.bold },
    all_good: { flexDirection: "row", alignItems: "flex-start", gap: 10, padding: 14, borderRadius: RADIUS.card, backgroundColor: COLORS.accent_light },
    all_good_text: { flex: 1, fontFamily: FONTS.semibold, fontSize: 15, lineHeight: 21, color: COLORS.accent_deep },
});
