"use client";

import { initials } from "@/logic/ui-helpers";

/* Round initials avatar — the only visual used everywhere people appear. */
export function Avatar({
  name,
  color,
  size = 40,
  className = "",
}: {
  name: string;
  color: string;
  size?: number;
  className?: string;
}) {
  return (
    <span
      className={`avatar ${className}`}
      style={{ width: size, height: size, background: color, fontSize: Math.max(11, size * 0.4) }}
    >
      {initials(name)}
    </span>
  );
}
