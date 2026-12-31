"use client";

/* Live rooms — discoverable meetings with a live heartbeat. */

import { RadioTower, RefreshCw } from "lucide-react";
import { MdCard } from "@/ui/material/card";
import { MdIconButton } from "@/ui/material/buttons";
import { IconBadge } from "@/ui/icon-badge";
import { LiveRow } from "@/views/home/live-row";
import { PageHead } from "@/ui/page-heads";
import type { ActiveRoom } from "@/logic/types";

export function LiveTab({
  rooms,
  updated,
  spinning,
  onRefresh,
  onJoin,
  onCopy,
}: {
  rooms: ActiveRoom[];
  updated: string;
  spinning: boolean;
  onRefresh: () => void;
  onJoin: (r: ActiveRoom) => void;
  onCopy: (r: ActiveRoom) => void;
}) {
  return (
    <div className="flex flex-col gap-8">
      <PageHead
        title="Live rooms"
        subtitle="Discoverable meetings with a live heartbeat."
        right={
          <div className="flex items-center gap-2">
            <span className="text-[13px]" style={{ color: "var(--text-3)" }}>
              Updated {updated}
            </span>
            <MdIconButton variant="tonal" label="Refresh active rooms" onClick={onRefresh}>
              <RefreshCw size={18} className={spinning ? "animate-spin" : ""} />
            </MdIconButton>
          </div>
        }
      />

      <MdCard className="m3-list overflow-hidden animate-[fadeInUp_0.42s_var(--ease)_both]">
        {rooms.length === 0 ? (
          <div className="p-10 sm:p-14 flex flex-col items-center gap-3 text-center">
            <IconBadge size={64}>
              <RadioTower size={28} strokeWidth={1.8} />
            </IconBadge>
            <h3 className="text-[16px] font-medium mt-1">No live meetings</h3>
            <p className="text-[13.5px] max-w-sm" style={{ color: "var(--text-3)" }}>
              Start a meeting or check back in a minute.
            </p>
          </div>
        ) : (
          rooms.map((r) => (
            <LiveRow key={r.id} room={r} onJoin={() => onJoin(r)} onCopy={() => onCopy(r)} />
          ))
        )}
      </MdCard>
      <p className="text-[13px] px-1" style={{ color: "var(--text-3)" }}>
        Lists refresh automatically every 30 seconds. Shown: started meetings with a live heartbeat.
      </p>
    </div>
  );
}
