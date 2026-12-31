"use client";

/* My rooms — permanent room cards with open/delete. */

import { useState } from "react";
import { ArrowUpRight, CalendarPlus, DoorClosed, DoorOpen, RotateCcw, Trash2 } from "lucide-react";
import { MdButton, MdIconButton } from "@/ui/material/buttons";
import { MdCard } from "@/ui/material/card";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import type { PermRoom } from "@/logic/types";
import { IconBadge } from "@/ui/icon-badge";
import { LockChip, PermGlyph } from "@/ui/room-glyphs";
import { PageHead } from "@/ui/page-heads";

export function RoomsTab({
  rooms,
  onOpen,
  onDelete,
  onNavigateNew,
}: {
  rooms: PermRoom[];
  onOpen: (r: PermRoom) => void;
  onDelete: (r: PermRoom) => void;
  onNavigateNew: () => void;
}) {
  const [pendingDelete, setPendingDelete] = useState<PermRoom | null>(null);

  return (
    <>
      <div className="flex flex-col gap-8">
        <PageHead
          title="My rooms"
          subtitle="Same room, same link — open them anytime."
          right={
            <span className="m3-badge">
              <DoorOpen size={14} strokeWidth={2} />
              {rooms.length} room{rooms.length === 1 ? "" : "s"}
            </span>
          }
        />

        {rooms.length === 0 ? (
          <MdCard className="p-10 sm:p-14 items-center gap-3 text-center animate-[fadeInUp_0.42s_var(--ease)_both]">
            <IconBadge size={56}>
              <DoorClosed size={24} strokeWidth={1.8} />
            </IconBadge>
            <h3 className="text-[16px] font-medium mt-1">No permanent rooms yet</h3>
            <p className="text-[13.5px] max-w-sm" style={{ color: "var(--text-3)" }}>
              Create one for anything recurring — weekly syncs, office hours, game nights.
            </p>
            <MdButton
              variant="filled"
              onClick={onNavigateNew}
              icon={<CalendarPlus size={18} />}
              className="mt-3"
            >
              Create a room
            </MdButton>
          </MdCard>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 animate-[fadeInUp_0.42s_var(--ease)_both]">
            {rooms.map((p) => (
              <MdCard key={p.name} className="m3-row-card">
                <PermGlyph active={p.status === "active"} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-[15px] truncate">{p.name}</span>
                    {p.password && <LockChip />}
                  </div>
                  <div
                    className="text-[13px] flex items-center gap-1.5 mt-0.5"
                    style={{ color: "var(--text-3)" }}
                  >
                    {p.status === "active" ? (
                      <>
                        <span className="live-dot" style={{ width: 7, height: 7 }} />
                        <span style={{ color: "var(--green)" }}>active now</span>
                      </>
                    ) : (
                      <>
                        <RotateCcw size={12} strokeWidth={2.2} />
                        <span>ended — reopen anytime</span>
                      </>
                    )}
                  </div>
                </div>
                <MdButton
                  variant="tonal"
                  size="sm"
                  onClick={() => onOpen(p)}
                  icon={<ArrowUpRight size={15} strokeWidth={2.2} />}
                >
                  Open
                </MdButton>
                <MdIconButton danger label={`Delete ${p.name}`} onClick={() => setPendingDelete(p)}>
                  <Trash2 size={18} />
                </MdIconButton>
              </MdCard>
            ))}
          </div>
        )}
      </div>
      <ConfirmDialog
        open={!!pendingDelete}
        title={pendingDelete ? `Delete “${pendingDelete.name}”?` : ""}
        message="This permanent room is removed from your list. Its name becomes free to use again."
        confirmLabel="Delete room"
        danger
        onConfirm={() => {
          if (pendingDelete) onDelete(pendingDelete);
          setPendingDelete(null);
        }}
        onCancel={() => setPendingDelete(null)}
      />
    </>
  );
}
