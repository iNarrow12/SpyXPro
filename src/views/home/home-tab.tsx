"use client";

/* Home tab — clock, quick actions (Create / Join / Start) and the
   schedule-style live room panel. The join dialog lives in join-dialog.tsx. */

import { useEffect, useState } from "react";
import {
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  MoreHorizontal,
  Plus,
  Radio,
  RefreshCw,
} from "lucide-react";
import { MdButton, MdIconButton } from "@/ui/material/buttons";
import { CreateTileIcon, InstantTileIcon, JoinTileIcon } from "@/ui/action-tiles";
import { JoinDialog } from "./join-dialog";
import type { ActiveRoom } from "@/logic/types";

export function HomeTab({
  toast,
  liveRooms,
  onStartInstant,
  onNewMeeting,
  onJoinValue,
  onJoinRoom,
  onCopyRoom,
  onRefreshLive,
  onOpenLive,
}: {
  toast: (msg: string) => void;
  liveRooms: ActiveRoom[];
  onStartInstant: () => void;
  onNewMeeting: () => void;
  onJoinValue: (v: string) => string | null;
  onJoinRoom: (r: ActiveRoom) => void;
  onCopyRoom: (r: ActiveRoom) => void;
  onRefreshLive: () => void;
  onOpenLive: () => void;
}) {
  const [now, setNow] = useState(() => new Date());
  const [joinOpen, setJoinOpen] = useState(false);
  const [dayOffset, setDayOffset] = useState(0);
  const [panelMenu, setPanelMenu] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  const clock = now.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  const dateLong = now.toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
  });

  const viewDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset);
  const viewMonthDay = viewDay.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const dayLabel =
    dayOffset === 0
      ? `Today, ${viewMonthDay}`
      : dayOffset === 1
        ? `Tomorrow, ${viewMonthDay}`
        : `${viewDay.toLocaleDateString("en-US", { weekday: "short" })}, ${viewMonthDay}`;

  return (
    <div className="zhome">
      {/* clock + date */}
      <div className="zhome-hero">
        <h1 className="zhome-clock">{clock}</h1>
        <p className="zhome-date">{dateLong}</p>
      </div>

      {/* quick actions */}
      <div className="zhome-actions">
        <div className="zhome-action-wrap">
          <button
            type="button"
            className="z-tile z-tile-orange"
            aria-label="Create"
            onClick={onNewMeeting}
          >
            <CreateTileIcon />
          </button>
          <span className="zhome-action-label plain">Create</span>
        </div>

        <div className="zhome-action-wrap">
          <button
            type="button"
            className="z-tile z-tile-blue"
            aria-label="Join"
            onClick={() => setJoinOpen(true)}
          >
            <JoinTileIcon />
          </button>
          <span className="zhome-action-label plain">Join</span>
        </div>

        <div className="zhome-action-wrap">
          <button
            type="button"
            className="z-tile z-tile-blue"
            aria-label="Start"
            onClick={onStartInstant}
          >
            <InstantTileIcon />
          </button>
          <span className="zhome-action-label plain">Start</span>
        </div>
      </div>

      {/* live room panel — rounded calendar-style sheet */}
      <div className="z-panel animate-[fadeInUp_0.4s_var(--ease)_both]">
        <div className="z-panel-head">
          <button
            type="button"
            className="z-icon-btn"
            aria-label="New meeting"
            title="New meeting"
            onClick={onNewMeeting}
          >
            <Plus size={17} strokeWidth={2} />
          </button>
          <button
            type="button"
            className="z-panel-title"
            aria-label="Back to today"
            onClick={() => setDayOffset(0)}
          >
            {dayLabel}
            <ChevronDown size={14} strokeWidth={2.2} />
          </button>
        </div>
        <div className="z-panel-toolbar">
          <button type="button" className="z-chip" onClick={() => setDayOffset(0)}>
            <CalendarDays size={14} strokeWidth={1.8} />
            Today
          </button>
          <button
            type="button"
            className="z-icon-btn sm"
            aria-label="Previous day"
            disabled={dayOffset === 0}
            onClick={() => setDayOffset((d) => Math.max(0, d - 1))}
          >
            <ChevronLeft size={15} strokeWidth={2} />
          </button>
          <button
            type="button"
            className="z-icon-btn sm"
            aria-label="Next day"
            onClick={() => setDayOffset((d) => Math.min(14, d + 1))}
          >
            <ChevronRight size={15} strokeWidth={2} />
          </button>
          <div className="relative ml-auto flex-none">
            <button
              type="button"
              className="z-icon-btn sm"
              aria-label="Panel options"
              aria-expanded={panelMenu}
              onClick={() => setPanelMenu((v) => !v)}
            >
              <MoreHorizontal size={16} strokeWidth={2} />
            </button>
            {panelMenu && (
              <>
                <div className="z-scrim" onClick={() => setPanelMenu(false)} />
                <div className="z-pop right" role="menu">
                  <button
                    type="button"
                    className="z-pop-item"
                    onClick={() => {
                      setPanelMenu(false);
                      onRefreshLive();
                      toast("Live rooms refreshed");
                    }}
                  >
                    <RefreshCw size={16} /> Refresh list
                  </button>
                  <button
                    type="button"
                    className="z-pop-item"
                    onClick={() => {
                      setPanelMenu(false);
                      onOpenLive();
                    }}
                  >
                    <Radio size={16} /> Open Live rooms
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
        <div className="z-panel-body">
          {dayOffset === 0 && liveRooms.length > 0 ? (
            <div className="flex flex-col gap-2.5">
              {liveRooms.map((r) => (
                <div key={r.id} className="z-event">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <span className="z-event-title">{r.title}</span>
                      <span className="z-event-meta">
                        <span className="live-dot" />
                        Live now · {r.count}/8 in the room
                      </span>
                      <span className="z-event-line">Hosted by {r.host}</span>
                      <span className="z-event-line">Room ID: {r.id}</span>
                    </div>
                    <div className="flex items-center gap-1.5 flex-none pt-0.5">
                      <MdButton variant="tonal" size="sm" onClick={() => onJoinRoom(r)}>
                        Join
                      </MdButton>
                      <MdIconButton label="Copy invite link" onClick={() => onCopyRoom(r)}>
                        <Copy size={18} />
                      </MdIconButton>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="min-h-[220px] grid place-items-center text-center">
              <div>
                <p className="text-[14px] font-medium">
                  No live rooms {dayOffset === 0 ? "right now" : "on this day"}
                </p>
                <p className="text-[13px] mt-1.5 max-w-[300px]" style={{ color: "var(--text-3)" }}>
                  {dayOffset === 0
                    ? "Start one with Meet above — it shows up here instantly."
                    : "Live rooms appear on the day they start."}
                </p>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* join dialog */}
      {joinOpen && (
        <JoinDialog
          onClose={() => setJoinOpen(false)}
          onJoinValue={(value) => {
            const error = onJoinValue(value);
            if (!error) setJoinOpen(false);
            return error;
          }}
        />
      )}
    </div>
  );
}
