import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { BackHandler, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@react-native-vector-icons/ionicons";

import { FONTS, RADIUS } from "./theme.js";
import { useTheme, useThemedStyles } from "./ThemeContext.js";

const BUBBLE_W = 280;
const EDGE = 16;   // the bubble keeps this far from the screen's sides
const GAP = 8;     // between the icon and the bubble
const ARROW = 12;

const BubbleContext = createContext(null);

/**
 * Goes round the whole app (app/_layout.js) and draws the open bubble over everything, in the app's own window.
 * (A Modal is a separate window on Android, and the icon's place on the page didn't line up with it.)
 * Icons are measured in the same window as this view, so the bubble always points at its icon.
 */
export function InfoBubbleHost({ children })
{
    const styles = useThemedStyles(make_styles);
    const host = useRef(null);
    const [size, set_size] = useState({ width: 0, height: 0 });
    const [shown, set_shown] = useState(null);   // { text, x, y, w, h } while a bubble is open

    const show = useCallback((icon, text) =>
    {
        // both measured from the window's corner, which counts scrolling (the results pages scroll sideways);
        // measureLayout doesn't, and pointed past the icon on any page but the first
        host.current?.measureInWindow((hx, hy) =>
            icon?.measureInWindow((x, y, w, h) => set_shown({ text, x: x - hx, y: y - hy, w, h })));
    }, []);
    const close = useCallback(() => set_shown(null), []);
    const value = useMemo(() => ({ show, open_text: shown?.text ?? null }), [show, shown]);

    // Android's back button closes the bubble first
    useEffect(() =>
    {
        if (!shown)
            return;
        const sub = BackHandler.addEventListener("hardwareBackPress", () => { close(); return true; });
        return () => sub.remove();
    }, [shown, close]);

    let bubble = null;
    if (shown)
    {
        const { width, height } = size;
        const bubble_w = Math.min(BUBBLE_W, width - EDGE * 2);
        const centre = shown.x + shown.w / 2;
        const left = Math.min(Math.max(centre - bubble_w / 2, EDGE), width - EDGE - bubble_w);
        // below the icon, or above it when the icon is low on the screen
        const below = shown.y + shown.h / 2 < height * 0.6;
        const place = below ? { top: shown.y + shown.h + GAP } : { bottom: height - shown.y + GAP };
        const arrow_left = Math.min(Math.max(centre - left - ARROW / 2, RADIUS.card), bubble_w - RADIUS.card - ARROW);
        bubble = (
            <View style={[styles.bubble, { left, width: bubble_w }, place]}>
                <View style={[styles.arrow, below ? styles.arrow_top : styles.arrow_bottom, { left: arrow_left }]} />
                <Text style={styles.text}>{shown.text}</Text>
            </View>
        );
    }

    return (
        <BubbleContext.Provider value={value}>
            <View ref={host} collapsable={false} style={styles.host} onLayout={(e) => set_size(e.nativeEvent.layout)}>
                {/* while the bubble is open, screen readers only see the bubble */}
                <View style={styles.host} importantForAccessibility={shown ? "no-hide-descendants" : "auto"} accessibilityElementsHidden={!!shown}>
                    {children}
                </View>
                {shown ? (
                    // one tap anywhere closes it, the bubble included; nothing under it gets the tap
                    <Pressable
                        style={StyleSheet.absoluteFill}
                        onPress={close}
                        accessibilityViewIsModal
                        accessibilityRole="button"
                        accessibilityLabel={`${shown.text} Close`}
                    >
                        {bubble}
                    </Pressable>
                ) : null}
            </View>
        </BubbleContext.Provider>
    );
}

/**
 * A small "i" button that shows a short explanation in a bubble over everything, pointing at the button.
 * Needs InfoBubbleHost somewhere above it.
 *
 * @param {string} text - The explanation.
 * @param {string} label - What the button is read as, like "What workload difference means".
 */
export default function InfoBubble({ text, label })
{
    const { COLORS } = useTheme();
    const styles = useThemedStyles(make_styles);
    const { show, open_text } = useContext(BubbleContext);
    const icon = useRef(null);
    const open = open_text === text;

    return (
        <Pressable
            ref={icon}
            onPress={() => show(icon.current, text)}
            hitSlop={12}
            style={styles.button}
            accessibilityRole="button"
            accessibilityLabel={label}
        >
            <Ionicons name={open ? "information-circle" : "information-circle-outline"} size={20} color={COLORS.accent_deep} />
        </Pressable>
    );
}

const make_styles = ({ COLORS, CARD_SHADOW }) => StyleSheet.create({
    host: { flex: 1 },
    button: { padding: 2 },
    bubble: {
        position: "absolute", paddingHorizontal: 16, paddingVertical: 14, borderRadius: RADIUS.card,
        backgroundColor: COLORS.surface_solid, borderWidth: 1, borderColor: COLORS.glass_edge, ...CARD_SHADOW, elevation: 8,
    },
    // a small square turned on its corner, half tucked under the bubble, pointing at the icon
    arrow: {
        position: "absolute", width: ARROW, height: ARROW, transform: [{ rotate: "45deg" }],
        backgroundColor: COLORS.surface_solid, borderColor: COLORS.glass_edge,
    },
    arrow_top: { top: -ARROW / 2, borderTopWidth: 1, borderLeftWidth: 1 },
    arrow_bottom: { bottom: -ARROW / 2, borderBottomWidth: 1, borderRightWidth: 1 },
    text: { fontFamily: FONTS.regular, fontSize: 15, lineHeight: 21, color: COLORS.text },
});
