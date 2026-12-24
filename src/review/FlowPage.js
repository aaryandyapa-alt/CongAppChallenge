import { router } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, FadeOut, LayoutAnimationConfig, LinearTransition } from "react-native-reanimated";
import { Ionicons } from "@react-native-vector-icons/ionicons";

import PrimaryButton from "../components/PrimaryButton.js";
import FlowPreview from "../flow/FlowPreview.js";
import { flow_order, station_ids } from "../lib/flow.js";
import { check_items } from "../lib/flow_checks.js";
import { total_workers } from "../lib/form_to_schema.js";
import { FONTS, RADIUS } from "../components/theme.js";
import { useTheme, useThemedStyles } from "../components/ThemeContext.js";

// opens the flow editor, with a station's (or the Entrance's) details sheet open if id is given
function open_editor(id = null)
{
    router.push(id === null ? "/flow-editor" : { pathname: "/flow-editor", params: { open: id } });
}

/**
 * Your flow: the stations and where people go after each one, at a glance, the way into the flow editor
 * (src/app/flow-editor.js), and a list of things to check. Tapping a thing to check opens the editor at that station.
 */
export default function FlowPage({ draft, errors })
{
    const { COLORS } = useTheme();
    const styles = useThemedStyles(make_styles);
    const form = draft.form;
    const count = station_ids(form).length;
    const total = total_workers(form);
    const items = check_items(form, errors, draft.starred, flow_order(form));

    const stats = `${count === 1 ? "1 station" : `${count} stations`}  ·  ${total === 1 ? "1 worker" : `${total ?? "–"} workers`} in total`;

    return (
        <>
            <Text style={styles.intro}>Your stations and where customers go after each one. Open the editor to add stations, connect them and change their details.</Text>

            <FlowPreview form={form} errors={errors} starred={draft.starred} />
            <Text style={styles.stats}>{stats}</Text>
            <PrimaryButton label="Open flow editor" icon="git-network-outline" on_press={() => open_editor()} style={styles.open} />

            {/* only when there's something to check: nothing at all shows when the flow is fine */}
            {items.length === 0 ? null : (
                <LayoutAnimationConfig skipEntering skipExiting>
                    <Text style={styles.heading}>Things to check</Text>
                    <View style={styles.items}>
                        {items.map((item) =>
                        {
                            const red = item.kind === "error";
                            // a problem with the whole flow (like having no stations) opens the editor with no sheet.
                            // Fixed items fade away and the rest slide up
                            return (
                                <Animated.View key={`${item.id}:${item.kind}:${item.text}`} entering={SHOW} exiting={HIDE} layout={SLIDE}>
                                    <Pressable
                                        onPress={() => open_editor(item.id)}
                                        style={({ pressed }) => [styles.item, red ? styles.item_error : styles.item_starred, pressed && styles.pressed]}
                                        accessibilityRole="button"
                                        accessibilityLabel={`${item.label}: ${item.text}`}
                                        accessibilityHint="Opens the flow editor"
                                    >
                                        <View style={[styles.icon, red ? styles.icon_error : styles.icon_starred]}>
                                            <Text style={[styles.icon_text, red && styles.icon_text_error]}>{red ? "!" : "★"}</Text>
                                        </View>
                                        <Text style={styles.item_text}>
                                            <Text style={styles.item_label}>{item.label}</Text>{"  "}{item.text}
                                        </Text>
                                        <Ionicons name="chevron-forward" size={18} color={COLORS.accent_text} />
                                    </Pressable>
                                </Animated.View>
                            );
                        })}
                    </View>
                </LayoutAnimationConfig>
            )}
        </>
    );
}

const SHOW = FadeIn.duration(200);
const HIDE = FadeOut.duration(150);
const SLIDE = LinearTransition.duration(220);

const make_styles = ({ COLORS, EYEBROW }) => StyleSheet.create({
    intro: { fontFamily: FONTS.regular, fontSize: 16, lineHeight: 22, color: COLORS.text_secondary, marginBottom: 14, paddingHorizontal: 4 },
    open: { marginTop: 16 },
    pressed: { opacity: 0.7 },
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
});
