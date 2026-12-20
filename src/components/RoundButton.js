import { router } from "expo-router";
import { Pressable, StyleSheet, View } from "react-native";
import { Ionicons } from "@react-native-vector-icons/ionicons";

import Gradient from "./Gradient.js";
import { useTheme, useThemedStyles } from "./ThemeContext.js";

const SIZE = 44;
const RING = 2;     // thickness of the danger button's red outline

/**
 * A round icon button for the top corners of a screen (back, home), in place of a header bar.
 *
 * @param {string} icon - An Ionicons name.
 * @param {Function} on_press
 * @param {string} label - What a screen reader says.
 * @param {string} hint - A longer screen reader explanation (optional).
 * @param {boolean} disabled - Faded and ignores taps (optional).
 * @param {boolean} danger - A red icon inside a red gradient ring (like OutlineButton's danger one), for buttons that
 *     delete something (optional).
 */
export default function RoundButton({ icon, on_press, label, hint, disabled = false, danger = false })
{
    const { COLORS } = useTheme();
    const styles = useThemedStyles(make_styles);
    return (
        <Pressable
            onPress={on_press}
            disabled={disabled}
            hitSlop={6}
            style={({ pressed }) => [styles.button, pressed && styles.pressed, disabled && styles.disabled]}
            accessibilityRole="button"
            accessibilityState={{ disabled: disabled }}
            accessibilityLabel={label}
            accessibilityHint={hint}
        >
            {danger ? (
                // the ring is the gradient showing in the RING-wide gap around a solid inner circle
                <Gradient name="outline_danger" style={styles.ring}>
                    <View style={styles.inner}>
                        <Ionicons name={icon} size={22} color={COLORS.error} />
                    </View>
                </Gradient>
            ) : (
                <Ionicons name={icon} size={24} color={COLORS.accent_text} />
            )}
        </Pressable>
    );
}

/**
 * The back arrow: the same as the phone's back button or swipe (screens that block going back still get to catch it).
 */
export function BackButton()
{
    return <RoundButton icon="arrow-back" on_press={() => router.back()} label="Back" />;
}

const make_styles = ({ COLORS, CARD_SHADOW }) => StyleSheet.create({
    // a frosted glass circle with a bright edge
    button: {
        width: SIZE, height: SIZE, borderRadius: SIZE / 2, alignItems: "center", justifyContent: "center",
        backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.glass_edge, ...CARD_SHADOW,
    },
    pressed: { opacity: 0.7 },
    disabled: { opacity: 0.4 },
    ring: { width: SIZE, height: SIZE, borderRadius: SIZE / 2, padding: RING, overflow: "hidden" },
    inner: { flex: 1, borderRadius: SIZE / 2, alignItems: "center", justifyContent: "center", backgroundColor: COLORS.surface_solid },
});
