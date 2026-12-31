"use client";

/* Floating in-call control bar — mic, camera, share, snapshot,
   chat/room panel toggles, meeting theme flip, leave. */

import {
  Camera,
  LogOut,
  MessageSquare,
  Mic,
  MicOff,
  MonitorUp,
  Moon,
  Settings2,
  Sun,
  Video as VideoIcon,
  VideoOff,
} from "lucide-react";

export type MeetTheme = "dark" | "light";

export function ControlBar({
  micOn,
  camOn,
  screen,
  onToggleMic,
  onToggleCam,
  onToggleScreen,
  onSnapshot,
  chatActive,
  roomActive,
  onChat,
  onRoom,
  unread,
  theme,
  onToggleTheme,
  onLeave,
}: {
  micOn: boolean;
  camOn: boolean;
  screen: boolean;
  onToggleMic: () => void;
  onToggleCam: () => void;
  onToggleScreen: () => void;
  onSnapshot: () => void;
  chatActive: boolean;
  roomActive: boolean;
  onChat: () => void;
  onRoom: () => void;
  unread: number;
  theme: MeetTheme;
  onToggleTheme: () => void;
  onLeave: () => void;
}) {
  return (
    <div
      className="absolute bottom-4 sm:bottom-5 left-1/2 -translate-x-1/2 z-40 cbar"
      role="toolbar"
      aria-label="Meeting controls"
    >
      <button
        type="button"
        className={`cbtn ${micOn ? "" : "off"}`}
        title={micOn ? "Mute microphone (m)" : "Unmute microphone (m)"}
        aria-label={micOn ? "Mute microphone" : "Unmute microphone"}
        aria-pressed={!micOn}
        onClick={onToggleMic}
      >
        {micOn ? <Mic size={20} /> : <MicOff size={20} />}
      </button>
      <button
        type="button"
        className={`cbtn ${camOn ? "" : "off"}`}
        title={camOn ? "Turn off camera (v)" : "Turn on camera (v)"}
        aria-label={camOn ? "Turn off camera" : "Turn on camera"}
        aria-pressed={!camOn}
        onClick={onToggleCam}
      >
        {camOn ? <VideoIcon size={20} /> : <VideoOff size={20} />}
      </button>
      <button
        type="button"
        className={`cbtn ${screen ? "on" : ""}`}
        title={screen ? "Stop screen sharing" : "Share screen"}
        aria-label={screen ? "Stop screen sharing" : "Share screen"}
        aria-pressed={screen}
        onClick={onToggleScreen}
      >
        <MonitorUp size={20} />
      </button>
      <button
        type="button"
        className="cbtn"
        title="Take a snapshot"
        aria-label="Take a snapshot"
        onClick={onSnapshot}
      >
        <Camera size={20} />
      </button>

      <span className="divider-v" />

      <button
        type="button"
        className={`cbtn ${chatActive ? "on" : ""}`}
        title="Chat with everyone (c)"
        aria-label="Chat with everyone"
        aria-pressed={chatActive}
        onClick={onChat}
        style={{ position: "relative" }}
      >
        <MessageSquare size={20} />
        {unread > 0 && !chatActive && (
          <span className="badge">{unread > 9 ? "9+" : unread}</span>
        )}
      </button>
      <button
        type="button"
        className={`cbtn ${roomActive ? "on" : ""}`}
        title="Room settings"
        aria-label="Room settings"
        aria-pressed={roomActive}
        onClick={onRoom}
      >
        <Settings2 size={20} />
      </button>
      <button
        type="button"
        className="cbtn"
        title={theme === "dark" ? "Switch meeting to light" : "Switch meeting to dark"}
        aria-label="Toggle meeting theme"
        onClick={onToggleTheme}
      >
        {theme === "dark" ? (
          <Sun size={20} strokeWidth={1.8} />
        ) : (
          <Moon size={20} strokeWidth={1.8} />
        )}
      </button>

      <span className="divider-v" />

      <button type="button" className="cbar-leave" onClick={onLeave}>
        <LogOut size={18} />
        Leave
      </button>
    </div>
  );
}
