import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, PixelRatio, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { GestureDetector, useCompetingGestures, usePanGesture, usePinchGesture, useTapGesture } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useDerivedValue, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Canvas, Circle, DashPathEffect, FontWeight, Group, Line, Paragraph, Path, Points, RoundedRect, Skia, vec } from "@shopify/react-native-skia";
import { scheduleOnRN } from "react-native-worklets";
import { Ionicons } from "@react-native-vector-icons/ionicons";

import { ENTRANCE, EXIT, route_targets, routes_out, station_ids, visit_shares } from "../lib/flow.js";
import { station_label } from "../lib/flow_checks.js";
import { box_at, box_list, box_name_room, box_size, box_text_place, BOX_PAD, clamp_offset, END_W, line_under, map_bounds, NO_PLAN, node_positions, route_plans, route_shape, STATION_W } from "../lib/flow_geometry.js";
import { useDraftRun } from "../state/DraftRunContext.js";
import { useSettings } from "../state/SettingsContext.js";
import RoundButton from "../components/RoundButton.js";
import { FONTS, RADIUS } from "../components/theme.js";
import { useTheme, useThemedStyles } from "../components/ThemeContext.js";
import { routes_text, station_text } from "./FlowPreview.js";
import { MAP_FONT, useMapFonts } from "./map_fonts.js";

/**
 * The flow editor's Map view (app/flow-editor.js): the Entrance, the stations and the Exit as boxes, with a line for
 * each route (thicker for more customers, once the flow has no problems).
 *
 *   Tap a box             selects it: its lines stand out, its percentages show, and a + handle appears at its side
 *   Tap it again          opens its details sheet (not the Exit)
 *   Drag the + handle     onto a box: adds a route there (green), or removes the route if there is one (red)
 *   Tap the +, then a box does the same without dragging
 *   Drag a station        moves it; onto the bin at the bottom removes it; held on a line for a moment (the line
 *                         lights up), dropping puts it in between that line's ends (Settings can turn that off)
 *   Drag the Entrance or Exit   moves it (they can't be removed or put between)
 *   Drag the background   scrolls the map (over a grid of dots, so it's clear it moves)
 *   Pinch, or the + / - buttons at the bottom right, zooms out (down to MIN_ZOOM) and back in (to MAX_ZOOM)
 *
 * The whole map (dots, lines, percentages, boxes, the + handle) is drawn by Skia in one canvas, so it all moves
 * together in the same frame and stays sharp at any zoom. (Lines drawn by Skia under boxes that were ordinary views
 * fell a frame behind them while zooming.) Everything that's dragged moves on the UI thread (Reanimated); the draft
 * only changes when it's dropped, so a drag is one Undo step. One pan and one tap gesture cover the whole map and
 * work out for themselves what's under the finger, so nested gestures never fight over a touch.
 *
 * Screen readers: while one is on, each box also gets an invisible button over it that opens its sheet; the List
 * view and the sheet's dropdowns do everything else.
 *
 * @param {object} form, errors, starred - As for FlowPreview.
 * @param {Function} on_open - Called with "entrance" or a station id to open its sheet.
 * @param {number} bottom_room - How much of the bottom the editor's floating bar covers.
 * @param {Function} on_dragging - Called with true when a station starts being dragged and false when it's dropped
 *                                 (the editor hides its bar, as the bin takes its place).
 * @param {object} ref - Gets { centre() }: the map point in the middle of what's showing (where Add station puts one).
 * @param {boolean} read_only - Only for looking (a saved run or a results setup, app/run-map.js): the map scrolls and
 *                              zooms, and tapping a box only selects it (its lines stand out, its percentages show).
 * @param {object} notes - By station id, { text, changed }: shown under the station's name instead of its minutes
 *                         and workers (a results setup's workers), and a changed one stands out in lime (optional).
 * @param {number} top_room - How much of the top is covered (the editor's Map / List switch).
 */
