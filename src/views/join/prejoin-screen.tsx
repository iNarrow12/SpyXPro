'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Lock, Mic, MicOff, Video, VideoOff } from "lucide-react";
import { Avatar } from "@/ui/avatar";
import { useLocalCamera, detachLocalCamera } from "@/logic/camera";
import { loadPrefs } from "@/logic/preferences";
import { getProtoUser } from "@/logic/session-user";
import { colorFor, useQuery } from "@/logic/ui-helpers";
import { setJoinHandoff } from "@/logic/handoff";
import { adoptPrimedLocalMedia } from "@/features/meeting/media";
import { useRouter } from "@/lib/router";

export function PreJoinScreen() {
  const router = useRouter();
  const q = useQuery();
  const roomId = q?.get("room") ?? "";
  const title = q?.get("title") || "Meeting";
  const needsPassword = q?.get("password") === "1";
  const create = q?.get("create") === "1";

  const [name] = useState(() => getProtoUser() ?? "");
  const [micOn, setMicOn] = useState(() => loadPrefs().micDefault);
  const [camOn, setCamOn] = useState(() => loadPrefs().camDefault);
  const mirror = useMemo(() => loadPrefs().mirror, []);
  const [pw, setPw] = useState("");
  const [note, setNote] = useState<string | null>(null);

  const checked = !!q && !!roomId && !!name;
  const { stream, status } = useLocalCamera(checked);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (!q) return;
    if (!roomId) {
      router.replace("/home");
      return;
    }
    if (!name) router.replace("/");
  }, [q, roomId, name, router]);

  useEffect(() => {
    if (!videoRef.current || !stream) return;
    videoRef.current.srcObject = stream;
    void videoRef.current.play().catch(() => undefined);
  }, [stream, camOn]);

  const attachVideo = useCallback((el: HTMLVideoElement | null) => {
    videoRef.current = el;
    if (el && stream) {
      el.srcObject = stream;
      void el.play().catch(() => undefined);
    }
  }, [stream]);

  function joinNow() {
    if (!checked) return;
    if (needsPassword && !pw.trim()) return;
    // Hand the preview stream to the meeting so the camera is not opened twice.
    const preview = detachLocalCamera();
    if (preview) {
      for (const track of preview.getVideoTracks()) track.enabled = camOn;
      for (const track of preview.getAudioTracks()) track.enabled = micOn;
      adoptPrimedLocalMedia(preview);
    }
    setJoinHandoff({
      roomId,
      title,
      ...(needsPassword ? { password: pw.trim() } : {}),
      micOn,
      camOn,
    });
    const params = new URLSearchParams({ room: roomId, title });
    if (needsPassword) params.set("password", "1");
    const to = q?.get("to");
    if (to) params.set("to", to);
    if (q?.get("disc") === "0") params.set("disc", "0");
    router.push(`/meeting?${params.toString()}`);
  }

  /* ---------- checking / redirecting ---------- */
  if (!checked) {
    return (
      <main className="min-h-screen grid place-items-center ambient" style={{ background: "var(--bg)" }} aria-busy="true">
        <div className="flex flex-col items-center gap-3">
          <span
            className="w-9 h-9 rounded-full border-[3px] animate-spin"
            style={{ borderColor: "var(--blue-container)", borderTopColor: "var(--blue-fill)" }}
          />
          <span className="text-sm" style={{ color: "var(--text-3)" }}>
            Opening room…
          </span>
        </div>
      </main>
    );
  }

  /* ---------- ready to join ---------- */
  return (
    <main
      className="min-h-screen overflow-y-auto scroll flex flex-col items-center px-4 py-10 ambient"
      style={{ background: "var(--bg)" }}
    >
      <div className="w-full max-w-[760px] flex flex-col gap-5 my-auto animate-[fadeInUp_0.4s_var(--ease)_both]">
        <button
          type="button"
          className="icon-btn self-start"
          title="Back to home"
          aria-label="Back to home"
          onClick={() => router.push("/home")}
        >
          <ArrowLeft size={20} />
        </button>

        <div
          className="card p-2.5"
          style={{ borderRadius: 20, border: "none", boxShadow: "var(--shadow-1)" }}
        >
          {/* preview — Meet pre-join. The toggle row sits OUTSIDE the clipped
              preview so it can straddle the bottom edge like Meet. */}
          <div className="relative">
            <div
              className="relative w-full overflow-hidden"
              style={{ aspectRatio: "16 / 9", borderRadius: 14, background: "#202124" }}
            >
            {status === "ok" && camOn ? (
              <video
                ref={attachVideo}
                autoPlay
                muted
                playsInline
                className="w-full h-full object-cover"
                style={{ transform: mirror ? "scaleX(-1)" : undefined }}
              />
            ) : (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-4 text-center">
                {name ? (
                  <Avatar name={name} color={colorFor(name)} size={88} />
                ) : (
                  <span className="w-24 h-24 rounded-full animate-pulse" style={{ background: "#3c4043" }} />
                )}
                <span className="text-sm" style={{ color: "#9aa0a6" }}>
                  {status === "pending"
                    ? "Starting camera… you can still join right away"
                    : camOn
                      ? "Camera unavailable — you can still join"
                      : "Camera is off"}
                </span>
              </div>
            )}
            </div>

            {/* mic / cam toggles — Meet: white circles straddling the edge */}
            <div className="absolute -bottom-7 left-1/2 -translate-x-1/2 flex gap-4">
              <button
                type="button"
                title={micOn ? "Turn off microphone" : "Turn on microphone"}
                aria-label={micOn ? "Turn off microphone" : "Turn on microphone"}
                aria-pressed={!micOn}
                onClick={() => setMicOn((v) => !v)}
                className="w-14 h-14 rounded-full grid place-items-center transition-transform hover:scale-105"
                style={{
                  background: "#ffffff",
                  color: micOn ? "#3c4043" : "#d93025",
                  border: "none",
                  cursor: "pointer",
                  boxShadow: "var(--shadow-1)",
                }}
              >
                {micOn ? <Mic size={24} /> : <MicOff size={24} />}
              </button>
              <button
                type="button"
                title={camOn ? "Turn off camera" : "Turn on camera"}
                aria-label={camOn ? "Turn off camera" : "Turn on camera"}
                aria-pressed={!camOn}
                onClick={() => setCamOn((v) => !v)}
                className="w-14 h-14 rounded-full grid place-items-center transition-transform hover:scale-105"
                style={{
                  background: "#ffffff",
                  color: camOn ? "#3c4043" : "#d93025",
                  border: "none",
                  cursor: "pointer",
                  boxShadow: "var(--shadow-1)",
                }}
              >
                {camOn ? <Video size={24} /> : <VideoOff size={24} />}
              </button>
            </div>
          </div>

          {/* info + join */}
          <div className="flex flex-col items-center gap-3 px-4 pt-12 pb-5 text-center">
            <h1 className="text-[26px] font-normal leading-tight">Ready to join?</h1>

            <p className="text-[13.5px]" style={{ color: "var(--text-2)" }}>
              {create
                ? "You are opening this room as the host"
                : "Your camera and microphone start working after you join"}
            </p>

            <div className="flex items-center gap-2 flex-wrap justify-center min-w-0 max-w-full">
              <span className="chip min-w-0 max-w-full" title={title}>
                <span className="truncate">{title}</span>
              </span>
              <span className="chip min-w-0 max-w-full" style={{ fontSize: 12 }}>
                <span className="truncate">Room: {roomId}</span>
              </span>
              {needsPassword && (
                <span className="chip flex-none" style={{ fontSize: 12 }}>
                  <Lock size={12} />
                  Password protected
                </span>
              )}
            </div>

            {needsPassword && (
              <div className="mt-1 flex flex-col sm:flex-row sm:items-center gap-2 animate-[fadeInUp_0.3s_var(--ease)_both]">
                <input
                  className="input w-full sm:max-w-[240px]"
                  type="password"
                  placeholder="Room password"
                  aria-label="Room password"
                  value={pw}
                  maxLength={128}
                  onChange={(e) => setPw(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") joinNow();
                  }}
                  autoFocus
                />
                <span className="text-xs" style={{ color: "var(--text-3)" }}>
                  Enter the room password to join
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-center gap-3 mt-2">
              <button
                type="button"
                className="btn btn-fill meet-green btn-cta px-9"
                onClick={joinNow}
                disabled={needsPassword && !pw.trim()}
              >
                Join now
              </button>
              <button
                type="button"
                className="btn btn-outlined btn-cta"
                onClick={() => setNote("Join first, then use Share screen in the call to present.")}
              >
                Present
              </button>
            </div>

            <p className="text-xs" style={{ color: "var(--text-3)" }}>
              Joining as{" "}
              <span className="font-medium" style={{ color: "var(--text-2)" }}>
                {name || "you"}
              </span>
              {create ? " · host" : ""}
            </p>
          </div>
        </div>

        {/* other joining options — Meet */}
        <div className="flex flex-col items-center gap-1.5">
          <div className="flex items-center gap-2 flex-wrap justify-center">
            <span className="text-[13px]" style={{ color: "var(--text-3)" }}>
              Other joining options
            </span>
            <button
              type="button"
              className="text-btn"
              onClick={() => setNote("Companion mode is not available in this app yet.")}
            >
              Use Companion mode
            </button>
            <button
              type="button"
              className="text-btn"
              onClick={() => setNote("Casting is not available in this app yet.")}
            >
              Cast this meeting
            </button>
          </div>
          {note && (
            <p className="text-xs animate-[fadeIn_0.2s]" style={{ color: "var(--text-3)" }}>
              {note}
            </p>
          )}
          <p className="text-xs text-center max-w-[420px]" style={{ color: "var(--text-3)" }}>
            {status === "denied"
              ? "Camera permission was not granted — you will join with your avatar."
              : "Your camera preview stays in this browser until you join the room."}
          </p>
        </div>
      </div>
    </main>
  );
}
