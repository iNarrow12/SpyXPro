"use client";

import {
  DoorClosed,
  DoorOpen,
  Hash,
  Lock,
  RadioTower,
  RotateCcw,
  Users,
} from "lucide-react";

/* Room status visuals: sharp glyphs, LIVE pill, seat meter, code + lock chips.
   Used across My rooms / Live rooms rows and the home schedule panel. */

/** Broadcast tower tile + heartbeat dot — used on Live rooms rows. */
export function LiveGlyph() {
  return (
    <span className="z-glyph z-glyph-live" aria-hidden="true">
      <RadioTower size={19} strokeWidth={2} />
      <span className="z-glyph-dot" />
    </span>
  );
}

/** Door tile — open = live right now, closed = ended, reopenable. */
export function PermGlyph({ active }: { active: boolean }) {
  return (
    <span
      className={`z-glyph ${active ? "z-glyph-live" : "z-glyph-idle"}`}
      aria-hidden="true"
    >
      {active ? (
        <>
          <DoorOpen size={19} strokeWidth={2} />
          <span className="z-glyph-dot" />
        </>
      ) : (
        <>
          <DoorClosed size={19} strokeWidth={2} />
          <span className="z-glyph-corner">
            <RotateCcw size={9} strokeWidth={2.8} />
          </span>
        </>
      )}
    </span>
  );
}

/** Tiny red LIVE pill with a 3-bar equalizer "heartbeat". */
export function LiveChip() {
  return (
    <span className="z-live-chip" aria-hidden="true">
      <span className="z-eq">
        <i />
        <i />
        <i />
      </span>
      LIVE
    </span>
  );
}

/** Occupancy badge: users count + 8-segment seat meter. */
export function CapacityMeter({ count }: { count: number }) {
  return (
    <span className="m3-badge z-cap" title={`${count} of 8 seats in use`}>
      <Users size={14} strokeWidth={2} />
      {count}/8
      <span className="z-cap-meter">
        {Array.from({ length: 8 }, (_, i) => (
          <i key={i} className={i < count ? "on" : ""} />
        ))}
      </span>
    </span>
  );
}

/** Monospace room-code chip with a tiny hash. */
export function CodeChip({ id }: { id: string }) {
  return (
    <span className="z-code-chip">
      <Hash size={10} strokeWidth={2.6} />
      {id}
    </span>
  );
}

/** Password chip shown next to protected room names. */
export function LockChip() {
  return (
    <span className="z-lock-chip">
      <Lock size={10} strokeWidth={2.6} />
      Protected
    </span>
  );
}
