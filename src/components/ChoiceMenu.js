import { useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@react-native-vector-icons/ionicons";

import { FONTS, RADIUS } from "./theme.js";
import { useTheme, useThemedStyles } from "./ThemeContext.js";

/**
 * A button that opens a list of things to do, like "Add a route to…" in the flow editor's station sheet: choosing
 * one does it straight away. The button is quiet green text (no box), so it doesn't look like a heading or a field
 * among the section's own content; the list looks like LevelPicker's, but nothing stays chosen, and it scrolls when
 * it's long.
 *
 * @param {string} label - The button's text, like "Add a route to…". Also the list's title.
 * @param {string} icon - An Ionicons name before the label (optional).
 * @param {{value: string, label: string}[]} options
 * @param {Function} on_choose - Called with the chosen option's value.
 * @param {string} hint - Read out by screen readers after the label (optional).
 */
export default function ChoiceMenu({ label, icon, options, on_choose, hint })
{
    const { COLORS } = useTheme();
    const styles = useThemedStyles(make_styles);
    const [open, set_open] = useState(false);

    function choose(value)
    {
        set_open(false);
        on_choose(value);
    }

    return (
        <>
            <Pressable
                onPress={() => set_open(true)}
                style={({ pressed }) => [styles.box, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityHint={hint ?? "Opens a list to choose from"}
            >
                {icon ? <Ionicons name={icon} size={18} color={COLORS.accent_deep} /> : null}
                <Text style={styles.box_text}>{label}</Text>
                <Ionicons name="chevron-down" size={14} color={COLORS.accent_deep} />
            </Pressable>

            <Modal visible={open} transparent animationType="fade" onRequestClose={() => set_open(false)}>
                {/* tapping outside the list closes it */}
                <Pressable style={styles.backdrop} onPress={() => set_open(false)} accessibilityLabel="Close">
                    {/* catches taps on the list's own background so they don't close it */}
                    <Pressable style={styles.sheet} onPress={() => {}} accessible={false}>
                        <View style={styles.title_row}>
                            <Text style={styles.title}>{label}</Text>
                            <Pressable onPress={() => set_open(false)} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
                                <Ionicons name="close" size={20} color={COLORS.text_muted} />
                            </Pressable>
                        </View>
                        <ScrollView style={styles.list} contentContainerStyle={styles.list_inner}>
                            {options.map((o) => (
                                <Pressable
                                    key={o.value}
                                    onPress={() => choose(o.value)}
                                    style={({ pressed }) => [styles.option, pressed && styles.option_pressed]}
                                    accessibilityRole="button"
                                >
                                    <Text style={styles.option_text}>{o.label}</Text>
                                </Pressable>
                            ))}
                        </ScrollView>
                    </Pressable>
                </Pressable>
            </Modal>
        </>
    );
}

const make_styles = ({ COLORS, EYEBROW, PANEL_SHADOW }) => StyleSheet.create({
    // only as wide as its words, but still tall enough to tap easily
    box: { alignSelf: "flex-start", minHeight: 44, paddingRight: 8, gap: 6, flexDirection: "row", alignItems: "center" },
    pressed: { opacity: 0.6 },
    box_text: { flexShrink: 1, fontFamily: FONTS.semibold, fontSize: 15, color: COLORS.accent_deep },
    backdrop: { flex: 1, backgroundColor: COLORS.backdrop, justifyContent: "center", padding: 24 },
    sheet: { maxHeight: "75%", backgroundColor: COLORS.surface_solid, borderRadius: RADIUS.panel, padding: 10, ...PANEL_SHADOW },
    title_row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 14, paddingTop: 10, paddingBottom: 8 },
    title: { ...EYEBROW, flexShrink: 1 },
    list: { flexGrow: 0 },
    list_inner: { paddingBottom: 4 },
    option: { minHeight: 54, paddingHorizontal: 14, borderRadius: RADIUS.card, justifyContent: "center" },
    option_pressed: { backgroundColor: COLORS.accent_tint },
    option_text: { fontFamily: FONTS.regular, fontSize: 18, color: COLORS.text },
});
