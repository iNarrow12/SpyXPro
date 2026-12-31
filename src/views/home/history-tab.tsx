'use client'

/* History — recent meetings with one-click rejoin. */

import { Copy, History } from "lucide-react";
import { MdButton, MdIconButton } from "@/ui/material/buttons";
import { MdCard } from "@/ui/material/card";
import type { HistoryEntry } from "@/logic/types";
import { PageHead } from "@/ui/page-heads";

function HistoryRow({
  entry,
  onRejoin,
  onCopy,
}: {
  entry: HistoryEntry;
  onRejoin: () => void;
  onCopy: () => void;
}) {
  return (
    <div className="flex items-center gap-3 sm:gap-4 px-5 sm:px-7 py-3.5 hover:bg-[var(--hover-soft)] transition-colors">
      <span className="m3-avatar-dot">
        <History size={17} strokeWidth={1.8} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="font-medium text-[15px] truncate">{entry.title}</div>
        <div className="text-[13px] truncate mt-0.5" style={{ color: "var(--text-3)" }}>
          {entry.day} · {entry.time}
          {entry.duration ? ` · ${entry.duration}` : ""}
          {entry.host ? ` · Hosted by ${entry.host}` : ""}
          {` · ${entry.id}`}
        </div>
      </div>
      <MdButton variant="tonal" size="sm" onClick={onRejoin}>
        Rejoin
      </MdButton>
      <MdIconButton label="Copy invite link" onClick={onCopy}>
        <Copy size={18} />
      </MdIconButton>
    </div>
  );
}

export function HistoryTab({
  entries,
  onRejoin,
  onCopy,
}: {
  entries: HistoryEntry[];
  onRejoin: (e: HistoryEntry) => void;
  onCopy: (e: HistoryEntry) => void;
}) {
  return (
    <div className="flex flex-col gap-8">
      <PageHead
        title="History"
        subtitle="Meetings you joined recently — rejoin them in one click."
      />

      <MdCard className="m3-list overflow-hidden animate-[fadeInUp_0.42s_var(--ease)_both]">
        {entries.length === 0 ? (
          <div className="p-10 sm:p-14 flex flex-col items-center gap-3 text-center">
            <span className="m3-avatar-dot">
              <History size={20} strokeWidth={1.8} />
            </span>
            <h3 className="text-[16px] font-medium mt-1">No recent meetings</h3>
            <p className="text-[13.5px] max-w-sm" style={{ color: "var(--text-3)" }}>
              Meetings you start or join show up here on this device.
            </p>
          </div>
        ) : (
          entries.map((e) => (
            <HistoryRow
              key={`${e.id}-${e.day}-${e.time}`}
              entry={e}
              onRejoin={() => onRejoin(e)}
              onCopy={() => onCopy(e)}
            />
          ))
        )}
      </MdCard>
      <p className="text-[13px] px-1" style={{ color: "var(--text-3)" }}>
        Recent meetings from this browser. Rejoin opens the same room ID with a fresh session.
      </p>
    </div>
  );
}
