import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, PixelRatio, Pressable, StyleSheet, Text, View } from "react-native";
import { GestureDetector, useCompetingGestures, usePanGesture, usePinchGesture, useTapGesture } from "react-native-gesture-handler";
import Animated, { Easing, FadeIn, FadeOut, useAnimatedStyle, useDerivedValue, useFrameCallback, useSharedValue, withSequence, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Canvas, Circle, DashPathEffect, Fill, FontWeight, Group, Line, Paragraph, Path, RoundedRect, Shader, Skia, vec } from "@shopify/react-native-skia";
import { scheduleOnRN } from "react-native-worklets";
import { Ionicons } from "@react-native-vector-icons/ionicons";

import { ENTRANCE, EXIT, route_targets, routes_out, station_ids, visit_shares } from "../lib/flow.js";
import { station_label } from "../lib/flow_checks.js";
import { box_at, box_list, box_name_room, box_size, box_text_place, BOX_PAD, clamp_offset, curve_shape, END_W, line_under, map_bounds, NO_PLAN, node_positions, route_curve, route_plans, route_shape, STATION_W } from "../lib/flow_geometry.js";
import { blend, blend_curve, drawn_positions, edge_speed, gone, MOVE_MS, moving_point, same_plans, same_positions } from "../lib/flow_motion.js";
import { useDraftRun } from "../state/DraftRunContext.js";
import { useSettings } from "../state/SettingsContext.js";
import { buzz } from "../components/haptics.js";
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
 * Movement: changes glide rather than jump (see lib/flow_motion.js). Moved boxes slide to their new places with their
 * lines bending along, new boxes, lines and percentages fade in, removed ones fade out (a station dropped on the bin
 * shrinks into it), a picked-up box eases up, and a dragged box resting on a line shows the two lines it would make.
 * Dragging a box near an edge scrolls the map. All of it follows the phone's Reduce Motion setting (Reanimated's
 * default), which puts things straight in place.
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
 * @param {Function} on_explore - Called when the map is scrolled or zoomed by hand, or (read_only) a station is
 *                                 tapped; not on taps on empty space (optional).
 */
