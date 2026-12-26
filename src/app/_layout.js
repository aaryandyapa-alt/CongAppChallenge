// each weight on its own, so only these six font files go into the app (not all fourteen)
import { PlusJakartaSans_400Regular } from "@expo-google-fonts/plus-jakarta-sans/400Regular";
import { PlusJakartaSans_400Regular_Italic } from "@expo-google-fonts/plus-jakarta-sans/400Regular_Italic";
import { PlusJakartaSans_500Medium } from "@expo-google-fonts/plus-jakarta-sans/500Medium";
import { PlusJakartaSans_600SemiBold } from "@expo-google-fonts/plus-jakarta-sans/600SemiBold";
import { PlusJakartaSans_700Bold } from "@expo-google-fonts/plus-jakarta-sans/700Bold";
import { PlusJakartaSans_800ExtraBold } from "@expo-google-fonts/plus-jakarta-sans/800ExtraBold";
import { useFonts } from "expo-font";
import { DarkTheme, DefaultTheme, ThemeProvider as NavigationThemeProvider, Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import * as SystemUI from "expo-system-ui";
import { useEffect, useMemo } from "react";
import { StyleSheet } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";

import { preload_map_fonts } from "../flow/map_fonts.js";
import { DraftRunProvider } from "../state/DraftRunContext.js";
import { SettingsProvider, useSettings } from "../state/SettingsContext.js";
import { InfoBubbleHost } from "../components/InfoBubble.js";
import { ThemeProvider, useTheme } from "../components/ThemeContext.js";

// keep the splash screen up until the fonts are in, so text never flashes in the phone's own font first
SplashScreen.preventAutoHideAsync();

// the navigator, inside the providers so it can use the current theme
function AppStack()
{
    const { COLORS, dark } = useTheme();
    const { loaded } = useSettings();

    // hide the splash screen once the saved settings are in, so someone who chose Dark goes straight into dark mode
    // (the app starts drawing in the default Light until then). Loading the settings always finishes, even without a file.
    useEffect(() =>
    {
        if (loaded)
            SplashScreen.hideAsync();
    }, [loaded]);

    // The navigator has its own theme, whose white background showed for a moment between screens (a white flash
    // in dark mode). Give it the page color, and the phone's window behind the app too.
    const navigation_theme = useMemo(() =>
    {
        const base = dark ? DarkTheme : DefaultTheme;
        return {
            ...base,
            colors: { ...base.colors, background: COLORS.background, card: COLORS.background, text: COLORS.text, border: COLORS.divider, primary: COLORS.accent_text },
        };
    }, [COLORS, dark]);

    useEffect(() =>
    {
        SystemUI.setBackgroundColorAsync(COLORS.background);
    }, [COLORS]);

    return (
        <NavigationThemeProvider value={navigation_theme}>
            {/* light status bar icons on the dark theme, dark ones on the light theme */}
            <StatusBar style={dark ? "light" : "dark"} />
            {/* no header bars: each screen draws its own top (TopBar, BrandHeader, or Review's top),
                and the loading screens have none */}
            <Stack
                screenOptions={{
                    headerShown: false,
                    // the page color behind any screen that doesn't set its own background
                    contentStyle: { backgroundColor: COLORS.background },
                }}
            />
        </NavigationThemeProvider>
    );
}

// root navigator: the tabs, with every other screen pushed on top of them
// the providers are outside the stack so the settings, theme and draft run are shared by every screen
export default function RootLayout()
{
    // the names here are the fontFamily values in FONTS (theme.js)
    const [loaded, error] = useFonts({
        PlusJakartaSans_400Regular,
        PlusJakartaSans_400Regular_Italic,
        PlusJakartaSans_500Medium,
        PlusJakartaSans_600SemiBold,
        PlusJakartaSans_700Bold,
        PlusJakartaSans_800ExtraBold,
    });

    // then the flow map's own copy of the font (Skia draws its text), in the background, so it's ready long before
    // anyone opens the map
    useEffect(() =>
    {
        if (loaded || error)
            preload_map_fonts();
    }, [loaded, error]);

    // the splash screen stays up until the fonts are in (or fail to load: then carry on in the phone's font),
    // and then until the saved settings are in (AppStack hides it)
    if (!loaded && !error)
        return null;

    // the gesture handler's root (for the flow editor's map) goes round everything, so any screen can use gestures
    return (
        <GestureHandlerRootView style={StyleSheet.absoluteFill}>
            <SettingsProvider>
                <ThemeProvider>
                    <DraftRunProvider>
                        {/* info bubbles (components/InfoBubble.js) are drawn over every screen from here */}
                        <InfoBubbleHost>
                            <AppStack />
                        </InfoBubbleHost>
                    </DraftRunProvider>
                </ThemeProvider>
            </SettingsProvider>
        </GestureHandlerRootView>
    );
}
