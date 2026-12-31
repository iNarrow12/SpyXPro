"use client";

import { useEffect, useRef, type RefObject } from "react";
import { loadMaterialWeb } from "@/logic/material-web";

/* Internal plumbing shared by the Material Web wrapper components.
   The custom elements live in light DOM, so props are set imperatively
   and events are bound with DOM listeners instead of React synthetic ones. */

export type MdEl = HTMLElement & Record<string, unknown>;

export function applyProps(el: MdEl, props: Record<string, unknown>): void {
  for (const key of Object.keys(props)) {
    const value = props[key];
    if (el[key] !== value) el[key] = value;
  }
}

/** Sets custom-element properties now, and again after the definitions load. */
export function useMdProps(
  ref: RefObject<HTMLElement | null>,
  props: Record<string, unknown>,
  deps: unknown[],
): void {
  useEffect(() => {
    const apply = (el: HTMLElement | null) => {
      if (el) applyProps(el as MdEl, props);
    };
    apply(ref.current);
    let cancelled = false;
    void loadMaterialWeb().then(() => {
      if (!cancelled) apply(ref.current);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/** Binds a DOM event listener on the custom element (it lives in light DOM). */
export function useMdEvent(
  ref: RefObject<HTMLElement | null>,
  eventName: string,
  handler: (el: MdEl, event: Event) => void,
): void {
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  }, [handler]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const listener = (event: Event) => handlerRef.current(el as MdEl, event);
    el.addEventListener(eventName, listener);
    return () => el.removeEventListener(eventName, listener);
  }, [ref, eventName]);
}
