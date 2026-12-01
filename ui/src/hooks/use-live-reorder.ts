import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { currentShift, offsetOf, sizeOf, slideFrom, useFlip, type Axis } from "@/hooks/use-flip";

/** Pointer travel before a press becomes a drag. */
const THRESHOLD = 4;

type Options = {
  /** Item ids in their current order. */
  ids: string[];
  /** The id of the item a press starts dragging, or null if the press isn't a drag handle. */
  pick: (target: HTMLElement) => string | null;
  /** Called when a drag ends somewhere new: `index` is the item's place among the others. */
  onDrop: (id: string, index: number) => void;
  /** "y" (default) for a list dragged up and down, "x" for a row (tabs) dragged sideways. */
  axis?: Axis;
};

/** `ids` with `id` moved to `index` among the others. */
export function moveTo(ids: string[], id: string, index: number): string[] {
  const rest = ids.filter((x) => x !== id);
  rest.splice(index, 0, id);
  return rest;
}

/**
 * Drag items of a list along its axis. The list reorders live while dragging (the others slide
 * out of the way) and the dragged item follows the pointer. A press without movement stays a
 * click. Items are the list's direct children with `data-flip-key={id}`; the list must be
 * position: relative.
 */
export function useLiveReorder({ ids, pick, onDrop, axis = "y" }: Options) {
  const listRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: string; index: number } | null>(null);
  // Where the dragged item is held: the pointer's place in the list, and where on the item it grabbed.
  const held = useRef<{ id: string; grab: number; at: number } | null>(null);

  const order = useMemo(() => (drag ? moveTo(ids, drag.id, drag.index) : ids), [ids, drag]);
  useFlip(listRef, order.join("\n"), drag?.id, axis);

  const itemEl = (id: string) =>
    listRef.current?.querySelector<HTMLElement>(`:scope > [data-flip-key="${CSS.escape(id)}"]`) ?? null;

  /** Draws the dragged item under the pointer, kept within the list. */
  const follow = () => {
    const h = held.current;
    const list = listRef.current;
    const el = h && itemEl(h.id);
    if (!h || !list || !el) return;
    const length = axis === "x" ? list.scrollWidth : list.offsetHeight;
    const pos = Math.max(0, Math.min(h.at - h.grab, length - sizeOf(el, axis)));
    el.style.transform = `translate${axis.toUpperCase()}(${pos - offsetOf(el, axis)}px)`;
  };
  // Its place in the list changes as the order does; keep it under the pointer.
  useLayoutEffect(follow);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || ids.length < 2) return;
    const id = pick(e.target as HTMLElement);
    const list = listRef.current;
    if (!id || !list) return;

    const coord = (ev: { clientX: number; clientY: number }) => (axis === "x" ? ev.clientX : ev.clientY);
    const start = coord(e);
    const from = ids.indexOf(id);
    let index = from;
    let active = false;
    // The pointer's place in the list's own coordinates (a row of tabs may be scrolled).
    const inList = (c: number) => {
      const r = list.getBoundingClientRect();
      return axis === "x" ? c - r.left + list.scrollLeft : c - r.top;
    };

    const onMove = (ev: PointerEvent) => {
      if (!active) {
        if (Math.abs(coord(ev) - start) < THRESHOLD) return;
        const el = itemEl(id);
        if (!el) return;
        active = true;
        held.current = { id, grab: inList(start) - offsetOf(el, axis), at: inList(coord(ev)) };
        setDrag({ id, index });
        document.body.style.cursor = "grabbing";
      }
      const h = held.current!;
      h.at = inList(coord(ev));
      // Its place: after every other item whose middle comes before the pointer.
      const others = [...list.children].filter(
        (el): el is HTMLElement => el instanceof HTMLElement && !!el.dataset.flipKey && el.dataset.flipKey !== id,
      );
      const next = others.filter((el) => offsetOf(el, axis) + sizeOf(el, axis) / 2 < h.at).length;
      if (next !== index) {
        index = next;
        setDrag({ id, index });
      }
      follow();
    };

    const finish = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      document.body.style.cursor = "";
      // Settle into its place from where it was let go.
      const el = itemEl(id);
      if (el && active) {
        const shift = currentShift(el, axis);
        el.style.transform = "";
        slideFrom(el, shift, 150, axis);
      }
      held.current = null;
      setDrag(null);
    };
    const swallowClick = (ev: Event) => ev.stopPropagation();
    const onUp = () => {
      finish();
      if (!active) return;
      // The drag ends in a click on the item; it shouldn't act on it.
      window.addEventListener("click", swallowClick, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallowClick, { capture: true }), 0);
      if (index !== from) onDrop(id, index);
    };
    const onCancel = () => {
      index = from;
      finish();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  return { listRef, onPointerDown, order, dragId: drag?.id ?? null };
}
