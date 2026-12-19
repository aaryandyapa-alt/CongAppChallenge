import { StyleSheet, Text, View } from "react-native";

import { ENTRANCE, EXIT, flow_order, routes_out } from "../lib/flow.js";
import { station_label } from "../lib/flow_checks.js";
import { FONTS, RADIUS } from "../components/theme.js";
import { useThemedStyles } from "../components/ThemeContext.js";

/**
 * The flow at a glance, read-only: the Entrance, each station in the order customers meet them, and the Exit, each
 * with where people go next. Boxes with problems get a red edge, and ones with values the AI guessed an amber one.
 * Used on the Your flow page and the Summary (until the map preview in step 5 of the branching plan).
 * It doesn't scroll by itself; put it inside the page's ScrollView.
 *
 * @param {object} form - The form (see lib/form_to_schema.js).
 * @param {object} errors - Problems from check_form (optional; none on a saved run).
 * @param {object} starred - The draft's starred paths (optional).
 */
export default function FlowPreview({ form, errors = {}, starred = {} })
{
    const styles = useThemedStyles(make_styles);
    const nodes = [ENTRANCE, ...flow_order(form), EXIT];

    // the problems and stars that belong to a box: its own fields, its routes out, and its station problems
    const mine = (map, id) => Object.keys(map).some((path) =>
        path.startsWith(`stations.${id}.`) || path.startsWith(`routes.${id}.`) || path.startsWith(`flow.${id}.`));

    return (
        <View style={styles.column}>
            {nodes.map((id) =>
            {
                const fixed = id === ENTRANCE || id === EXIT;
                const label = station_label(form, id);
                const sub = id === ENTRANCE ? "Everyone starts here" : id === EXIT ? "Everyone leaves here" : station_text(form.stations[id]);
                const routes = id === EXIT ? null : routes_text(form, id);
                const bad = mine(errors, id);
                const guessed = !bad && mine(starred, id);
                return (
                    <View
                        key={id}
                        style={[styles.box, fixed && styles.box_fixed, bad && styles.box_error, guessed && styles.box_starred]}
                        accessible
                        accessibilityLabel={`${label}. ${sub}.${routes ? ` ${routes}.` : ""}${bad ? " Has problems." : guessed ? " Has values to check." : ""}`}
                    >
                        <Text style={[styles.name, fixed && styles.text_fixed]} numberOfLines={1}>{label}</Text>
                        <Text style={[styles.detail, fixed && styles.detail_fixed]}>{sub}</Text>
                        {routes ? <Text style={[styles.routes, fixed && styles.detail_fixed]}>{routes}</Text> : null}
                    </View>
                );
            })}
        </View>
    );
}

// "2 workers · 3 min", or "Customer-led · 3 min"
function station_text(s)
{
    const workers = s.customer_led ? "Customer-led" : s.workers === 1 ? "1 worker" : `${s.workers ?? "–"} workers`;
    const minutes = typeof s.minutes === "number" && !Number.isNaN(s.minutes) ? s.minutes : "–";
    return `${workers}  ·  ${minutes} min`;
}

// "Goes to Food", or "Goes to Food 60%  ·  Clothes 40%" when there's a choice
function routes_text(form, from)
{
    const out = routes_out(form, from);
    if (out.length === 0)
        return "Goes nowhere yet";
    const percent = (p) => typeof p === "number" && !Number.isNaN(p) ? `${p}%` : "–%";
    const parts = out.map(([to, p]) => out.length > 1 ? `${station_label(form, to)} ${percent(p)}` : station_label(form, to));
    return `Goes to ${parts.join("  ·  ")}`;
}

const make_styles = ({ COLORS, CARD_SHADOW }) => StyleSheet.create({
    column: { gap: 10 },
    // glass cards, like the rest of the review pages
    box: {
        paddingHorizontal: 16, paddingVertical: 12, gap: 3, borderRadius: RADIUS.card,
        backgroundColor: COLORS.surface, borderWidth: 1.5, borderColor: COLORS.glass_edge, ...CARD_SHADOW,
    },
    // the fixed Entrance and Exit: solid ink, so they stand apart from the stations
    box_fixed: { backgroundColor: COLORS.text, borderColor: COLORS.text },
    box_error: { borderColor: COLORS.error },
    box_starred: { borderColor: COLORS.starred },
    name: { fontSize: 16, fontFamily: FONTS.bold, color: COLORS.text },
    text_fixed: { color: COLORS.background },
    detail: { fontFamily: FONTS.regular, fontSize: 14, color: COLORS.text_muted },
    detail_fixed: { color: COLORS.track },
    routes: { fontFamily: FONTS.medium, fontSize: 14, color: COLORS.text_secondary },
});
