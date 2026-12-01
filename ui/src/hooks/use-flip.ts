import { useLayoutEffect, useRef } from "react";

const EASING = "cubic-bezier(0.2, 0, 0, 1)";
const DURATION = 200;

/** Which way a list runs: "y" stacks its items, "x" puts them side by side. */
export type Axis = "x" | "y";

/** Slides started here, so a new slide can take over from one still running. */
const slides = new WeakMap<HTMLElement, Animation>();

const translate = (axis: Axis, d: number) => `translate${axis.toUpperCase()}(${d}px)`;

/** An item's position along the list's axis, relative to the list. */
export const offsetOf = (el: HTMLElement, axis: Axis) => (axis === "x" ? el.offsetLeft : el.offsetTop);
/** An item's length along the list's axis. */
export const sizeOf = (el: HTMLElement, axis: Axis) => (axis === "x" ? el.offsetWidth : el.offsetHeight);

/** The offset along `axis` an element is drawn at right now (a running slide or an inline transform). */
export function currentShift(el: HTMLElement, axis: Axis = "y"): number {
  const t = getComputedStyle(el).transform;
  if (!t || t === "none") return 0;
  const m = new DOMMatrixReadOnly(t);
  return axis === "x" ? m.m41 : m.m42;
}

/** Draws an element `d` pixels away from its place along `axis` and slides it back. */
export function slideFrom(el: HTMLElement, d: number, duration = DURATION, axis: Axis = "y") {
  slides.get(el)?.cancel();
  if (Math.abs(d) < 1) return;
  const a = el.animate([{ transform: translate(axis, d) }, { transform: translate(axis, 0) }], { duration, easing: EASING });
  slides.set(el, a);
  a.onfinish = a.oncancel = () => slides.get(el) === a && slides.delete(el);
}

/**
 * Slides a list's items to their new places when their order changes, instead of jumping.
 * Items are the list's direct children with a `data-flip-key`; the list must be the items'
 * offset parent (position: relative). `order` identifies the order (e.g. the keys joined);
 * `skip` is an item placed by hand (being dragged).
 */
export function useFlip(listRef: React.RefObject<HTMLElement | null>, order: string, skip?: string | null, axis: Axis = "y") {
  const offsets = useRef(new Map<string, number>());
  const lastOrder = useRef(order);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const items = [...list.children].filter((el): el is HTMLElement => el instanceof HTMLElement && !!el.dataset.flipKey);
    if (order !== lastOrder.current) {
      for (const el of items) {
        const key = el.dataset.flipKey!;
        const before = offsets.current.get(key);
        if (key === skip || before === undefined) continue;
        // From where it is drawn now, including any slide still running.
        const running = slides.has(el) ? currentShift(el, axis) : 0;
        slideFrom(el, before + running - offsetOf(el, axis), DURATION, axis);
      }
    }
    offsets.current = new Map(items.map((el) => [el.dataset.flipKey!, offsetOf(el, axis)]));
    lastOrder.current = order;
  });
}
