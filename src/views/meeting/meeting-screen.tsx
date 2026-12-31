'use client'

/* Meeting room screen — pure visuals. All state and behaviour come from
   useMeetingRoom (src/logic/use-meeting-room.ts), which is wired to the real
   Firebase/Worker/WebRTC backend. */

import {
  Check,
  Clock3,
  Copy,
  LayoutGrid,
  Lock,
  RectangleHorizontal,
  Users,
  Video as VideoIcon,
} from "lucide-react";
import { useMeetingRoom } from "@/logic/use-meeting-room";
import { VideoTile as Tile } from "./video-tile";
import { ControlBar } from "./control-bar";
import { SidePanel } from "./side-panel";
import { SnapLightbox } from "./snapshot-lightbox";
import {
  ErrorScreen,
  JoiningScreen,
  PasswordScreen,
  WaitingScreen,
} from "./meeting-phases";

export function MeetingScreen() {
  const m = useMeetingRoom();
  const {
    phase, error, ready, roomId, title,
    display, main, snapTarget, gridRef, grid, stream, mirror,
    speakingId, flashId, mode, setMode, setSpotlightId,
    micOn, setMicOn, camOn, setCamOn, screen, toggleScreen, setSelfVideo,
    panelOpen, setPanelOpen, panelTab, setPanelTab, unread, setUnread,
    messages, snapshots, sendChat, openPanel,
    settings, setSettings,
    waiting, approve, reject, removeParticipant, saveRoomSettings, endMeeting,
    cameras, microphones, selectedCameraId, selectedMicrophoneId,
    selectCamera, selectMicrophone, retryMedia,
    clock, toasts, meetTheme, toggleMeetTheme,
    capture, leave, copyInvite, inviteCopied,
    openSnap, closeLightbox, copySnap, shareSnap, downloadSnap,
    deleteSnap, clearSnaps,
    lightbox,
    submitPassword, retryJoin,
  } = m;

  if (phase === "password") {
    return (
      <PasswordScreen
        error={null}
        onSubmit={submitPassword}
        onLeave={leave}
      />
    );
  }

  if (phase === "waiting") {
    return <WaitingScreen onLeave={leave} />;
  }

  if (phase === "error") {
    return (
      <ErrorScreen
        title={error?.title ?? "Could not join the meeting"}
        detail={error?.detail}
        canRetry={error?.canRetry}
        onRetry={retryJoin}
        onLeave={leave}
      />
    );
  }

  if (!ready) {
    return <JoiningScreen roomId={roomId} />;
  }

  return (
    <main
      className="meet-room h-[100dvh] overflow-hidden flex flex-col"
      style={{ background: "var(--bg)" }}
      data-meet={meetTheme}
    >
      <div className="flex-1 flex min-h-0">
        {/* ---------- stage ---------- */}
        <section className="flex-1 relative min-w-0">
          {/* top chips + view switch */}
          <div className="absolute top-3 left-3 right-3 sm:top-4 sm:left-4 sm:right-4 z-10 flex flex-col gap-2 pointer-events-none">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className="chip chip-white min-w-0 overflow-hidden pointer-events-auto"
                title={title}
              >
                <VideoIcon size={14} className="flex-none" style={{ color: "var(--blue)" }} />
                <span className="font-medium truncate">{title}</span>
              </span>
              <div className="seg pointer-events-auto flex-none ml-auto">
                <button
                  type="button"
                  className={`seg-btn ${mode === "grid" ? "active" : ""}`}
                  onClick={() => setMode("grid")}
                  title="Grid view"
                  aria-pressed={mode === "grid"}
                >
                  <LayoutGrid size={15} />
                  <span className="seg-label">Grid</span>
                </button>
                <button
                  type="button"
                  className={`seg-btn ${mode === "spotlight" ? "active" : ""}`}
                  onClick={() => setMode("spotlight")}
                  title="Spotlight view"
                  aria-pressed={mode === "spotlight"}
                >
                  <RectangleHorizontal size={15} />
                  <span className="seg-label">Spotlight</span>
                </button>
              </div>
            </div>
            <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap pointer-events-auto">
              <span className="chip chip-white" style={{ height: 30, fontSize: 12 }} title="Meeting code">
                <Clock3 size={12} style={{ opacity: 0.8 }} />
                {clock && <span>{clock}</span>}
                <span style={{ opacity: 0.45 }}>|</span>
                <span className="max-w-[120px] truncate">{roomId}</span>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 24, height: 24 }}
                  title="Copy invite link"
                  aria-label="Copy invite link"
                  onClick={() => void copyInvite()}
                >
                  {inviteCopied ? <Check size={13} /> : <Copy size={13} />}
                </button>
              </span>
              {settings.hasPassword && (
                <span
                  className="chip chip-white"
                  style={{ height: 30, fontSize: 12 }}
                  title="Password protected"
                >
                  <Lock size={12} />
                </span>
              )}
              <span className="chip chip-white" style={{ height: 30, fontSize: 12 }}>
                <Users size={13} />
                {display.length}/8
              </span>
            </div>
          </div>

          {/* video area */}
          <div className="stage-area">
            {mode === "grid" ? (
              <div
                ref={gridRef}
                className="w-full h-full flex flex-wrap content-center justify-center gap-3"
              >
                {display.map((p) => (
                  <div
                    key={p.id}
                    style={{ width: grid.tileW, height: grid.tileH }}
                  >
                    <Tile
                      p={p}
                      mirror={mirror}
                      speaking={speakingId === p.id}
                      screen={!!p.screen}
                      flashing={flashId === p.id}
                      selfStream={p.self ? stream : null}
                      stream={p.self ? null : p.stream ?? null}
                      onSelfVideo={p.self ? setSelfVideo : undefined}
                      onSnapshot={() => capture(p)}
                    />
                  </div>
                ))}
              </div>
            ) : (
              display.length > 0 && (
                <div className="w-full h-full flex flex-col lg:flex-row gap-3 min-h-0">
                  <div className="flex-1 w-full lg:w-auto min-w-0 min-h-0">
                    {main && (
                      <Tile
                        p={main}
                        fill
                        mirror={mirror}
                        speaking={speakingId === main.id}
                        screen={!!main.screen}
                        flashing={flashId === main.id}
                        selfStream={main.self ? stream : null}
                        stream={main.self ? null : main.stream ?? null}
                        onSelfVideo={main.self ? setSelfVideo : undefined}
                        onSnapshot={() => capture(main)}
                      />
                    )}
                  </div>
                  {display.length > 1 && (
                    <div className="spot-strip flex lg:flex-col gap-2 sm:gap-3 overflow-auto scroll w-full lg:w-40 xl:w-48 flex-none max-h-[38%] lg:max-h-full">
                      {display
                        .filter((p) => p.id !== main?.id)
                        .map((p) => (
                          <div
                            key={p.id}
                            role="button"
                            tabIndex={0}
                            aria-label={`Spotlight ${p.name}`}
                            className="spot-cell w-32 sm:w-40 flex-none cursor-pointer"
                            onClick={() => setSpotlightId(p.id)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                setSpotlightId(p.id);
                              }
                            }}
                          >
                            <Tile
                              p={p}
                              small
                              mirror={mirror}
                              speaking={speakingId === p.id}
                              flashing={flashId === p.id}
                              screen={!!p.screen}
                              selfStream={p.self ? stream : null}
                              stream={p.self ? null : p.stream ?? null}
                              onSelfVideo={
                                p.self && !main?.self ? setSelfVideo : undefined
                              }
                              onSnapshot={() => capture(p)}
                            />
                          </div>
                        ))}
                    </div>
                  )}
                </div>
              )
            )}
          </div>

          {/* control bar */}
          <ControlBar
            micOn={micOn}
            camOn={camOn}
            screen={screen}
            onToggleMic={() => setMicOn((v) => !v)}
            onToggleCam={() => setCamOn((v) => !v)}
            onToggleScreen={toggleScreen}
            onSnapshot={() => snapTarget && capture(snapTarget)}
            chatActive={panelOpen && panelTab === "chat"}
            roomActive={panelOpen && panelTab === "room"}
            onChat={() =>
              panelOpen && panelTab === "chat" ? setPanelOpen(false) : openPanel("chat")
            }
            onRoom={() =>
              panelOpen && panelTab === "room" ? setPanelOpen(false) : openPanel("room")
            }
            unread={unread}
            theme={meetTheme}
            onToggleTheme={toggleMeetTheme}
            onLeave={leave}
          />

          {/* toasts — snackbars sit in the bottom-left corner */}
          <div className="absolute bottom-5 left-4 sm:left-5 z-30 flex flex-col items-start gap-2 pointer-events-none max-w-[calc(100%-32px)]">
            {toasts.map((t) => (
              <div key={t.id} className="toast">
                {t.text}
              </div>
            ))}
          </div>
        </section>

        {/* ---------- side panel ---------- */}
        {panelOpen && (
          <SidePanel
            tab={panelTab}
            onTab={(t) => {
              if (t === "chat") setUnread(0);
              setPanelTab(t);
            }}
            onClose={() => setPanelOpen(false)}
            snapshots={snapshots}
            messages={messages}
            onSend={sendChat}
            roomId={roomId}
            participants={display}
            waiting={waiting}
            onApprove={(id) => void approve(id)}
            onReject={(id) => void reject(id)}
            settings={settings}
            onSettings={setSettings}
            onSaveRoom={() => void saveRoomSettings()}
            onRemove={(id) => void removeParticipant(id)}
            onEnd={() => void endMeeting()}
            onCopyInvite={() => void copyInvite()}
            copied={inviteCopied}
            onOpenSnap={openSnap}
            onCopySnap={(s) => void copySnap(s)}
            onShareSnap={(s) => void shareSnap(s)}
            onDeleteSnap={(s) => void deleteSnap(s)}
            onClearSnaps={() => void clearSnaps()}
            cameras={cameras}
            microphones={microphones}
            selectedCameraId={selectedCameraId}
            selectedMicrophoneId={selectedMicrophoneId}
            onSelectCamera={(deviceId) => void selectCamera(deviceId)}
            onSelectMicrophone={(deviceId) => void selectMicrophone(deviceId)}
            onRetryMedia={() => void retryMedia()}
          />
        )}
      </div>

      <SnapLightbox
        snap={lightbox}
        onClose={closeLightbox}
        onCopy={(s) => void copySnap(s)}
        onShare={(s) => void shareSnap(s)}
        onDownload={downloadSnap}
      />
    </main>
  );
}