export default function FlowMap({ form, errors = {}, starred = {}, on_open, bottom_room = 0, on_dragging, ref, read_only = false, notes = null, top_room = TOP_ROOM })
{
    const { COLORS, CARD_SHADOW } = useTheme();
    const styles = useThemedStyles(make_styles);
    const insets = useSafeAreaInsets();
    const { settings } = useSettings();
    const fonts = useMapFonts();
    const reader = useScreenReader();
    // the boxes' and handle's soft shadow, as the cards' (CARD_SHADOW), for Skia
    const shadow = useMemo(() => skia_shadow(CARD_SHADOW.boxShadow), [CARD_SHADOW]);
    // text grows with the phone's font size, up to 1.2 times (as maxFontSizeMultiplier does for ordinary text)
    const font_scale = Math.min(PixelRatio.getFontScale(), 1.2);
    const { move_station, insert_station, add_route, remove_route, remove_station } = useDraftRun();

    const positions = useMemo(() => node_positions(form), [form]);
    const boxes = useMemo(() => box_list(positions), [positions]);
    const bounds = useMemo(() => map_bounds(positions), [positions]);
    // how each line is drawn: spread along box edges, and round boxes in the way (kept while something's dragged)
    const plans = useMemo(() => route_plans(form, positions), [form, positions]);
    // the map and a little room round it: the area of the screen readers' layer (the map itself is drawn by Skia on a
    // canvas the size of the view)
    const frame = useMemo(() =>
    {
        const l = Math.floor(bounds.left - FRAME_PAD);
        const t = Math.floor(bounds.top - FRAME_PAD);
        return { l: l, t: t, w: Math.ceil(bounds.right + FRAME_PAD) - l, h: Math.ceil(bounds.bottom + FRAME_PAD) - t };
    }, [bounds]);

    const [size, set_size] = useState(null);
    const [selected, set_selected] = useState(null);
    // tap-then-tap connecting: the box whose + was tapped
    const [connect_from, set_connect_from] = useState(null);
    // while dragging: the station, whether it's over the bin, and the line it would go on
    const [dragging, set_dragging] = useState(null);
    const [over_bin, set_over_bin] = useState(false);
    const [insert_target, set_insert_target] = useState(null);
    // while dragging the + handle: { from, to, kind } where kind is "add", "remove" or "no" (to is null over nothing)
    const [link, set_link] = useState(null);
    // a short message at the top, like "That would make a loop"
    const [notice, set_notice] = useState(null);
    // the zoom once a pinch or a zoom button has finished, for greying out the buttons at the ends
    const [zoom_level, set_zoom_level] = useState(1);

    // a selected box that's gone (Undo, or removed in its sheet) is just not selected
    const sel = selected !== null && selected in positions ? selected : null;
    const handle = !read_only && sel !== null && sel !== EXIT && dragging === null && connect_from === null ? sel : null;

    // --- shared with the UI thread ---
    const pos = useSharedValue(positions);
    const box_sv = useSharedValue(boxes);
    const handle_sv = useSharedValue("");
    // the map's offset on screen and its zoom: a map point (x, y) is drawn at (x * zoom + tx, y * zoom + ty)
    const tx = useSharedValue(0);
    const ty = useSharedValue(0);
    const zoom = useSharedValue(1);
    // what scrolling is kept within: the map's edges and the view's size (see clamp_offset)
    const fit = useSharedValue({ left: 0, right: 0, top: 0, bottom: 0, w: 0, h: 0, top_room: TOP_ROOM, bottom_room: 0 });
    const pinch_from = useSharedValue(1);
    const pinch_x = useSharedValue(0);
    const pinch_y = useSharedValue(0);
    // how many fingers the pinch had at its last update
    const pinch_n = useSharedValue(2);
    const mode = useSharedValue("");
    const cand = useSharedValue("");
    const start_x = useSharedValue(0);
    const start_y = useSharedValue(0);
    const drag_id = useSharedValue("");
    const dx = useSharedValue(0);
    const dy = useSharedValue(0);
    const link_from = useSharedValue("");
    const link_x = useSharedValue(0);
    const link_y = useSharedValue(0);
    // read_only, for the gestures: every drag scrolls the map
    const locked = useSharedValue(read_only);

    useLayoutEffect(() =>
    {
        pos.set(positions);
        box_sv.set(boxes);
    }, [positions, boxes, pos, box_sv]);
    useEffect(() => locked.set(read_only), [read_only, locked]);
    useEffect(() => handle_sv.set(handle ?? ""), [handle, handle_sv]);

    // how far the map can scroll: it can't be pushed off the screen, and its top and bottom stay clear of the
    // Map / List switch and the floating bar. The first time it's shown, the Entrance starts at the top, centred.
    const placed = useRef(false);
    useEffect(() =>
    {
        if (size === null)
            return;
        const f = { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom, w: size.w, h: size.h, top_room: top_room, bottom_room: bottom_room + 12 };
        fit.set(f);
        const z = zoom.get();
        const start = placed.current ? { x: tx.get(), y: ty.get() } : { x: size.w / 2 - positions[ENTRANCE].x * z, y: top_room - bounds.top * z };
        placed.current = true;
        const c = clamp_offset(f, z, start.x, start.y);
        tx.set(c.x);
        ty.set(c.y);
    }, [size, bounds, top_room, bottom_room, positions, fit, zoom, tx, ty]);

    useImperativeHandle(ref, () => ({
        // the map point in the middle of what's showing, between the switch at the top and the bar at the bottom
        centre: () => size === null
            ? { x: positions[ENTRANCE].x, y: positions[ENTRANCE].y + 120 }
            : { x: (size.w / 2 - tx.get()) / zoom.get(), y: ((top_room + size.h - bottom_room) / 2 - ty.get()) / zoom.get() },
    }), [size, top_room, bottom_room, positions, tx, ty, zoom]);

    // --- what happens on the JS thread ---
    // live copies of the drag state, read by handlers that can run before React has re-rendered
    const live = useRef({ link: null, insert: null, insert_key: "", bin: false, timer: null });
    const notice_timer = useRef(null);
    useEffect(() => () =>
    {
        clearTimeout(live.current.timer);
        clearTimeout(notice_timer.current);
    }, []);

    function show_notice(text)
    {
        set_notice(text);
        clearTimeout(notice_timer.current);
        notice_timer.current = setTimeout(() => set_notice(null), 2500);
    }

    // what a route from -> to would do: "remove" it (it's there), "add" it, or "no" (a loop, or into itself)
    const link_kind = (from, to) =>
        to in (form.routes[from] ?? {}) ? "remove" : route_targets(form, from).includes(to) ? "add" : "no";

    function toggle_route(from, to)
    {
        const kind = link_kind(from, to);
        if (kind === "remove")
            remove_route(from, to);
        else if (kind === "add")
            add_route(from, to);
        else
            show_notice(no_route_text(to));
    }

    // the zoom buttons: zoom by factor round the middle of what's showing, smoothly
    function zoom_by(factor)
    {
        const z0 = zoom.get();
        const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z0 * factor));
        if (size === null || Math.abs(z - z0) < 0.001)
            return;
        const cx = size.w / 2;
        const cy = (top_room + size.h - bottom_room) / 2;
        const wx = (cx - tx.get()) / z0;
        const wy = (cy - ty.get()) / z0;
        const c = clamp_offset(fit.get(), z, cx - wx * z, cy - wy * z);
        const timing = { duration: 180 };
        zoom.set(withTiming(z, timing));
        tx.set(withTiming(c.x, timing));
        ty.set(withTiming(c.y, timing));
        set_zoom_level(z);
    }

    function clear_insert()
    {
        clearTimeout(live.current.timer);
        live.current.insert = null;
        live.current.insert_key = "";
        set_insert_target(null);
    }

    // where the bin is, in map-view points (it's only shown while dragging)
    const bin_centre = () => ({ x: (size?.w ?? 0) / 2, y: (size?.h ?? 0) - Math.max(insets.bottom, 12) - 16 - BIN / 2 });

    const handlers = useRef({});
    useLayoutEffect(() =>
    {
        handlers.current = {
            tap(x, y)
            {
                const z = zoom.get();
                const wx = (x - tx.get()) / z;
                const wy = (y - ty.get()) / z;
                // only for looking: a tap selects a box, or lets go of it
                if (read_only)
                {
                    const hit = box_at(boxes, wx, wy, 4 / z);
                    set_selected(hit === sel ? null : hit);
                    return;
                }
                if (handle !== null && near_handle(positions[handle], handle, wx, wy, tx.get(), z, size?.w ?? 0))
                {
                    set_connect_from(handle);
                    return;
                }
                const hit = box_at(boxes, wx, wy, 4 / z);
                if (connect_from !== null)
                {
                    if (hit !== null && hit !== connect_from)
                        toggle_route(connect_from, hit);
                    set_connect_from(null);
                    return;
                }
                if (hit === null)
                    set_selected(null);
                else if (hit === sel && hit !== EXIT)
                    on_open(hit);
                else
                    set_selected(hit);
            },
            drag_start(id)
            {
                set_dragging(id);
                set_selected(null);
                set_connect_from(null);
                // the bin only shows for stations: the Entrance and Exit can't be removed
                if (id !== ENTRANCE && id !== EXIT)
                    on_dragging?.(true);
            },
            drag_move(id, cx, cy, fx, fy)
            {
                if (id === ENTRANCE || id === EXIT)
                    return;
                const b = bin_centre();
                const over = Math.hypot(fx - b.x, fy - b.y) < BIN_REACH;
                if (over !== live.current.bin)
                {
                    live.current.bin = over;
                    set_over_bin(over);
                    if (over)
                        tick();
                }
                const target = over || !settings["drop_on_line"] ? null : line_under(form, positions, id, { x: cx, y: cy }, plans);
                const key = target ? `${target.from}>${target.to}` : "";
                if (key === live.current.insert_key)
                    return;
                clear_insert();
                live.current.insert_key = key;
                // only after the box has rested on the line for a moment, so passing over lines does nothing
                if (target)
                {
                    live.current.timer = setTimeout(() =>
                    {
                        live.current.insert = target;
                        set_insert_target(target);
                        tick();
                    }, DWELL);
                }
            },
            drag_drop(id, x, y)
            {
                const over = live.current.bin;
                const target = live.current.insert;
                handlers.current.drag_end();
                const spot = { x: Math.round(x), y: Math.round(y) };
                if (over && id !== ENTRANCE && id !== EXIT)
                    remove_station(id);
                else if (target !== null)
                    insert_station(id, target.from, target.to, spot);
                else
                    move_station(id, spot);
            },
            drag_end()
            {
                clear_insert();
                live.current.bin = false;
                set_over_bin(false);
                set_dragging(null);
                on_dragging?.(false);
            },
            link_move(from, wx, wy)
            {
                const hit = box_at(boxes, wx, wy, 6 / zoom.get());
                const next = hit === null || hit === from ? { from: from, to: null, kind: null } : { from: from, to: hit, kind: link_kind(from, hit) };
                const prev = live.current.link;
                if (prev && prev.to === next.to)
                    return;
                live.current.link = next;
                set_link(next);
                if (next.to !== null)
                    tick();
            },
            zoomed(z)
            {
                set_zoom_level(z);
            },
            link_cancel()
            {
                live.current.link = null;
                set_link(null);
            },
            link_drop()
            {
                const l = live.current.link;
                live.current.link = null;
                set_link(null);
                if (l && l.to !== null)
                    toggle_route(l.from, l.to);
            },
        };
    });
    // one function that never changes, so the gesture's worklets can always reach the latest handlers
    const on_js = useCallback((name, a, b, c, d, e) => handlers.current[name]?.(a, b, c, d, e), []);

    // --- gestures ---
    const pan = usePanGesture({
        minDistance: 6,
        // two fingers are a pinch
        maxPointers: 1,
        onBegin: (e) =>
        {
            "worklet";
            const z = zoom.get();
            const wx = (e.x - tx.get()) / z;
            const wy = (e.y - ty.get()) / z;
            // only for looking: every drag scrolls the map
            if (locked.get())
            {
                mode.set("canvas");
                start_x.set(tx.get());
                start_y.set(ty.get());
                return;
            }
            const h = handle_sv.get();
            const hp = h === "" ? undefined : pos.get()[h];
            if (hp !== undefined && near_handle(hp, h, wx, wy, tx.get(), z, fit.get().w))
            {
                mode.set("link");
                link_x.set(wx);
                link_y.set(wy);
                cand.set(h);
                return;
            }
            const hit = box_at(box_sv.get(), wx, wy, 4 / z);
            if (hit !== null)
            {
                mode.set("node");
                cand.set(hit);
                return;
            }
            mode.set("canvas");
            start_x.set(tx.get());
            start_y.set(ty.get());
        },
        onActivate: () =>
        {
            "worklet";
            if (mode.get() === "node")
            {
                dx.set(0);
                dy.set(0);
                drag_id.set(cand.get());
                scheduleOnRN(on_js, "drag_start", cand.get());
            }
            else if (mode.get() === "link")
            {
                link_from.set(cand.get());
                scheduleOnRN(on_js, "link_move", cand.get(), link_x.get(), link_y.get());
            }
        },
        onUpdate: (e) =>
        {
            "worklet";
            const m = mode.get();
            if (m === "node")
            {
                const id = drag_id.get();
                const p = pos.get()[id];
                // the finger moves in screen points; the box moves that far on the map at this zoom
                const z = zoom.get();
                dx.set(e.translationX / z);
                dy.set(e.translationY / z);
                if (p !== undefined)
                    scheduleOnRN(on_js, "drag_move", id, p.x + e.translationX / z, p.y + e.translationY / z, e.x, e.y);
            }
            else if (m === "link")
            {
                const z = zoom.get();
                const wx = (e.x - tx.get()) / z;
                const wy = (e.y - ty.get()) / z;
                link_x.set(wx);
                link_y.set(wy);
                scheduleOnRN(on_js, "link_move", link_from.get(), wx, wy);
            }
            else if (m === "canvas")
            {
                const c = clamp_offset(fit.get(), zoom.get(), start_x.get() + e.translationX, start_y.get() + e.translationY);
                tx.set(c.x);
                ty.set(c.y);
            }
        },
        onDeactivate: (e) =>
        {
            "worklet";
            const m = mode.get();
            if (m === "node")
            {
                const id = drag_id.get();
                const p = pos.get()[id];
                if (p !== undefined && !e.canceled)
                {
                    // the box stays where it was let go straight away, without waiting for the draft to catch up
                    const x = p.x + dx.get();
                    const y = p.y + dy.get();
                    pos.set({ ...pos.get(), [id]: { x: x, y: y } });
                    scheduleOnRN(on_js, "drag_drop", id, x, y);
                }
                else
                {
                    scheduleOnRN(on_js, "drag_end");
                }
                dx.set(0);
                dy.set(0);
                drag_id.set("");
            }
            else if (m === "link")
            {
                link_from.set("");
                scheduleOnRN(on_js, e.canceled ? "link_cancel" : "link_drop");
            }
        },
        onFinalize: () =>
        {
            "worklet";
            mode.set("");
            cand.set("");
        },
    });
    const tap = useTapGesture({
        runOnJS: true,
        onActivate: (e) => on_js("tap", e.x, e.y),
    });
    // pinch to zoom, keeping the map point between the fingers under them (and following them as they move)
    const pinch = usePinchGesture({
        onActivate: (e) =>
        {
            "worklet";
            // the pinch has already scaled a little by the time it starts: count from where it began
            pinch_from.set(zoom.get() / e.scale);
            pinch_x.set((e.focalX - tx.get()) / zoom.get());
            pinch_y.set((e.focalY - ty.get()) / zoom.get());
            pinch_n.set(e.numberOfPointers);
        },
        onUpdate: (e) =>
        {
            "worklet";
            // a finger lifted (or another came down): the point between the fingers jumps to somewhere else, so
            // start counting again from here instead of moving the map with it (letting go would snap it away)
            if (e.numberOfPointers !== pinch_n.get())
            {
                pinch_n.set(e.numberOfPointers);
                pinch_from.set(zoom.get() / e.scale);
                pinch_x.set((e.focalX - tx.get()) / zoom.get());
                pinch_y.set((e.focalY - ty.get()) / zoom.get());
                return;
            }
            if (e.numberOfPointers < 2)
                return;
            const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, pinch_from.get() * e.scale));
            const c = clamp_offset(fit.get(), z, e.focalX - pinch_x.get() * z, e.focalY - pinch_y.get() * z);
            zoom.set(z);
            tx.set(c.x);
            ty.set(c.y);
        },
        onDeactivate: () =>
        {
            "worklet";
            scheduleOnRN(on_js, "zoomed", zoom.get());
        },
    });
    const gesture = useCompetingGestures(pinch, pan, tap);

    // the map in the canvas, moved and zoomed: a map point (x, y) is drawn at (x * zoom + tx, y * zoom + ty)
    const map_transform = useDerivedValue(() => [{ translateX: tx.get() }, { translateY: ty.get() }, { scale: zoom.get() }]);

    // the screen readers' invisible buttons, moved and zoomed from their top left corner the same way: a point at
    // frame (l, t) is drawn at (l * zoom + tx, ...)
    const world_style = useAnimatedStyle(() => ({
        transform: [{ translateX: tx.get() + frame.l * zoom.get() }, { translateY: ty.get() + frame.t * zoom.get() }, { scale: zoom.get() }],
    }));

    // --- what's drawn ---
    const bad = (prefix) => Object.keys(errors).some((k) => k.startsWith(prefix));
    const box_bad = (id) => bad(`stations.${id}.`) || bad(`routes.${id}.`) || bad(`flow.${id}.`);
    const box_guessed = (id) => Object.keys(starred).some((k) => k.startsWith(`stations.${id}.`) || k.startsWith(`routes.${id}.`));
    // customers' shares, for line thickness: only meaningful once the routes have no problems
    const shares = useMemo(() =>
    {
        const broken = Object.keys(errors).some((k) => k.startsWith("flow.") || k.startsWith("routes."));
        return broken ? null : visit_shares(form);
    }, [form, errors]);

    const routes = [];
    for (const from of [ENTRANCE, ...station_ids(form)])
    {
        const out = routes_out(form, from);
        const total = out.reduce((a, [, p]) => a + (Number.isFinite(p) ? p : 0), 0);
        for (const [to, p] of out)
        {
            if (!positions[from] || !positions[to])
                continue;
            const share = shares === null || total === 0 ? null : (from === ENTRANCE ? 1 : shares[from]) * p / total;
            const sum_bad = bad(`flow.${from}.sum`) || bad(`routes.${from}.${to}`);
            const touches_sel = sel !== null && (from === sel || to === sel);
            const lit = insert_target !== null && insert_target.from === from && insert_target.to === to;
            routes.push({
                key: `${from}>${to}`, from: from, to: to, percent: p,
                width: lit ? 5 : share === null ? 2 : 1.5 + 4.5 * share,
                color: lit ? COLORS.accent_text : sum_bad ? COLORS.error : link !== null && link.from === from && link.to === to && link.kind === "remove" ? COLORS.error : COLORS.text_faint,
                faded: sel !== null && !touches_sel && !lit,
                // percentages: the selected box's when it has a choice, and any that are wrong
                pill: (from === sel && out.length > 1) || sum_bad,
                pill_bad: sum_bad,
            });
        }
    }

    // the dragged box is drawn last, so it's on top
    const order = boxes.map((b) => b.id).filter((id) => id !== dragging);
    if (dragging !== null && positions[dragging])
        order.push(dragging);

    const banner = connect_from !== null ? `Tap where people go next from ${station_label(form, connect_from)}`
        : link !== null && link.to !== null ? (link.kind === "add" ? `Add a route to ${station_label(form, link.to)}`
            : link.kind === "remove" ? `Remove the route to ${station_label(form, link.to)}` : no_route_text(link.to))
        : over_bin && dragging !== null ? `Let go to remove ${station_label(form, dragging)}`
        : insert_target !== null ? `Put between ${station_label(form, insert_target.from)} and ${station_label(form, insert_target.to)}`
        : notice;
    const banner_bad = (link !== null && link.kind !== "add" && link.to !== null) || (over_bin && dragging !== null);

    return (
        <View style={styles.map}>
            <GestureDetector gesture={gesture}>
                <View style={styles.canvas} collapsable={false} onLayout={(e) => set_size({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
                    {/* the whole map, drawn by Skia on the graphics chip in one canvas: everything in it moves in the same
                        frame and stays sharp at any zoom. The map's parts are in map points, moved and zoomed together */}
                    {size !== null ? (
                        <Canvas style={StyleSheet.absoluteFill} pointerEvents="none">
                            <Dots width={size.w} height={size.h} tx={tx} ty={ty} color={COLORS.text} />
                            <Group transform={map_transform}>
                                {routes.map((r) => (
                                    <RouteLine key={r.key} from={r.from} to={r.to} plan={plans[r.key] ?? NO_PLAN} color={r.color} width={r.width} faded={r.faded} pos={pos} drag_id={drag_id} dx={dx} dy={dy} />
                                ))}
                                <LinkLine from={link?.from ?? null} color={link?.kind === "remove" || link?.kind === "no" ? COLORS.error : COLORS.accent_text} pos={pos} link_from={link_from} link_x={link_x} link_y={link_y} />
                                {routes.filter((r) => r.pill).map((r) => (
                                    <RoutePill key={r.key} from={r.from} to={r.to} plan={plans[r.key] ?? NO_PLAN} percent={r.percent} bad={r.pill_bad} fonts={fonts} font_scale={font_scale} colors={COLORS} pos={pos} drag_id={drag_id} dx={dx} dy={dy} />
                                ))}
                                {order.map((id) => (
                                    <MapBox
                                        key={id}
                                        id={id}
                                        label={station_label(form, id)}
                                        sub={id === ENTRANCE || id === EXIT ? null : notes?.[id]?.text ?? station_text(form.stations[id])}
                                        changed={notes?.[id]?.changed === true}
                                        fonts={fonts}
                                        font_scale={font_scale}
                                        colors={COLORS}
                                        shadow={shadow}
                                        pos={pos}
                                        drag_id={drag_id}
                                        dx={dx}
                                        dy={dy}
                                        selected={id === sel || id === connect_from}
                                        ring={link !== null && link.to === id ? link.kind : null}
                                        bad={box_bad(id)}
                                        guessed={box_guessed(id)}
                                        leaving={id === dragging && over_bin}
                                    />
                                ))}
                                {handle !== null ? <Handle id={handle} position={positions[handle]} tx={tx} zoom={zoom} fit={fit} colors={COLORS} shadow={shadow} /> : null}
                            </Group>
                        </Canvas>
                    ) : null}
                    {/* for screen readers only: an invisible button over each box */}
                    {reader ? (
                        <Animated.View style={[styles.world, { width: frame.w, height: frame.h }, world_style]}>
                            {order.map((id) => (
                                <SpokenBox key={id} id={id} form={form} frame={frame} pos={pos} bad={box_bad(id)} guessed={box_guessed(id)} note={notes?.[id]?.text} on_open={read_only ? null : on_open} />
                            ))}
                        </Animated.View>
                    ) : null}
                </View>
            </GestureDetector>

            {banner ? (
                <View style={styles.banner_row} pointerEvents="box-none">
                    <View style={[styles.banner, banner_bad && styles.banner_bad]} accessibilityLiveRegion="polite">
                        <Text style={[styles.banner_text, banner_bad && styles.banner_text_bad]}>{banner}</Text>
                        {connect_from !== null ? (
                            <Pressable onPress={() => set_connect_from(null)} hitSlop={10} accessibilityRole="button" accessibilityLabel="Cancel">
                                <Ionicons name="close" size={18} color={COLORS.text_secondary} />
                            </Pressable>
                        ) : null}
                    </View>
                </View>
            ) : null}

            {/* zoom buttons, bottom right above the bar (hidden while dragging, when the bin is there) */}
            {dragging === null ? (
                <View style={[styles.zoom, { bottom: bottom_room + 12 }]} pointerEvents="box-none">
                    <RoundButton icon="add" label="Zoom in" on_press={() => zoom_by(ZOOM_STEP)} disabled={zoom_level >= MAX_ZOOM - 0.001} />
                    <RoundButton icon="remove" label="Zoom out" on_press={() => zoom_by(1 / ZOOM_STEP)} disabled={zoom_level <= MIN_ZOOM + 0.001} />
                </View>
            ) : null}

            {dragging !== null && dragging !== ENTRANCE && dragging !== EXIT ? (
                <View style={[styles.bin_row, { bottom: Math.max(insets.bottom, 12) + 16 }]} pointerEvents="none">
                    <View style={[styles.bin, over_bin && styles.bin_over]}>
                        <Ionicons name="trash-outline" size={28} color={over_bin ? COLORS.surface_solid : COLORS.error} />
                    </View>
                </View>
            ) : null}
        </View>
    );
}

// --- the parts of the map ------------------------------------------------------------------------------------------

// how much room the Map / List switch takes at the top of the map
const TOP_ROOM = 64;
// how far the drawing area reaches past the boxes (map_bounds already leaves a margin; lines bulging out sideways
// need a little more)
const FRAME_PAD = 40;
// the + handle: how far its centre is from the box's right edge, and its size
const HANDLE_OFF = 22;
const HANDLE_SIZE = 32;
// how many faint boxes make up a box's shadow (see BoxShadow)
const SHADOW_STEPS = 6;
// a route's percentage pill
const PILL_W = 54;
const PILL_H = 24;
// the bin's size, and how close the finger has to be to its centre
const BIN = 72;
const BIN_REACH = 64;
// how long a dragged box rests on a line before dropping it there would put it in between
const DWELL = 350;

// how far the map zooms out, and in, and how much each zoom button press zooms
const MIN_ZOOM = 0.4;
const MAX_ZOOM = 2;
const ZOOM_STEP = 1.5;

// where the + handle of box id (at map point p) goes: at its right side, or its left when the right side is off
// the edge of the view (view_w wide; tx and z as for clamp_offset)
function handle_point(p, id, tx, z, view_w)
{
    "worklet";
    const w = id === ENTRANCE || id === EXIT ? END_W : STATION_W;
    const right = p.x + w / 2 + HANDLE_OFF;
    const off = (right + HANDLE_SIZE / 2) * z + tx > view_w - 4;
    return { x: off ? p.x - w / 2 - HANDLE_OFF : right, y: p.y };
}

// is a map point on (or close to) the + handle of box id at position p? (a finger's reach on screen, at any zoom)
function near_handle(p, id, wx, wy, tx, z, view_w)
{
    "worklet";
    const h = handle_point(p, id, tx, z, view_w);
    return Math.hypot(wx - h.x, wy - h.y) <= 26 / z;
}

// why a route can't go to a box
function no_route_text(to)
{
    return to === ENTRANCE ? "Nobody goes back to the Entrance" : "That would make a loop";
}

// a light tick, like the results' page dots
function tick()
{
    const done = Platform.OS === "android"
        ? Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Segment_Tick)
        : Haptics.selectionAsync();
    done.catch(() => {});
}

// the dots' spacing and size (as in the mockup)
const DOT_GAP = 16;
const DOT_R = 1;

/**
 * The dots behind the map (inside the Skia canvas): a fixed grid a little bigger than the view, only slid by less than
 * one gap as the map scrolls (dots repeat, so that looks the same as moving them all). They stay the same size
 * whatever the zoom, like the grid on paper.
 */
function Dots({ width, height, tx, ty, color })
{
    const points = useMemo(() =>
    {
        const list = [];
        for (let x = DOT_GAP / 2; x < width + DOT_GAP * 2; x += DOT_GAP)
        {
            for (let y = DOT_GAP / 2; y < height + DOT_GAP * 2; y += DOT_GAP)
                list.push(vec(x, y));
        }
        return list;
    }, [width, height]);
    const transform = useDerivedValue(() =>
    {
        const wrap = (v) => ((v % DOT_GAP) + DOT_GAP) % DOT_GAP - DOT_GAP;
        return [{ translateX: wrap(tx.get()) }, { translateY: wrap(ty.get()) }];
    });
    return (
        <Group transform={transform}>
            <Points points={points} mode="points" color={color} opacity={0.12} strokeWidth={DOT_R * 2} strokeCap="round" />
        </Group>
    );
}

// where a box is right now: its position, plus the drag if it's the one being dragged
function now_at(pos, drag_id, dx, dy, id)
{
    "worklet";
    const p = pos.get()[id];
    if (p === undefined)
        return null;
    return drag_id.get() === id ? { x: p.x + dx.get(), y: p.y + dy.get() } : p;
}

// an SVG path string as a Skia path (an empty one for none). Made once each time a line changes shape, so Skia
// doesn't read the string again on every frame while the map is only moved or zoomed
function skia_path(d)
{
    "worklet";
    return (d ? Skia.Path.MakeFromSVGString(d) : null) ?? Skia.Path.Make();
}

// the shape of the route from -> to as it is right now, following its plan (null if either end is gone)
function useRouteShape(from, to, plan, pos, drag_id, dx, dy)
{
    const a = box_size(from);
    const b = box_size(to);
    const { out_dx, in_dx, side, bulge } = plan;
    return useDerivedValue(() =>
    {
        const p = now_at(pos, drag_id, dx, dy, from);
        const q = now_at(pos, drag_id, dx, dy, to);
        return p === null || q === null ? null : route_shape(p.x, p.y, a.w, a.h, q.x, q.y, b.w, b.h, out_dx, in_dx, side, bulge);
    });
}

// a route's line and arrowhead, as Skia paths (from the same SVG path strings route_shape makes)
function RouteLine({ from, to, plan, color, width, faded, pos, drag_id, dx, dy })
{
    const shape = useRouteShape(from, to, plan, pos, drag_id, dx, dy);
    const line = useDerivedValue(() => skia_path(shape.get()?.d));
    const arrow = useDerivedValue(() => skia_path(shape.get()?.arrow));
    const opacity = faded ? 0.25 : 1;
    return (
        <>
            <Path path={line} style="stroke" strokeWidth={width} strokeCap="round" color={color} opacity={opacity} />
            <Path path={arrow} color={color} opacity={opacity} />
        </>
    );
}

// the line from a box's + handle to the finger, while it's being dragged
function LinkLine({ from, color, pos, link_from, link_x, link_y })
{
    const w = from === null ? STATION_W : box_size(from).w;
    const h = from === null ? 0 : box_size(from).h;
    const shape = useDerivedValue(() =>
    {
        const id = link_from.get();
        const p = id === "" ? undefined : pos.get()[id];
        return p === undefined ? null : route_shape(p.x, p.y, w, h, link_x.get(), link_y.get(), 0, 0);
    });
    const line = useDerivedValue(() => skia_path(shape.get()?.d));
    const arrow = useDerivedValue(() => skia_path(shape.get()?.arrow));
    const opacity = useDerivedValue(() => shape.get() === null ? 0 : 1);
    return (
        <>
            <Path path={line} style="stroke" strokeWidth={3} strokeCap="round" color={color} opacity={opacity}>
                <DashPathEffect intervals={[7, 6]} />
            </Path>
            <Path path={arrow} color={color} opacity={opacity} />
        </>
    );
}

// one line of the map's text, cut short with "…" past width (null while the fonts load: no text yet)
function make_text(fonts, text, size, bold, color, width)
{
    if (fonts === undefined)
        return null;
    const paragraph = Skia.ParagraphBuilder.Make({ maxLines: 1, ellipsis: "…" }, fonts ?? undefined)
        .pushStyle({ color: Skia.Color(color), fontFamilies: [MAP_FONT], fontSize: size, fontStyle: { weight: bold ? FontWeight.Bold : FontWeight.Normal } })
        .addText(text)
        .pop()
        .build();
    paragraph.layout(width);
    return paragraph;
}

// a CSS box shadow ("0px 12px 30px 0px rgba(...)", as the theme's) as Skia draws it: how far down, how soft (blur
// is a CSS blur radius; Skia's blur is about half that) and its color
function skia_shadow(css)
{
    const m = /(-?[\d.]+)px (-?[\d.]+)px ([\d.]+)px [-\d.]+px (.+)$/.exec(css ?? "");
    return m === null ? null : { dy: Number(m[2]), blur: Number(m[3]) / 2, color: m[4].trim() };
}

/**
 * A soft shadow under a rounded box: a few faint rounded boxes, each a little bigger than the last, so it fades out
 * past the edge as a blurred one does. Not a real blur: Skia makes a blurred shadow for one size on screen, so while
 * zooming it would make every box's shadow again on every frame. The shadow is faint enough that the steps don't show.
 */
function BoxShadow({ shadow, x, y, w, h, r })
{
    if (shadow === null)
        return null;
    const layers = [];
    for (let i = 0; i < SHADOW_STEPS; i++)
    {
        // from blur inside the edge to 2 blurs outside it
        const out = shadow.blur * (-1 + 3 * (i + 0.5) / SHADOW_STEPS);
        layers.push(
            <RoundedRect key={i} x={x - out} y={y + shadow.dy - out} width={w + 2 * out} height={h + 2 * out} r={Math.max(0, r + out)} color={shadow.color} opacity={1 / SHADOW_STEPS} />,
        );
    }
    return <>{layers}</>;
}

// a rounded box's outline, inside its edge as a border is (Skia strokes along the middle of the line)
function Outline({ x, y, w, h, r, width, color })
{
    return <RoundedRect x={x + width / 2} y={y + width / 2} width={w - width} height={h - width} r={Math.max(0, r - width / 2)} style="stroke" strokeWidth={width} color={color} />;
}

// a route's percentage, in the middle of its line
function RoutePill({ from, to, plan, percent, bad, fonts, font_scale, colors, pos, drag_id, dx, dy })
{
    const shape = useRouteShape(from, to, plan, pos, drag_id, dx, dy);
    const transform = useDerivedValue(() =>
    {
        const s = shape.get();
        return s === null ? [] : [{ translateX: s.mx - PILL_W / 2 }, { translateY: s.my - PILL_H / 2 }];
    });
    const opacity = useDerivedValue(() => shape.get() === null ? 0 : 1);
    const label = Number.isFinite(percent) ? `${percent}%` : "–%";
    const text = useMemo(() => make_text(fonts, label, 12 * font_scale, true, bad ? colors.error : colors.text, PILL_W), [fonts, label, font_scale, bad, colors]);
    return (
        <Group transform={transform} opacity={opacity}>
            <RoundedRect x={0} y={0} width={PILL_W} height={PILL_H} r={PILL_H / 2} color={bad ? colors.error_light : colors.surface_solid} />
            <Outline x={0} y={0} w={PILL_W} h={PILL_H} r={PILL_H / 2} width={1.5} color={bad ? colors.error : colors.accent_text} />
            {text !== null ? <Paragraph paragraph={text} x={(PILL_W - text.getLongestLine()) / 2} y={(PILL_H - text.getHeight()) / 2} width={PILL_W} /> : null}
        </Group>
    );
}

/**
 * A box on the map: the Entrance and Exit dark, stations light with their minutes and workers under the name. Its
 * outline shows what's going on: green when selected (or a route from the + would be added), red for problems (or a
 * route that would be removed or can't be), amber for values to check. Drawn round its centre, so it can grow a
 * little while it's dragged.
 */
function MapBox({ id, label, sub, changed = false, fonts, font_scale, colors, shadow, pos, drag_id, dx, dy, selected, ring, bad, guessed, leaving })
{
    const fixed = id === ENTRANCE || id === EXIT;
    const { w, h } = box_size(id);
    const transform = useDerivedValue(() =>
    {
        const p = now_at(pos, drag_id, dx, dy, id);
        if (p === null)
            return [];
        return [{ translateX: p.x }, { translateY: p.y }, { scale: drag_id.get() === id ? 1.05 : 1 }];
    });
    const shown = useDerivedValue(() => now_at(pos, drag_id, dx, dy, id) === null ? 0 : 1);

    const edge = ring === "add" ? colors.accent_text : ring === "remove" || ring === "no" ? colors.error
        : selected ? colors.accent_text : bad ? colors.error : guessed ? colors.starred : changed ? colors.accent : fixed ? colors.text : colors.glass_edge;
    const border = selected || ring ? 3 : changed ? 2 : 1.5;
    // a results setup's station whose workers changed: a soft lime tint, as in the results list
    const fill = fixed ? colors.text : changed ? colors.accent_light : colors.surface_solid;
    const r = RADIUS.input;

    const text = useMemo(() =>
    {
        const name = make_text(fonts, label, 15 * font_scale, true, fixed ? colors.background : colors.text, box_name_room(w, bad));
        if (name === null)
            return null;
        const under = sub ? make_text(fonts, sub, 13 * font_scale, false, colors.text_muted, w - 2 * BOX_PAD) : null;
        const place = box_text_place(w, h, { w: name.getLongestLine(), h: name.getHeight() }, under === null ? 0 : under.getHeight(), fixed, bad);
        return { name: name, under: under, place: place };
    }, [fonts, label, sub, font_scale, fixed, bad, colors, w, h]);

    return (
        <Group transform={transform} opacity={shown}>
            <Group opacity={leaving ? 0.45 : 1}>
                <BoxShadow shadow={shadow} x={-w / 2} y={-h / 2} w={w} h={h} r={r} />
                <RoundedRect x={-w / 2} y={-h / 2} width={w} height={h} r={r} color={fill} />
                <Outline x={-w / 2} y={-h / 2} w={w} h={h} r={r} width={border} color={edge} />
                {text !== null ? (
                    <Group transform={[{ translateX: -w / 2 }, { translateY: -h / 2 }]}>
                        <Paragraph paragraph={text.name} x={text.place.name_x} y={text.place.name_y} width={box_name_room(w, bad)} />
                        {text.under !== null ? <Paragraph paragraph={text.under} x={text.place.sub_x} y={text.place.sub_y} width={w - 2 * BOX_PAD} /> : null}
                        {bad ? <AlertMark x={text.place.icon_x} y={text.place.icon_y} color={fixed ? colors.error_light : colors.error} ink={fill} /> : null}
                    </Group>
                ) : null}
            </Group>
        </Group>
    );
}

// the ! in a circle after a bad box's name (centred on x, y), like the alert-circle icon elsewhere
function AlertMark({ x, y, color, ink })
{
    return (
        <>
            <Circle cx={x} cy={y} r={6.75} color={color} />
            <Line p1={vec(x, y - 3.4)} p2={vec(x, y + 0.6)} strokeWidth={1.8} strokeCap="round" color={ink} />
            <Circle cx={x} cy={y + 3.1} r={1.05} color={ink} />
        </>
    );
}

// the + at the side of the selected box: drag it onto a box, or tap it and then a box, to add (or remove) a route.
// It moves to the box's left side when its right side is off the edge of the view
function Handle({ id, position, tx, zoom, fit, colors, shadow })
{
    const transform = useDerivedValue(() =>
    {
        const h = handle_point(position, id, tx.get(), zoom.get(), fit.get().w);
        return [{ translateX: h.x }, { translateY: h.y }];
    });
    const r = HANDLE_SIZE / 2;
    const arm = 6;
    return (
        <Group transform={transform}>
            <BoxShadow shadow={shadow} x={-r} y={-r} w={HANDLE_SIZE} h={HANDLE_SIZE} r={r} />
            <Circle cx={0} cy={0} r={r} color={colors.accent} />
            <Line p1={vec(-arm, 0)} p2={vec(arm, 0)} strokeWidth={2} strokeCap="round" color={colors.on_accent} />
            <Line p1={vec(0, -arm)} p2={vec(0, arm)} strokeWidth={2} strokeCap="round" color={colors.on_accent} />
        </Group>
    );
}

// is a screen reader on? (it can be turned on and off while the map is open)
function useScreenReader()
{
    const [on, set_on] = useState(false);
    useEffect(() =>
    {
        let live = true;
        AccessibilityInfo.isScreenReaderEnabled().then((v) =>
        {
            if (live)
                set_on(v);
        });
        const sub = AccessibilityInfo.addEventListener("screenReaderChanged", set_on);
        return () =>
        {
            live = false;
            sub.remove();
        };
    }, []);
    return on;
}

// for screen readers: an invisible button over a box (only there while one is on), which says what the box is and
// opens its details (on_open null: it only says what it is). It goes where the box was last dropped
function SpokenBox({ id, form, frame, pos, bad, guessed, note, on_open })
{
    const opens = on_open !== null && id !== EXIT;
    const styles = useThemedStyles(make_styles);
    const { w, h } = box_size(id);
    const style = useAnimatedStyle(() =>
    {
        const p = pos.get()[id];
        return p === undefined ? { opacity: 0 } : { transform: [{ translateX: p.x - w / 2 - frame.l }, { translateY: p.y - h / 2 - frame.t }] };
    });
    const label = station_label(form, id);
    const sub = id === ENTRANCE || id === EXIT ? null : note ?? station_text(form.stations[id]);
    const spoken = `${label}.${sub ? ` ${sub}.` : ""}${id === EXIT ? "" : ` ${routes_text(form, id)}.`}${bad ? " Has problems." : guessed ? " Has values to check." : ""}`;
    return (
        <Animated.View
            style={[styles.spoken, { width: w, height: h }, style]}
            accessible
            accessibilityRole={opens ? "button" : undefined}
            accessibilityLabel={spoken}
            accessibilityHint={opens ? "Opens its details" : undefined}
            accessibilityActions={opens ? [{ name: "activate" }] : undefined}
            onAccessibilityAction={opens ? () => on_open(id) : undefined}
        />
    );
}

const make_styles = ({ COLORS, CARD_SHADOW }) => StyleSheet.create({
    map: { flex: 1 },
    canvas: { flex: 1, overflow: "hidden" },
    // the screen readers' layer, zoomed from its top left corner (see world_style)
    world: { position: "absolute", left: 0, top: 0, transformOrigin: [0, 0, 0] },
    spoken: { position: "absolute", left: 0, top: 0 },
    banner_row: { position: "absolute", top: TOP_ROOM - 8, left: 16, right: 16, alignItems: "center" },
    banner: {
        flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 8,
        borderRadius: RADIUS.pill, backgroundColor: COLORS.surface_solid, borderWidth: 1.5, borderColor: COLORS.accent_text, ...CARD_SHADOW,
    },
    banner_bad: { borderColor: COLORS.error, backgroundColor: COLORS.error_light },
    banner_text: { flexShrink: 1, fontFamily: FONTS.semibold, fontSize: 14, color: COLORS.text },
    banner_text_bad: { color: COLORS.error },
    bin_row: { position: "absolute", left: 0, right: 0, alignItems: "center" },
    zoom: { position: "absolute", right: 16, gap: 10 },
    bin: {
        width: BIN, height: BIN, borderRadius: BIN / 2, alignItems: "center", justifyContent: "center",
        backgroundColor: COLORS.surface_solid, borderWidth: 2.5, borderColor: COLORS.error, ...CARD_SHADOW,
    },
    bin_over: { backgroundColor: COLORS.error, transform: [{ scale: 1.15 }] },
});
