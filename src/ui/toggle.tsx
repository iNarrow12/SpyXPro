"use client";

/* Plain on/off switch used in the pre-join and settings screens. */
export function Toggle({
  on,
  onChange,
  label,
}: {
  on: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`switch ${on ? "on" : ""}`}
    />
  );
}
