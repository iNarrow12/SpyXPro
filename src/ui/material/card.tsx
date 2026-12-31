"use client";

import { useRef, type CSSProperties, type ReactNode } from "react";
import { useMaterialWeb } from "@/logic/material-web";
import { useMdEvent } from "./shared";

/* md-filled-card / md-elevated-card / md-outlined-card wrapper. */
export function MdCard({
  variant = "filled",
  interactive = false,
  onClick,
  children,
  className,
  style,
}: {
  variant?: "filled" | "elevated" | "outlined";
  interactive?: boolean;
  onClick?: () => void;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLElement | null>(null);
  useMaterialWeb();
  useMdEvent(ref, "click", () => {
    if (interactive) onClick?.();
  });
  useMdEvent(ref, "keydown", (_el, event) => {
    if (!interactive) return;
    const key = (event as KeyboardEvent).key;
    if (key === "Enter" || key === " ") {
      event.preventDefault();
      onClick?.();
    }
  });

  const Tag =
    variant === "elevated"
      ? "md-elevated-card"
      : variant === "outlined"
        ? "md-outlined-card"
        : "md-filled-card";
  const cls = [
    "md-card",
    interactive ? "md-card-interactive" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <Tag
      ref={ref}
      className={cls}
      style={style}
      role={interactive ? "button" : undefined}
      tabIndex={interactive ? 0 : undefined}
    >
      {children}
    </Tag>
  );
}
