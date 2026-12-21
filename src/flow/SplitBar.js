import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";

import { RADIUS } from "../components/theme.js";
import { useTheme, useThemedStyles } from "../components/ThemeContext.js";
import { split_segments } from "../lib/flow_motion.js";

// how long a segment takes to grow or shrink after a percentage changes
const GROW_MS = 220;

/**
 * A thin bar above a station's route percentages (in its details sheet): one segment per route, in the same order as
 * the rows below, filling the track towards 100%. Each segment has its route's colour (see route_colour), which the
 * matching row's name pill takes too. Gaps show what's left to place; past 100% the bar gets a red outline.
 * Segments grow and shrink smoothly as the numbers change (straight away with Reduce Motion on).
 *
 * @param {(number|null)[]} values - Each route's percentage, as typed (blank is null).
 */
export default function SplitBar({ values })
{
    const styles = useThemedStyles(make_styles);
    const { COLORS } = useTheme();
    const [width, set_width] = useState(0);
    const { segments, total, over } = split_segments(values);
    const spoken = over
        ? `The percentages add up to ${total}%, more than 100%`
        : total >= 100 ? "The percentages add up to 100%" : `${total}% placed, ${Number((100 - total).toFixed(3))}% left`;

    return (
        <View
            style={styles.track}
            onLayout={(e) => set_width(e.nativeEvent.layout.width)}
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel={spoken}
        >
            {width > 0 ? segments.map((s, i) => (
                <Segment key={i} start={s.start * width} size={s.size * width} colour={route_colour(COLORS, i)} styles={styles} />
            )) : null}
            {over ? <View style={styles.over} /> : null}
        </View>
    );
}

// the colour of a station's i-th route out, in its split bar and on the dot by its row
export function route_colour(COLORS, i)
{
    return COLORS.route_series[i % COLORS.route_series.length];
}

function Segment({ start, size, colour, styles })
{
    const left = useSharedValue(start);
    const w = useSharedValue(0);
    useEffect(() =>
    {
        const timing = { duration: GROW_MS, easing: Easing.out(Easing.cubic) };
        left.set(withTiming(start, timing));
        w.set(withTiming(size, timing));
    }, [start, size, left, w]);
    // a hairline gap between segments, so two next to each other read as two
    const style = useAnimatedStyle(() => ({ left: left.get(), width: Math.max(0, w.get() - GAP) }));
    return <Animated.View style={[styles.segment, { backgroundColor: colour }, style]} />;
}

const GAP = 2;

const make_styles = ({ COLORS }) => StyleSheet.create({
    track: { height: 10, borderRadius: RADIUS.pill, backgroundColor: COLORS.track, overflow: "hidden", marginBottom: 14 },
    segment: { position: "absolute", top: 0, bottom: 0 },
    // drawn over the segments, so they keep their colours
    over: { ...StyleSheet.absoluteFill, borderRadius: RADIUS.pill, borderWidth: 2, borderColor: COLORS.error },
});
