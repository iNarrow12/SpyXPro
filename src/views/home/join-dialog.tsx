"use client";

import { useState } from "react";
import { X } from "lucide-react";

/* "Join a meeting" dialog opened from the Home tab Join tile.
   Owns the input + validation UI; the actual navigation is the
   onJoinValue callback returning an error string or null. */
export function JoinDialog({
  onClose,
  onJoinValue,
}: {
  onClose: () => void;
  onJoinValue: (value: string) => string | null;
}) {
  const [joinValue, setJoinValue] = useState("");
  const [joinError, setJoinError] = useState<string | null>(null);

  function submitJoin() {
    const error = onJoinValue(joinValue);
    setJoinError(error);
    if (!error) setJoinValue("");
  }

  return (
    <div
      className="z-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="z-modal" role="dialog" aria-modal="true" aria-label="Join meeting">
        <div className="flex items-center justify-between mb-1">
          <h2 className="text-[17px] font-semibold">Join meeting</h2>
          <button
            type="button"
            className="z-icon-btn"
            aria-label="Close"
            onClick={onClose}
          >
            <X size={17} strokeWidth={2} />
          </button>
        </div>
        <p className="text-[13px] z-muted mb-4">
          Enter a meeting ID or paste an invite link.
        </p>
        <input
          autoFocus
          className={joinError ? "z-input z-input-error" : "z-input"}
          placeholder="Meeting ID or personal link name"
          value={joinValue}
          onChange={(e) => {
            setJoinValue(e.target.value);
            if (joinError) setJoinError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") submitJoin();
          }}
        />
        {joinError && <p className="z-input-err">{joinError}</p>}
        <div className="flex justify-end gap-2 mt-5">
          <button type="button" className="z-btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="z-btn primary"
            disabled={!joinValue.trim()}
            onClick={submitJoin}
          >
            Join
          </button>
        </div>
      </div>
    </div>
  );
}
