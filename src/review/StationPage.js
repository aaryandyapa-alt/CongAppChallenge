import { TextInput, StyleSheet } from "react-native";

import LevelPicker, { VARIANCE_OPTIONS } from "../components/LevelPicker.js";
import NumberInput from "../components/NumberInput.js";
import StarredField from "../components/StarredField.js";
import { field_status } from "../state/DraftRunContext.js";
import { FONTS, RADIUS } from "../components/theme.js";
import { useTheme, useThemedStyles } from "../components/ThemeContext.js";

export const STATION_TYPE_OPTIONS = [
    { value: "staffed", label: "Staffed: workers help each customer" },
    { value: "customer_led", label: "Customer-led: customers do it themselves" },
];
const PRO_STATION_TYPE_OPTIONS = [
    { value: "staffed", label: "Staffed" },
    { value: "customer_led", label: "Customer-led" },
];
export const DISTRIBUTION_OPTIONS = [
    { value: "lognormal", label: "Lognormal" },
    { value: "exponential", label: "Exponential" },
];

/**
 * One station's boxes. id is its key in form.stations (like "s2").
 * Workers only show for staffed stations; customer-led stations are stored as workers: 0.
 */
export default function StationPage({ draft, errors, edit_field, id })
{
    const { STARRED_BOX } = useTheme();
    const styles = useThemedStyles(make_styles);
    const s = draft.form.stations[id];
    const pro = draft.mode === "pro";
    const p = `stations.${id}.`;
    const status = (name) => field_status(draft, errors, p + name);
    const edit = (name, v) => edit_field(p + name, v);

    return (
        <>
            <StarredField label="Station name" {...status("name")}>
                <TextInput
                    style={[styles.name_box, status("name").starred && STARRED_BOX, errors[p + "name"] && styles.name_box_error]}
                    value={s.name}
                    onChangeText={(v) => edit("name", v)}
                    placeholder="For example: Intake"
                    maxLength={40}
                    accessibilityLabel="Station name"
                />
            </StarredField>

            <StarredField label={pro ? "Station type" : "Who does the work at this station?"} {...status("customer_led")}>
                <LevelPicker
                    label="Station type"
                    options={pro ? PRO_STATION_TYPE_OPTIONS : STATION_TYPE_OPTIONS}
                    value={s.customer_led ? "customer_led" : "staffed"}
                    on_change={(v) => edit("customer_led", v === "customer_led")}
                />
            </StarredField>

            {s.customer_led ? null : (
                <StarredField label={pro ? "Workers" : "How many workers are here?"} {...status("workers")}>
                    <NumberInput label="Workers at this station" whole suffix={pro ? null : "workers"} value={s.workers} on_change={(v) => edit("workers", v)} has_error={!!errors[p + "workers"]} />
                </StarredField>
            )}

            <StarredField label={pro ? "Mean time at station" : "On average, how long does each customer spend here?"} {...status("minutes")}>
                <NumberInput label="Average minutes" suffix="mins" value={s.minutes} on_change={(v) => edit("minutes", v)} has_error={!!errors[p + "minutes"]} />
            </StarredField>

            {pro ? (
                <>
                    <StarredField label="Time distribution" {...status("distribution")}>
                        <LevelPicker label="Distribution" options={DISTRIBUTION_OPTIONS} value={s.distribution} on_change={(v) => edit("distribution", v)} has_error={!!errors[p + "distribution"]} />
                    </StarredField>
                    {/* exponential's spread is fixed, so it has no stddev */}
                    {s.distribution === "lognormal" ? (
                        <StarredField label="Standard deviation" {...status("stddev")}>
                            <NumberInput label="Standard deviation" suffix="mins" value={s.stddev} on_change={(v) => edit("stddev", v)} has_error={!!errors[p + "stddev"]} />
                        </StarredField>
                    ) : null}
                </>
            ) : (
                <StarredField label="Does that time vary much from customer to customer?" {...status("variance_level")}>
                    <LevelPicker label="How much the time varies" options={VARIANCE_OPTIONS} value={s.variance_level} on_change={(v) => edit("variance_level", v)} has_error={!!errors[p + "variance_level"]} />
                </StarredField>
            )}
        </>
    );
}

const make_styles = ({ COLORS }) => StyleSheet.create({
    name_box: {
        minHeight: 48, paddingHorizontal: 12,
        borderWidth: 1.5, borderColor: COLORS.border, borderRadius: RADIUS.input,
        fontFamily: FONTS.regular, fontSize: 18, color: COLORS.text, backgroundColor: COLORS.surface,
    },
    // same width as normal so the box doesn't change while typing (see NumberInput)
    name_box_error: { borderColor: COLORS.error },
});
