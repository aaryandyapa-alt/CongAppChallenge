import { PlusJakartaSans_400Regular } from "@expo-google-fonts/plus-jakarta-sans/400Regular";
import { PlusJakartaSans_700Bold } from "@expo-google-fonts/plus-jakarta-sans/700Bold";
import { Skia } from "@shopify/react-native-skia";
import { Asset } from "expo-asset";
import { useEffect, useState } from "react";
import { Image } from "react-native";

/**
 * The app's font for the flow map's text. Skia draws the map's text itself, so it can't use the fonts expo-font
 * loaded for ordinary Text: it loads its own copy of the two weights the map uses, once, and keeps them.
 */

// the family name the map's text asks for
export const MAP_FONT = "PlusJakartaSans";

// undefined while loading; then the fonts, or null if they couldn't be loaded (the phone's own font is used then)
let loaded = undefined;
let loading = null;

/**
 * Where to read a font file from, as quickly as possible. In a real build it's inside the app (a resource name Skia
 * opens directly). While developing, it's on the computer's dev server, which took seconds over Wi-Fi; expo-font
 * has already saved a copy on the phone when the app started (app/_layout.js), so read that one instead.
 */
async function font_uri(file)
{
    const uri = Image.resolveAssetSource(file).uri;
    if (!/^https?:/.test(uri))
        return uri;
    const asset = Asset.fromModule(file);
    if (!asset.localUri)
        await asset.downloadAsync();
    return asset.localUri ?? uri;
}

function load()
{
    if (loading === null)
    {
        loading = Promise.all([PlusJakartaSans_400Regular, PlusJakartaSans_700Bold].map((file) =>
            font_uri(file).then((uri) => Skia.Data.fromURI(uri)).then((data) => Skia.Typeface.MakeFreeTypeFaceFromData(data))))
            .then((faces) =>
            {
                const fonts = Skia.TypefaceFontProvider.Make();
                for (const face of faces)
                {
                    if (face)
                        fonts.registerFont(face, MAP_FONT);
                }
                loaded = fonts;
            })
            .catch(() =>
            {
                loaded = null;
            });
    }
    return loading;
}

/**
 * Starts loading the map's fonts in the background, so they're ready before the map is first opened. Called once
 * the app's own fonts have loaded (app/_layout.js).
 */
export function preload_map_fonts()
{
    load();
}

/**
 * The map's fonts: undefined until they're ready (draw no text yet), then fonts for Skia.ParagraphBuilder.Make, or
 * null when they failed to load (the builder then uses the phone's own font).
 */
export function useMapFonts()
{
    const [fonts, set_fonts] = useState(loaded);
    useEffect(() =>
    {
        if (fonts !== undefined)
            return undefined;
        let on = true;
        load().then(() =>
        {
            if (on)
                set_fonts(loaded);
        });
        return () =>
        {
            on = false;
        };
    }, [fonts]);
    return fonts;
}
