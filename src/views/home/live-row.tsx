"use client";

import { LogIn, Link2 } from "lucide-react";
import { MdButton, MdIconButton } from "@/ui/material/buttons";
import { LiveGlyph, LiveChip, CapacityMeter, CodeChip } from "@/ui/room-glyphs";
import type { ActiveRoom } from "@/logic/types";

/* One live-room row — used on the home panel and the Live rooms tab. */
export function LiveRow({
  room,
  onJoin,
  onCopy,
}: {
  room: ActiveRoom;
  onJoin: () => void;
  onCopy: () => void;
}) {
  return (
    <div className="flex items-center gap-3 sm:gap-4 px-5 sm:px-7 py-3.5 hover:bg-[var(--hover-soft)] transition-colors">
      <LiveGlyph />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="font-medium text-[15px] truncate">{room.title}</span>
          <LiveChip />
        </div>
        <div
          className="text-[13px] flex items-center gap-1.5 mt-1 min-w-0"
          style={{ color: "var(--text-3)" }}
        >
          <span className="truncate">{room.host}</span>
          <span className="flex-none">·</span>
          <CodeChip id={room.id} />
        </div>
      </div>
      <CapacityMeter count={room.count} />
      <MdButton variant="tonal" size="sm" onClick={onJoin} icon={<LogIn size={15} strokeWidth={2.2} />}>
        Join
      </MdButton>
      <MdIconButton label="Copy invite link" onClick={onCopy}>
        <Link2 size={18} />
      </MdIconButton>
    </div>
  );
}
