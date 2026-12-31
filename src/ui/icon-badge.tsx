"use client";

/* Rounded square behind an icon — list rows and empty states. */
export function IconBadge({
  children,
  tone = "neutral",
  size = 48,
}: {
  children: React.ReactNode;
  tone?: "neutral" | "blue";
  size?: number;
}) {
  return (
    <span
      className="m3-icon-badge"
      style={{
        width: size,
        height: size,
        borderRadius: Math.min(12, Math.round(size * 0.26)),
        background: tone === "blue" ? "rgba(26, 127, 75, 0.10)" : "var(--surface-2)",
        color: tone === "blue" ? "var(--green)" : "var(--text-2)",
      }}
    >
      {children}
    </span>
  );
}
