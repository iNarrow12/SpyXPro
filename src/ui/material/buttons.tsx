"use client";

import { useRef, type CSSProperties, type ReactNode } from "react";
import { useMdProps, useMdEvent } from "./shared";

/* Filled / tonal / outlined / text buttons on the Material custom elements. */

type MdButtonTag =
  | "md-filled-button"
  | "md-filled-tonal-button"
  | "md-outlined-button"
  | "md-text-button";

const BUTTON_TAGS: Record<"filled" | "tonal" | "outlined" | "text", MdButtonTag> = {
  filled: "md-filled-button",
  tonal: "md-filled-tonal-button",
  outlined: "md-outlined-button",
  text: "md-text-button",
};

export function MdButton({
  variant = "filled",
  size = "md",
  icon,
  children,
  onClick,
  disabled = false,
  className,
  style,
}: {
  variant?: "filled" | "tonal" | "outlined" | "text";
  size?: "md" | "sm";
  icon?: ReactNode;
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLElement | null>(null);
  useMdProps(ref, { disabled }, [disabled]);
  useMdEvent(ref, "click", (_el, event) => {
    if (disabled) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    // Custom elements inside a <form> confuse React 19's submitter tracking
    // (FormData(form, submitter) throws for non-native buttons). Keep the
    // click local — the action is handled here anyway.
    event.stopPropagation();
    onClick?.();
  });

  const Tag = BUTTON_TAGS[variant];
  const cls = ["md-btn shrink-0", size === "sm" ? "md-btn-sm" : "", className ?? ""]
    .filter(Boolean)
    .join(" ");

  return (
    <Tag ref={ref} className={cls} style={style}>
      {icon ? (
        <span slot="icon" className="md-icon-slot">
          {icon}
        </span>
      ) : null}
      {children}
    </Tag>
  );
}

export function MdIconButton({
  children,
  onClick,
  label,
  disabled = false,
  danger = false,
  variant = "standard",
  className,
  style,
}: {
  children: ReactNode;
  onClick?: () => void;
  label: string;
  disabled?: boolean;
  danger?: boolean;
  variant?: "standard" | "tonal";
  className?: string;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLElement | null>(null);
  useMdProps(ref, { disabled }, [disabled]);
  useMdEvent(ref, "click", (_el, event) => {
    if (disabled) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    onClick?.();
  });

  const cls = ["shrink-0", danger ? "md-icon-danger" : "", className ?? ""]
    .filter(Boolean)
    .join(" ");
  const Tag =
    variant === "tonal" ? "md-filled-tonal-icon-button" : "md-icon-button";

  return (
    <Tag ref={ref} className={cls} style={style} aria-label={label} title={label}>
      {children}
    </Tag>
  );
}
