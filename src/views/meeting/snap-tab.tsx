"use client";

/* Side-panel snapshots tab — captured tiles grid with share/copy/delete. */

import { useState } from "react";
import { Camera, Copy, Maximize2, Share2, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import type { Snap } from "@/logic/types";

export function SnapTab({
  snapshots,
  onOpen,
  onCopy,
  onShare,
  onDelete,
  onClear,
}: {
  snapshots: Snap[];
  onOpen: (s: Snap) => void;
  onCopy: (s: Snap) => void;
  onShare: (s: Snap) => void;
  onDelete: (s: Snap) => void;
  onClear: () => void;
}) {
  const [confirmClear, setConfirmClear] = useState(false);

  return (
    <>
      <div className="flex-1 overflow-y-auto scroll p-4 flex flex-col gap-3">
        <p className="text-xs leading-relaxed" style={{ color: "var(--text-3)" }}>
          Snapshots are saved in your browser only — never uploaded. Open one to view it full
          size, copy, share, or download it.
        </p>
        <div className="flex items-center justify-between">
          <span className="chip" style={{ height: 26, fontSize: 12 }}>
            <Camera size={12} />
            {snapshots.length} saved
          </span>
          {snapshots.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost-danger btn-sm"
              onClick={() => setConfirmClear(true)}
            >
              <Trash2 size={14} />
              Clear all
            </button>
          )}
        </div>

        {snapshots.length === 0 ? (
          <div className="text-sm text-center py-10" style={{ color: "var(--text-3)" }}>
            No snapshots yet. Tap the camera icon on a tile, or use the snapshot button in the
            control bar.
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            {snapshots.map((s) => (
              <div key={s.id} className="card p-2 msg" style={{ borderRadius: 14 }}>
                <button
                  type="button"
                  className="block w-full rounded-lg overflow-hidden cursor-pointer"
                  aria-label={`View snapshot of ${s.name}`}
                  onClick={() => onOpen(s)}
                >
                  <img
                    src={s.src}
                    alt={`Snapshot of ${s.name}`}
                    className="w-full object-cover"
                    style={{ aspectRatio: "16 / 9" }}
                  />
                </button>
                <div className="flex items-center justify-between px-1 pt-1.5">
                  <span className="text-[11.5px] truncate" style={{ color: "var(--text-2)" }}>
                    {s.name} · {s.kind} · {s.time}
                  </span>
                </div>
                <div className="flex items-center gap-0.5 px-0.5 pb-0.5">
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 30, height: 30 }}
                    title="View snapshot"
                    aria-label={`View snapshot of ${s.name}`}
                    onClick={() => onOpen(s)}
                  >
                    <Maximize2 size={14} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 30, height: 30 }}
                    title="Copy image"
                    aria-label="Copy image"
                    onClick={() => onCopy(s)}
                  >
                    <Copy size={14} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 30, height: 30 }}
                    title="Share"
                    aria-label="Share snapshot"
                    onClick={() => onShare(s)}
                  >
                    <Share2 size={14} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn danger ml-auto"
                    style={{ width: 30, height: 30 }}
                    title="Delete"
                    aria-label="Delete snapshot"
                    onClick={() => onDelete(s)}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      <ConfirmDialog
        open={confirmClear}
        title="Clear all snapshots?"
        message={`This removes all ${snapshots.length} snapshot${snapshots.length === 1 ? "" : "s"} from this browser.`}
        confirmLabel="Clear all"
        danger
        onConfirm={() => {
          setConfirmClear(false);
          onClear();
        }}
        onCancel={() => setConfirmClear(false)}
      />
    </>
  );
}
