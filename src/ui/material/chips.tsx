"use client";

import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { useMdProps, useMdEvent, type MdEl } from "./shared";

/* md-filter-chip — controlled selection (the chip toggles itself on click,
   so we restore the controlled state after every click). */
export function MdFilterChip({
  selected,
  onSelect,
  icon,
  children,
  className,
  style,
}: {
  selected: boolean;
  onSelect: () => void;
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLElement | null>(null);
  const selectedRef = useRef(selected);
  useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);

  useMdProps(ref, { selected }, [selected]);
  useMdEvent(ref, "click", () => {
    onSelect();
    Promise.resolve().then(() => {
      const node = ref.current as MdEl | null;
      if (node && node.selected !== selectedRef.current) {
        node.selected = selectedRef.current;
      }
    });
  });

  return (
    <md-filter-chip ref={ref} className={className} style={style}>
      {icon ? (
        <span slot="icon" className="md-icon-slot">
          {icon}
        </span>
      ) : null}
      {children}
    </md-filter-chip>
  );
}

/* md-assist-chip — a plain action chip. */
export function MdAssistChip({
  icon,
  onClick,
  children,
  className,
  style,
}: {
  icon?: ReactNode;
  onClick?: () => void;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLElement | null>(null);
  useMdEvent(ref, "click", () => onClick?.());

  return (
    <md-assist-chip ref={ref} className={className} style={style}>
      {icon ? (
        <span slot="icon" className="md-icon-slot">
          {icon}
        </span>
      ) : null}
      {children}
    </md-assist-chip>
  );
}
