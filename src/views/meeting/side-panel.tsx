'use client'

/* Right-hand side panel: Chat / Room / Snaps tabs with the tab strip. */

import { X } from "lucide-react";
import { ChatTab } from "./chat-tab";
import { RoomTab } from "./room-tab";
import { SnapTab } from "./snap-tab";
import type { Msg, P, PanelTab, RoomSettings, Snap } from "@/logic/types";

export type { PanelTab };

export function SidePanel({
  tab,
  onTab,
  onClose,
  snapshots,
  messages,
  onSend,
  roomId,
  participants,
  waiting,
  onApprove,
  onReject,
  settings,
  onSettings,
  onSaveRoom,
  onRemove,
  onEnd,
  onCopyInvite,
  copied,
  onOpenSnap,
  onCopySnap,
  onShareSnap,
  onDeleteSnap,
  onClearSnaps,
  cameras,
  microphones,
  selectedCameraId,
  selectedMicrophoneId,
  onSelectCamera,
  onSelectMicrophone,
  onRetryMedia,
}: {
  tab: PanelTab;
  onTab: (t: PanelTab) => void;
  onClose: () => void;
  snapshots: Snap[];
  messages: Msg[];
  onSend: (text: string) => void;
  roomId: string;
  participants: P[];
  waiting: P[];
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
  settings: RoomSettings;
  onSettings: (s: RoomSettings) => void;
  onSaveRoom: () => void;
  onRemove: (id: string) => void;
  onEnd: () => void;
  onCopyInvite: () => void;
  copied: boolean;
  onOpenSnap: (s: Snap) => void;
  onCopySnap: (s: Snap) => void;
  onShareSnap: (s: Snap) => void;
  onDeleteSnap: (s: Snap) => void;
  onClearSnaps: () => void;
  cameras: MediaDeviceInfo[];
  microphones: MediaDeviceInfo[];
  selectedCameraId: string;
  selectedMicrophoneId: string;
  onSelectCamera: (deviceId: string) => void;
  onSelectMicrophone: (deviceId: string) => void;
  onRetryMedia: () => void;
}) {
  return (
    <aside className="panel absolute lg:static inset-y-0 right-0 z-30 lg:z-auto shadow-2xl lg:shadow-none">
      <div className="tabbar">
        <button
          type="button"
          className={`tab ${tab === "chat" ? "active" : ""}`}
          onClick={() => onTab("chat")}
        >
          Chat
        </button>
        <button
          type="button"
          className={`tab ${tab === "room" ? "active" : ""}`}
          onClick={() => onTab("room")}
        >
          Room
        </button>
        <button
          type="button"
          className={`tab ${tab === "snap" ? "active" : ""}`}
          onClick={() => onTab("snap")}
        >
          Snaps
          {snapshots.length > 0 && (
            <span
              className="chip"
              style={{
                height: 20,
                fontSize: 10.5,
                padding: "0 7px",
                background: "var(--blue-soft)",
                color: "var(--blue)",
              }}
            >
              {snapshots.length}
            </span>
          )}
        </button>
        <button
          type="button"
          className="icon-btn"
          style={{ width: 44, height: 48, borderRadius: 0, flex: "none" }}
          title="Close panel"
          aria-label="Close panel"
          onClick={onClose}
        >
          <X size={16} />
        </button>
      </div>

      {tab === "chat" && (
        <div className="flex-1 min-h-0">
          <ChatTab messages={messages} onSend={onSend} />
        </div>
      )}
      {tab === "room" && (
        <RoomTab
          roomId={roomId}
          participants={participants}
          waiting={waiting}
          onApprove={onApprove}
          onReject={onReject}
          settings={settings}
          onSettings={onSettings}
          onSave={onSaveRoom}
          onRemove={onRemove}
          onEnd={onEnd}
          onCopyInvite={onCopyInvite}
          copied={copied}
          cameras={cameras}
          microphones={microphones}
          selectedCameraId={selectedCameraId}
          selectedMicrophoneId={selectedMicrophoneId}
          onSelectCamera={onSelectCamera}
          onSelectMicrophone={onSelectMicrophone}
          onRetryMedia={onRetryMedia}
        />
      )}
      {tab === "snap" && (
        <SnapTab
          snapshots={snapshots}
          onOpen={onOpenSnap}
          onCopy={onCopySnap}
          onShare={onShareSnap}
          onDelete={onDeleteSnap}
          onClear={onClearSnaps}
        />
      )}
    </aside>
  );
}
