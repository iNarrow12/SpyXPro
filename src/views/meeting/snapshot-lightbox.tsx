"use client";

/* Snapshot lightbox — full-screen dialog for one captured snapshot. */

import { useEffect, useRef } from "react";
import { Copy, Download, Share2, X } from "lucide-react";
import type { Snap } from "@/logic/types";

export function SnapLightbox({
  snap,
  onClose,
  onCopy,
  onShare,
  onDownload,
}: {
  snap: Snap | null;
  onClose: () => void;
  onCopy: (s: Snap) => void;
  onShare: (s: Snap) => void;
  onDownload: (s: Snap) => void;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!snap) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [snap, onClose]);

  if (!snap) return null;

  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="dialog card lightbox"
        role="dialog"
        aria-modal="true"
        aria-label={`Snapshot of ${snap.name}`}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[15px] font-medium truncate">{snap.name}</div>
            <div className="text-xs" style={{ color: "var(--text-3)" }}>
              {snap.kind} · {snap.time}
            </div>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="icon-btn"
            title="Close (Esc)"
            aria-label="Close snapshot"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>
        <div className="lightbox-img-wrap">
          <img src={snap.src} alt={`Snapshot of ${snap.name}`} />
        </div>
        <div className="flex items-center justify-end gap-2 flex-wrap">
          <button type="button" className="btn btn-outlined btn-sm" onClick={() => onCopy(snap)}>
            <Copy size={14} />
            Copy
          </button>
          <button type="button" className="btn btn-outlined btn-sm" onClick={() => onShare(snap)}>
            <Share2 size={14} />
            Share
          </button>
          <button type="button" className="btn btn-fill btn-sm" onClick={() => onDownload(snap)}>
            <Download size={14} />
            Download
          </button>
        </div>
      </div>
    </div>
  );
}
