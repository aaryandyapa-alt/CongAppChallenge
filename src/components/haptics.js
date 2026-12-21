import * as Haptics from "expo-haptics";
import { Platform } from "react-native";

/**
 * The app's small vibrations, one word for each kind of moment, so they feel the same everywhere.
 * Android uses its own haptic effects (performAndroidHapticsAsync, which follow the phone's touch feedback setting and
 * need no vibrate permission); iOS uses its Taptic Engine. Failures (an old phone, Low Power Mode) are ignored: a
 * missing buzz never matters.
 *
 *   tick    something under the finger changed (a page dot, a box to drop onto, the bin)
 *   lift    a box is picked up
 *   drop    it's put down somewhere
 *   add     something was added: a route, or a station put between two others
 *   remove  something was taken away: a route, or a station dropped on the bin
 *   no      that can't be done (a route that would make a loop)
 */
const ANDROID = {
    tick: Haptics.AndroidHaptics.Segment_Tick,
    lift: Haptics.AndroidHaptics.Drag_Start,
    drop: Haptics.AndroidHaptics.Gesture_End,
    add: Haptics.AndroidHaptics.Confirm,
    remove: Haptics.AndroidHaptics.Toggle_Off,
    no: Haptics.AndroidHaptics.Reject,
};

const IOS = {
    tick: () => Haptics.selectionAsync(),
    lift: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light),
    drop: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft),
    add: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light),
    remove: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium),
    no: () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning),
};

export function buzz(kind)
{
    try
    {
        const done = Platform.OS === "android" ? Haptics.performAndroidHapticsAsync(ANDROID[kind]) : IOS[kind]();
        done?.catch?.(() => {});
    }
    catch
    {
        // no haptics here: nothing to do
    }
}