export default function FlowMap({ form, errors = {}, starred = {}, on_open, bottom_room = 0, on_dragging, ref, read_only = false, notes = null, top_room = TOP_ROOM, on_explore })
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
    // where the boxes belong (pos), where they were when the last change started (from), and how far along the
    // movement between them is (t, 0 to 1); plan_from is the lines' plans before it. See lib/flow_motion.js
    const pos = useSharedValue(positions);
    const pos_from = useSharedValue(positions);
    const plan_from = useSharedValue(plans);
    const t = useSharedValue(1);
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
    // the picked-up box (lift_id) eases up by lift (0 to 1) and back down when it's let go
    const lift = useSharedValue(0);
    const lift_id = useSharedValue("");
    // scrolling near the edges while dragging: the finger on screen, the drag's own movement, and how far the map has
    // scrolled under it (in map points), which the box moves too so it stays under the finger
    const finger_x = useSharedValue(0);
    const finger_y = useSharedValue(0);
    const drag_tx = useSharedValue(0);
    const drag_ty = useSharedValue(0);
    const auto_x = useSharedValue(0);
    const auto_y = useSharedValue(0);
    const bin_y = useSharedValue(0);
    // everything that says where a box is drawn right now, for the parts of the map (see now_at)
    const m = useMemo(() => ({ pos, from: pos_from, t, plan_from, drag_id, dx, dy, lift, lift_id }), [pos, pos_from, t, plan_from, drag_id, dx, dy, lift, lift_id]);
    // after the first drawing, anything new on the map fades in (the first time, everything is just there)
    const [ready, set_ready] = useState(false);
    useEffect(() =>
    {
        const frame = requestAnimationFrame(() => set_ready(true));
        return () => cancelAnimationFrame(frame);
    }, []);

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
        buzz(kind);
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
        on_explore?.();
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
    // for the edge scrolling, which stops near the bin
    useEffect(() => bin_y.set((size?.h ?? 0) - Math.max(insets.bottom, 12) - 16 - BIN / 2), [size, insets.bottom, bin_y]);
    // a station dropped on the bin: { id, x, y }, the bin's map point, so its fading copy shrinks into the bin
    const bin_drop = useRef(null);

    const handlers = useRef({});
    // one function that never changes, so the gesture's worklets can always reach the latest handlers
    const on_js = useCallback((name, a, b, c, d, e) => handlers.current[name]?.(a, b, c, d, e), []);

    // while a box is dragged near an edge of the view, the map scrolls that way (each frame, faster nearer the edge),
    // and the box goes with the finger. Not near the bin, so heading for it doesn't move the map. Only runs during a
    // drag (drag_start turns it on, drag_end off)
    const edge_scroll = useFrameCallback((frame) =>
    {
        "worklet";
        if (mode.get() !== "node" || drag_id.get() === "")
            return;
        const f = fit.get();
        const fx = finger_x.get();
        const fy = finger_y.get();
        if (Math.hypot(fx - f.w / 2, fy - bin_y.get()) < BIN_CLEAR)
            return;
        const vx = edge_speed(fx, 0, f.w);
        const vy = edge_speed(fy, f.top_room, f.h - f.bottom_room);
        if (vx === 0 && vy === 0)
            return;
        const dt = Math.min(frame.timeSincePreviousFrame ?? 16, 34) / 1000;
        const z = zoom.get();
        const c = clamp_offset(f, z, tx.get() - vx * dt, ty.get() - vy * dt);
        const moved_x = c.x - tx.get();
        const moved_y = c.y - ty.get();
        // already as far as the map goes
        if (Math.abs(moved_x) < 0.01 && Math.abs(moved_y) < 0.01)
            return;
        tx.set(c.x);
        ty.set(c.y);
        auto_x.set(auto_x.get() - moved_x / z);
        auto_y.set(auto_y.get() - moved_y / z);
        dx.set(drag_tx.get() / z + auto_x.get());
        dy.set(drag_ty.get() / z + auto_y.get());
        const id = drag_id.get();
        const p = pos.get()[id];
        if (p !== undefined)
            scheduleOnRN(on_js, "drag_move", id, p.x + dx.get(), p.y + dy.get(), fx, fy);
    }, false);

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
                    if (hit !== null)
                        on_explore?.();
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
                buzz("lift");
                edge_scroll.setActive(true);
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
                        buzz("tick");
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
                        buzz("tick");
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
                {
                    const b = bin_centre();
                    const z = zoom.get();
                    bin_drop.current = { id: id, x: (b.x - tx.get()) / z, y: (b.y - ty.get()) / z };
                    buzz("remove");
                    remove_station(id);
                }
                else if (target !== null)
                {
                    buzz("add");
                    insert_station(id, target.from, target.to, spot);
                }
                else
                {
                    buzz("drop");
                    move_station(id, spot);
                }
            },
            drag_end()
            {
                edge_scroll.setActive(false);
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
                    buzz("tick");
            },
            zoomed(z)
            {
                set_zoom_level(z);
            },
            moved()
            {
                on_explore?.();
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
                // a change still settling is finished at once, so the box is picked up from where it belongs
                t.set(1);
                dx.set(0);
                dy.set(0);
                drag_tx.set(0);
                drag_ty.set(0);
                auto_x.set(0);
                auto_y.set(0);
                drag_id.set(cand.get());
                lift_id.set(cand.get());
                lift.set(withTiming(1, { duration: LIFT_MS, easing: Easing.out(Easing.quad) }));
                scheduleOnRN(on_js, "drag_start", cand.get());
            }
            else if (mode.get() === "link")
            {
                link_from.set(cand.get());
                scheduleOnRN(on_js, "link_move", cand.get(), link_x.get(), link_y.get());
            }
            else
                scheduleOnRN(on_js, "moved");
        },
        onUpdate: (e) =>
        {
            "worklet";
            const m = mode.get();
            if (m === "node")
            {
                const id = drag_id.get();
                const p = pos.get()[id];
                // the finger moves in screen points; the box moves that far on the map at this zoom, plus however far
                // the map has scrolled under it near an edge
                const z = zoom.get();
                finger_x.set(e.x);
                finger_y.set(e.y);
                drag_tx.set(e.translationX);
                drag_ty.set(e.translationY);
                dx.set(e.translationX / z + auto_x.get());
                dy.set(e.translationY / z + auto_y.get());
                if (p !== undefined)
                    scheduleOnRN(on_js, "drag_move", id, p.x + dx.get(), p.y + dy.get(), e.x, e.y);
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
                lift.set(withTiming(0, { duration: LIFT_MS, easing: Easing.out(Easing.quad) }));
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
            scheduleOnRN(on_js, "moved");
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

    // every line, with how it's drawn right now (kept the same between drawings that change none of it, so the
    // movement below only looks at real changes)
    const routes = useMemo(() =>
    {
        const list = [];
        const bad_at = (prefix) => Object.keys(errors).some((k) => k.startsWith(prefix));
        for (const from of [ENTRANCE, ...station_ids(form)])
        {
            const out = routes_out(form, from);
            const total = out.reduce((a, [, p]) => a + (Number.isFinite(p) ? p : 0), 0);
            for (const [to, p] of out)
            {
                if (!positions[from] || !positions[to])
                    continue;
                const share = shares === null || total === 0 ? null : (from === ENTRANCE ? 1 : shares[from]) * p / total;
                const sum_bad = bad_at(`flow.${from}.sum`) || bad_at(`routes.${from}.${to}`);
                const touches_sel = sel !== null && (from === sel || to === sel);
                const lit = insert_target !== null && insert_target.from === from && insert_target.to === to;
                list.push({
                    key: `${from}>${to}`, from: from, to: to, percent: p,
                    width: share === null ? 2 : 1.5 + 4.5 * share,
                    color: sum_bad ? COLORS.error : link !== null && link.from === from && link.to === to && link.kind === "remove" ? COLORS.error : COLORS.text_faint,
                    // the line a dragged box would go on fades, as the two it would become show instead (GapLine)
                    faded: lit || (sel !== null && !touches_sel),
                    // percentages: the selected box's when it has a choice, and any that are wrong
                    pill: (from === sel && out.length > 1) || sum_bad,
                    pill_bad: sum_bad,
                });
            }
        }
        return list;
    }, [form, positions, shares, errors, sel, insert_target, link, COLORS]);

    // the dragged box is drawn last, so it's on top
    const order = boxes.map((b) => b.id).filter((id) => id !== dragging);
    if (dragging !== null && positions[dragging])
        order.push(dragging);

    const banner = connect_from !== null ? `Tap where customers go next from ${station_label(form, connect_from)}`
        : link !== null && link.to !== null ? (link.kind === "add" ? `Add a route to ${station_label(form, link.to)}`
            : link.kind === "remove" ? `Remove the route to ${station_label(form, link.to)}` : no_route_text(link.to))
        : over_bin && dragging !== null ? `Let go to remove ${station_label(form, dragging)}`
        : insert_target !== null ? `Put between ${station_label(form, insert_target.from)} and ${station_label(form, insert_target.to)}`
        : notice;
    const banner_bad = (link !== null && link.kind !== "add" && link.to !== null) || (over_bin && dragging !== null);

    // --- movement: after each drawing, if boxes moved or lines changed, glide from how things were drawn to the new
    // picture (see lib/flow_motion.js), and keep fading copies of boxes and lines that went
    const [ghosts, set_ghosts] = useState(null);
    const last = useRef(null);
    const ghost_timer = useRef(null);
    const ghost_n = useRef(0);
    useEffect(() => () => clearTimeout(ghost_timer.current), []);
    useLayoutEffect(() =>
    {
        box_sv.set(boxes);
        const prev = last.current;
        last.current = { positions: positions, plans: plans, form: form, notes: notes, routes: routes };
        if (prev === null || (same_positions(prev.positions, positions) && same_plans(prev.plans, plans)))
            return;

        // where everything is drawn right now (part way through an earlier change, if one is still going)
        const drawn = drawn_positions(pos_from.get(), pos.get(), t.get());
        const bin = bin_drop.current;
        bin_drop.current = null;
        const keys = new Set(routes.map((r) => r.key));
        const boxes_gone = gone(prev.positions, positions).filter((id) => drawn[id] !== undefined).map((id) =>
        {
            const into_bin = bin !== null && bin.id === id;
            return {
                id: id,
                label: station_label(prev.form, id),
                sub: id === ENTRANCE || id === EXIT ? null : prev.notes?.[id]?.text ?? station_text(prev.form.stations[id]),
                changed: prev.notes?.[id]?.changed === true,
                ghost: { x: drawn[id].x, y: drawn[id].y, to_x: into_bin ? bin.x : drawn[id].x, to_y: into_bin ? bin.y : drawn[id].y, shrink: into_bin ? 0.6 : 0.15, alpha: into_bin ? DIMMED : 1 },
            };
        });
        const lines_gone = prev.routes.filter((r) => !keys.has(r.key) && drawn[r.from] !== undefined && drawn[r.to] !== undefined)
            .map((r) => ({ ...r, plan: prev.plans[r.key] ?? NO_PLAN, a: drawn[r.from], b: drawn[r.to] }));
        if (boxes_gone.length > 0 || lines_gone.length > 0)
        {
            ghost_n.current += 1;
            set_ghosts({ n: ghost_n.current, boxes: boxes_gone, lines: lines_gone });
            clearTimeout(ghost_timer.current);
            ghost_timer.current = setTimeout(() => set_ghosts(null), MOVE_MS + 80);
        }

        pos_from.set(drawn);
        plan_from.set(prev.plans);
        pos.set(positions);
        t.set(0);
        t.set(withTiming(1, SETTLE));
    }, [boxes, positions, plans, form, notes, routes, box_sv, pos_from, pos, t, plan_from]);

    return (
        <View style={styles.map}>
            <GestureDetector gesture={gesture}>
                <View style={styles.canvas} collapsable={false} onLayout={(e) => set_size({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
                    {/* the whole map, drawn by Skia on the graphics chip in one canvas: everything in it moves in the same
                        frame and stays sharp at any zoom. The map's parts are in map points, moved and zoomed together */}
                    {size !== null ? (
                        <Canvas style={StyleSheet.absoluteFill} pointerEvents="none">
                            <Dots tx={tx} ty={ty} zoom={zoom} color={COLORS.text} />
                            <Group transform={map_transform}>
                                {ghosts?.lines.map((r) => (
                                    <GhostLine key={`${ghosts.n}:${r.key}`} from={r.from} to={r.to} a={r.a} b={r.b} plan={r.plan} color={r.color} width={r.width} faded={r.faded} />
                                ))}
                                {routes.map((r) => (
                                    <RouteLine key={r.key} from={r.from} to={r.to} id={r.key} plan={plans[r.key] ?? NO_PLAN} color={r.color} width={r.width} faded={r.faded} fresh={ready} m={m} />
                                ))}
                                {insert_target !== null && dragging !== null ? (
                                    <>
                                        <GapLine key={`gap:${insert_target.from}`} from={insert_target.from} to={dragging} color={COLORS.accent_text} m={m} />
                                        <GapLine key={`gap:${insert_target.to}`} from={dragging} to={insert_target.to} color={COLORS.accent_text} m={m} />
                                    </>
                                ) : null}
                                <LinkLine from={link?.from ?? null} color={link?.kind === "remove" || link?.kind === "no" ? COLORS.error : COLORS.accent_text} pos={pos} link_from={link_from} link_x={link_x} link_y={link_y} />
                                {routes.filter((r) => r.pill).map((r) => (
                                    <RoutePill key={r.key} from={r.from} to={r.to} id={r.key} plan={plans[r.key] ?? NO_PLAN} percent={r.percent} bad={r.pill_bad} fonts={fonts} font_scale={font_scale} colors={COLORS} m={m} />
                                ))}
                                {ghosts?.boxes.map((b) => (
                                    <MapBox
                                        key={`${ghosts.n}:${b.id}`}
                                        id={b.id}
                                        label={b.label}
                                        sub={b.sub}
                                        changed={b.changed}
                                        fonts={fonts}
                                        font_scale={font_scale}
                                        colors={COLORS}
                                        shadow={shadow}
                                        m={m}
                                        ghost={b.ghost}
                                    />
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
                                        m={m}
                                        fresh={ready}
                                        selected={id === sel || id === connect_from}
                                        ring={link !== null && link.to === id ? link.kind : null}
                                        bad={box_bad(id)}
                                        guessed={box_guessed(id)}
                                        leaving={id === dragging && over_bin}
                                    />
                                ))}
                                {handle !== null ? <Handle key={handle} id={handle} position={positions[handle]} tx={tx} zoom={zoom} fit={fit} colors={COLORS} shadow={shadow} /> : null}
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
                <Animated.View style={styles.banner_row} pointerEvents="box-none" entering={FadeIn.duration(SHOW_MS)} exiting={FadeOut.duration(SHOW_MS)}>
                    <View style={[styles.banner, banner_bad && styles.banner_bad]} accessibilityLiveRegion="polite">
                        <Text style={[styles.banner_text, banner_bad && styles.banner_text_bad]}>{banner}</Text>
                        {connect_from !== null ? (
                            <Pressable onPress={() => set_connect_from(null)} hitSlop={10} accessibilityRole="button" accessibilityLabel="Cancel">
                                <Ionicons name="close" size={18} color={COLORS.text_secondary} />
                            </Pressable>
                        ) : null}
                    </View>
                </Animated.View>
            ) : null}

            {/* zoom buttons, bottom right above the bar (hidden while dragging, when the bin is there) */}
            {dragging === null ? (
                <Animated.View style={[styles.zoom, { bottom: bottom_room + 12 }]} pointerEvents="box-none" entering={FadeIn.duration(SHOW_MS)} exiting={FadeOut.duration(SHOW_MS)}>
                    <RoundButton icon="add" label="Zoom in" on_press={() => zoom_by(ZOOM_STEP)} disabled={zoom_level >= MAX_ZOOM - 0.001} />
                    <RoundButton icon="remove" label="Zoom out" on_press={() => zoom_by(1 / ZOOM_STEP)} disabled={zoom_level <= MIN_ZOOM + 0.001} />
                </Animated.View>
            ) : null}

            {dragging !== null && dragging !== ENTRANCE && dragging !== EXIT ? (
                <Animated.View style={[styles.bin_row, { bottom: Math.max(insets.bottom, 12) + 16 }]} pointerEvents="none" entering={FadeIn.duration(BIN_MS)} exiting={FadeOut.duration(BIN_MS)}>
                    <Bin over={over_bin} />
                </Animated.View>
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
// how long a picked-up box takes to ease up (and down), and a selection ring, + handle or percentage to fade in
const LIFT_MS = 140;
const SHOW_MS = 160;
// how long the bin takes to come up (and go), and its glow to brighten when a station is held over it
const BIN_MS = 220;
// the glow under the bin
const GLOW_W = 300;
const GLOW_H = 200;
// how close to the bin a dragged box's finger stops the map scrolling at the edges
const BIN_CLEAR = 110;
// how faint the lines not touching the selected box are, and a station held over the bin
const FADED = 0.25;
const DIMMED = 0.45;
// how settling movements ease: quickly, then slowing into place
const SETTLE = { duration: MOVE_MS, easing: Easing.out(Easing.cubic) };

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

// the dots' spacing (in map points, so at zoom 1 as in the mockup) and size (on screen, whatever the zoom)
const DOT_GAP = 16;
const DOT_R = 1;
// zoomed out, every other dot fades away between these on-screen gaps, so the grid doesn't get crowded
const DOT_FADE_FROM = 8;
const DOT_FADE_TO = 12;

// the dots as a tiny program run on the graphics chip for every pixel: it finds the nearest grid point and draws a
// soft-edged dot there. One draw whatever the number of dots (thousands of separate points stuttered while zooming)
const DOTS_SHADER = Skia.RuntimeEffect.Make(`
uniform float2 offset;
uniform float gap;
uniform float between;
uniform float alpha;
uniform float3 ink;
uniform float radius;
uniform float px;

half4 main(float2 p)
{
    float2 q = (p - offset) / gap;
    float2 cell = floor(q + 0.5);
    float dist = length(q - cell) * gap;
    float a = clamp((radius - dist) / px + 0.5, 0.0, 1.0);
    float shown = (mod(cell.x, 2.0) < 0.5 && mod(cell.y, 2.0) < 0.5) ? 1.0 : between;
    float k = a * shown * alpha;
    return half4(half3(ink * k), half(k));
}
`);

/**
 * The dots behind the map (inside the Skia canvas), fixed to the map: they move and spread out or close up with it as
 * it scrolls and zooms, but stay the same small size. Zoomed far out every other one fades away (the ones left are
 * twice as far apart), so the grid doesn't get crowded.
 */
function Dots({ tx, ty, zoom, color })
{
    // the ink as plain numbers, and how big one of the screen's pixels is, for a crisp edge
    const ink = useMemo(() =>
    {
        const c = Skia.Color(color);
        return [c[0], c[1], c[2]];
    }, [color]);
    const px = 1 / PixelRatio.get();
    const uniforms = useDerivedValue(() =>
    {
        const g = DOT_GAP * zoom.get();
        return {
            offset: [tx.get(), ty.get()],
            gap: g,
            between: Math.min(1, Math.max(0, (g - DOT_FADE_FROM) / (DOT_FADE_TO - DOT_FADE_FROM))),
            alpha: 0.12,
            ink: ink,
            radius: DOT_R,
            px: px,
        };
    });
    if (DOTS_SHADER === null)
        return null;
    return (
        <Fill>
            <Shader source={DOTS_SHADER} uniforms={uniforms} />
        </Fill>
    );
}

// where a box is drawn right now: on its way to its place if the map is still settling after a change (see
// lib/flow_motion.js), plus the drag if it's the one being dragged; null if it isn't on the map.
// m holds the shared values: { pos, from, t, plan_from, drag_id, dx, dy, lift, lift_id }
function now_at(m, id)
{
    "worklet";
    const p = moving_point(m.from.get(), m.pos.get(), m.t.get(), id);
    if (p === null)
        return null;
    return m.drag_id.get() === id ? { x: p.x + m.dx.get(), y: p.y + m.dy.get() } : p;
}

// a number that starts at 0 and eases up to 1 over ms when the part using it first appears (straight to 1 if shown
// is false: it was there from the start), for fading things in
function useAppear(shown, ms)
{
    const [first] = useState(shown);
    const v = useSharedValue(first ? 0 : 1);
    useEffect(() =>
    {
        if (first)
            v.set(withTiming(1, { duration: ms, easing: Easing.out(Easing.cubic) }));
    }, [first, v, ms]);
    return v;
}

// a number that eases to target over ms whenever target changes (it starts there)
function useEased(target, ms)
{
    const v = useSharedValue(target);
    useEffect(() => v.set(withTiming(target, { duration: ms, easing: Easing.out(Easing.quad) })), [target, v, ms]);
    return v;
}

// an SVG path string as a Skia path (an empty one for none). Made once each time a line changes shape, so Skia
// doesn't read the string again on every frame while the map is only moved or zoomed
function skia_path(d)
{
    "worklet";
    return (d ? Skia.Path.MakeFromSVGString(d) : null) ?? Skia.Path.Make();
}

// the shape of the route from -> to (key id) as it is right now, following its plan; null if either end is gone.
// While the map settles after a change, its old curve blends into its new one, so it bends rather than jumps
function useRouteShape(from, to, id, plan, m)
{
    const a = box_size(from);
    const b = box_size(to);
    const { out_dx, in_dx, side, bulge } = plan;
    return useDerivedValue(() =>
    {
        const p = now_at(m, from);
        const q = now_at(m, to);
        if (p === null || q === null)
            return null;
        const k = m.t.get();
        const old = m.plan_from.get()[id];
        const p0 = m.from.get()[from];
        const q0 = m.from.get()[to];
        // settled, or a new line (it fades in where it belongs)
        if (k >= 1 || old === undefined || p0 === undefined || q0 === undefined)
            return route_shape(p.x, p.y, a.w, a.h, q.x, q.y, b.w, b.h, out_dx, in_dx, side, bulge);
        const pn = m.pos.get()[from];
        const qn = m.pos.get()[to];
        const c0 = route_curve(p0.x, p0.y, a.w, a.h, q0.x, q0.y, b.w, b.h, old.out_dx, old.in_dx, old.side, old.bulge);
        const c1 = route_curve(pn.x, pn.y, a.w, a.h, qn.x, qn.y, b.w, b.h, out_dx, in_dx, side, bulge);
        return curve_shape(blend_curve(c0, c1, k));
    });
}

// a route's line and arrowhead, as Skia paths (from the same SVG path strings route_shape makes). A new one fades in
// (fresh: the map was already showing), and it fades smoothly when another box is selected
function RouteLine({ from, to, id, plan, color, width, faded, fresh = false, m })
{
    const shape = useRouteShape(from, to, id, plan, m);
    const line = useDerivedValue(() => skia_path(shape.get()?.d));
    const arrow = useDerivedValue(() => skia_path(shape.get()?.arrow));
    const shown = useAppear(fresh, MOVE_MS);
    const fade = useEased(faded ? FADED : 1, SHOW_MS);
    const opacity = useDerivedValue(() => shown.get() * fade.get());
    return (
        <>
            <Path path={line} style="stroke" strokeWidth={width} strokeCap="butt" color={color} opacity={opacity} />
            <Path path={arrow} color={color} opacity={opacity} />
        </>
    );
}

// a line that was just removed (or replaced, as when a station is put in between), fading out where it was: a and b
// are where its ends were drawn, and plan how it went
function GhostLine({ from, to, a, b, plan, color, width, faded })
{
    const s = box_size(from);
    const e = box_size(to);
    const shape = route_shape(a.x, a.y, s.w, s.h, b.x, b.y, e.w, e.h, plan.out_dx, plan.in_dx, plan.side, plan.bulge);
    const line = useMemo(() => skia_path(shape.d), [shape.d]);
    const arrow = useMemo(() => skia_path(shape.arrow), [shape.arrow]);
    const going = useAppear(true, MOVE_MS);
    const opacity = useDerivedValue(() => (1 - going.get()) * (faded ? FADED : 1));
    return (
        <>
            <Path path={line} style="stroke" strokeWidth={width} strokeCap="butt" color={color} opacity={opacity} />
            <Path path={arrow} color={color} opacity={opacity} />
        </>
    );
}

// while a dragged box rests on a line, the two lines it would make if dropped there (from -> the box -> to), drawn
// straight from box to box and faded in
function GapLine({ from, to, color, m })
{
    const a = box_size(from);
    const b = box_size(to);
    const shape = useDerivedValue(() =>
    {
        const p = now_at(m, from);
        const q = now_at(m, to);
        return p === null || q === null ? null : route_shape(p.x, p.y, a.w, a.h, q.x, q.y, b.w, b.h, 0, 0, 0, 0);
    });
    const line = useDerivedValue(() => skia_path(shape.get()?.d));
    const arrow = useDerivedValue(() => skia_path(shape.get()?.arrow));
    const opacity = useAppear(true, SHOW_MS);
    return (
        <>
            <Path path={line} style="stroke" strokeWidth={3} strokeCap="butt" color={color} opacity={opacity} />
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

// a route's percentage, in the middle of its line (fading in when its box is selected)
function RoutePill({ from, to, id, plan, percent, bad, fonts, font_scale, colors, m })
{
    const shape = useRouteShape(from, to, id, plan, m);
    const transform = useDerivedValue(() =>
    {
        const s = shape.get();
        return s === null ? [] : [{ translateX: s.mx - PILL_W / 2 }, { translateY: s.my - PILL_H / 2 }];
    });
    const shown = useAppear(true, SHOW_MS);
    const opacity = useDerivedValue(() => shape.get() === null ? 0 : shown.get());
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
 *
 * Movement: a new box (fresh: the map was already showing) fades in, growing slightly; a picked-up one eases up; the
 * selection ring fades in. A ghost is a copy of a box that was just removed, fading out from where it was drawn
 * ({ x, y }) while moving to { to_x, to_y } (the bin, when dropped there), shrinking by shrink, from opacity alpha.
 */
function MapBox({ id, label, sub, changed = false, fonts, font_scale, colors, shadow, m, fresh = false, ghost = null, selected = false, ring = null, bad = false, guessed = false, leaving = false })
{
    const fixed = id === ENTRANCE || id === EXIT;
    const { w, h } = box_size(id);
    // 0 to 1: fading in (a new box) or out (a ghost)
    const life = useAppear(fresh || ghost !== null, MOVE_MS);
    const transform = useDerivedValue(() =>
    {
        const k = life.get();
        if (ghost !== null)
            return [{ translateX: blend(ghost.x, ghost.to_x, k) }, { translateY: blend(ghost.y, ghost.to_y, k) }, { scale: 1 - ghost.shrink * k }];
        const p = now_at(m, id);
        if (p === null)
            return [];
        const lifted = m.lift_id.get() === id ? 1 + 0.05 * m.lift.get() : 1;
        return [{ translateX: p.x }, { translateY: p.y }, { scale: (0.85 + 0.15 * k) * lifted }];
    });
    const shown = useDerivedValue(() =>
    {
        if (ghost !== null)
            return (1 - life.get()) * ghost.alpha;
        return now_at(m, id) === null ? 0 : life.get();
    });
    const ring_shown = useEased(selected ? 1 : 0, SHOW_MS);
    const dim = useEased(leaving ? DIMMED : 1, SHOW_MS);

    const edge = ring === "add" ? colors.accent_text : ring === "remove" || ring === "no" ? colors.error
        : bad ? colors.error : guessed ? colors.starred : changed ? colors.accent : fixed ? colors.text : colors.glass_edge;
    const border = ring ? 3 : changed ? 2 : 1.5;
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
            <Group opacity={dim}>
                <BoxShadow shadow={shadow} x={-w / 2} y={-h / 2} w={w} h={h} r={r} />
                <RoundedRect x={-w / 2} y={-h / 2} width={w} height={h} r={r} color={fill} />
                <Outline x={-w / 2} y={-h / 2} w={w} h={h} r={r} width={border} color={edge} />
                {/* the selection ring, over the usual edge (a ring from the + handle shows instead) */}
                {ring === null ? (
                    <Group opacity={ring_shown}>
                        <Outline x={-w / 2} y={-h / 2} w={w} h={h} r={r} width={3} color={colors.accent_text} />
                    </Group>
                ) : null}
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
// It moves to the box's left side when its right side is off the edge of the view, and pops in when it appears
function Handle({ id, position, tx, zoom, fit, colors, shadow })
{
    const shown = useAppear(true, SHOW_MS);
    const transform = useDerivedValue(() =>
    {
        const h = handle_point(position, id, tx.get(), zoom.get(), fit.get().w);
        return [{ translateX: h.x }, { translateY: h.y }, { scale: 0.6 + 0.4 * shown.get() }];
    });
    const r = HANDLE_SIZE / 2;
    const arm = 6;
    return (
        <Group transform={transform} opacity={shown}>
            <BoxShadow shadow={shadow} x={-r} y={-r} w={HANDLE_SIZE} h={HANDLE_SIZE} r={r} />
            <Circle cx={0} cy={0} r={r} color={colors.accent} />
            <Line p1={vec(-arm, 0)} p2={vec(arm, 0)} strokeWidth={2} strokeCap="round" color={colors.on_accent} />
            <Line p1={vec(0, -arm)} p2={vec(0, arm)} strokeWidth={2} strokeCap="round" color={colors.on_accent} />
        </Group>
    );
}

/**
 * The bin at the bottom while a station is dragged, with a soft red glow under it. It pops up with a little bounce;
 * when the station is over it, it grows, turns red, the glow brightens and the bin gives a wiggle.
 */
function Bin({ over })
{
    const { COLORS } = useTheme();
    const styles = useThemedStyles(make_styles);
    const shown = useAppear(true, BIN_MS);
    const grow = useEased(over ? 1 : 0, SHOW_MS);
    const bright = useEased(over ? 1 : 0.45, BIN_MS);
    const tilt = useSharedValue(0);
    useEffect(() =>
    {
        // a quick shake that dies down (just one when held still; Reduce Motion skips it)
        if (over)
            tilt.set(withSequence(
                withTiming(-14, { duration: 70 }), withTiming(11, { duration: 80 }), withTiming(-7, { duration: 80 }),
                withTiming(3, { duration: 70 }), withTiming(0, { duration: 70 }),
            ));
    }, [over, tilt]);
    const bin_style = useAnimatedStyle(() =>
    {
        // overshoots a touch on the way up
        const k = shown.get();
        const pop = 0.6 + 0.4 * k + 0.12 * Math.sin(Math.PI * k);
        return { transform: [{ scale: pop * (1 + 0.15 * grow.get()) }] };
    });
    const icon_style = useAnimatedStyle(() => ({ transform: [{ rotate: `${tilt.get()}deg` }] }));
    const glow_style = useAnimatedStyle(() => ({ opacity: bright.get() * shown.get() }));
    const glow = `radial-gradient(ellipse at center, rgba(${COLORS.error_rgb}, 0.5) 0%, rgba(${COLORS.error_rgb}, 0) 68%)`;
    return (
        <View style={styles.bin_spot}>
            <Animated.View style={[styles.bin_glow, { backgroundImage: glow }, glow_style]} />
            <Animated.View style={[styles.bin, over && styles.bin_over, bin_style]}>
                <Animated.View style={icon_style}>
                    <Ionicons name="trash-outline" size={28} color={over ? COLORS.surface_solid : COLORS.error} />
                </Animated.View>
            </Animated.View>
        </View>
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
    bin_over: { backgroundColor: COLORS.error },
    bin_spot: { width: BIN, height: BIN },
    // centred a little below the bin, so it lights the bottom of the screen
    bin_glow: { position: "absolute", width: GLOW_W, height: GLOW_H, left: (BIN - GLOW_W) / 2, top: (BIN - GLOW_H) / 2 + 24 },
});
