"use client";

/* Side-panel host settings tab — room lock, approval, password, timeout. */

import { useState } from "react";
import { Check, Copy, Lock, UserMinus, Users } from "lucide-react";
import { Avatar } from "@/ui/avatar";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import {
  PASSWORD_MAX,
  PASSWORD_MIN,
  TIMEOUT_MAX,
  TIMEOUT_MIN,
  type P,
  type RoomSettings,
} from "@/logic/types";

export function RoomTab({
  roomId,
  participants,
  waiting,
  onApprove,
  onReject,
  settings,
  onSettings,
  onSave,
  onRemove,
  onEnd,
  onCopyInvite,
  copied,
  cameras,
  microphones,
  selectedCameraId,
  selectedMicrophoneId,
  onSelectCamera,
  onSelectMicrophone,
  onRetryMedia,
}: {
  roomId: string;
  participants: P[];
  waiting: P[];
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
  settings: RoomSettings;
  onSettings: (s: RoomSettings) => void;
  onSave: () => void;
  onRemove: (id: string) => void;
  onEnd: () => void;
  onCopyInvite: () => void;
  copied: boolean;
  cameras: MediaDeviceInfo[];
  microphones: MediaDeviceInfo[];
  selectedCameraId: string;
  selectedMicrophoneId: string;
  onSelectCamera: (deviceId: string) => void;
  onSelectMicrophone: (deviceId: string) => void;
  onRetryMedia: () => void;
}) {
  const [pw, setPw] = useState("");
  const [pendingRemove, setPendingRemove] = useState<P | null>(null);
  const [confirmEnd, setConfirmEnd] = useState(false);

  const timeoutText = settings.timeout.trim();
  const timeoutNum = Number(timeoutText);
  const timeoutValid =
    /^\d+$/.test(timeoutText) &&
    Number.isInteger(timeoutNum) &&
    timeoutNum >= TIMEOUT_MIN &&
    timeoutNum <= TIMEOUT_MAX;

  const pwTrim = pw.trim();
  const pwValid = pwTrim.length >= PASSWORD_MIN && pwTrim.length <= PASSWORD_MAX;
  const pwInvalid = pw.length > 0 && !pwValid;

  function applyPassword() {
    if (!pwValid) return;
    onSettings({ ...settings, hasPassword: true, password: pwTrim });
    setPw("");
  }

  return (
    <>
      <div className="flex-1 overflow-y-auto scroll p-4 flex flex-col gap-5">
        <div className="flex flex-col gap-1">
          <button type="button" className="btn btn-tonal w-full" onClick={onCopyInvite}>
            {copied ? <Check size={16} /> : <Copy size={16} />}
            {copied ? "Invite link copied" : "Copy invite link"}
          </button>
          <p className="text-[11px] text-center truncate px-1" style={{ color: "var(--text-3)" }} title={`Room ID: ${roomId}`}>
            Room ID: {roomId}
          </p>
        </div>

        {waiting.length > 0 && (
          <section>
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-[13px] font-medium" style={{ color: "var(--text-2)" }}>
                Waiting for approval
              </h3>
              <span className="chip" style={{ height: 24, fontSize: 11 }}>
                {waiting.length}
              </span>
            </div>
            <div className="flex flex-col gap-1">
              {waiting.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center gap-2.5 rounded-xl px-2 py-2 hover:bg-[var(--hover-soft)] transition-colors"
                >
                  <Avatar name={p.name} color={p.color} size={30} />
                  <div className="flex-1 min-w-0 text-[13.5px] font-medium truncate">{p.name}</div>
                  <button
                    type="button"
                    className="btn btn-tonal btn-sm"
                    onClick={() => onApprove(p.id)}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    className="btn btn-outlined btn-sm"
                    onClick={() => onReject(p.id)}
                  >
                    Reject
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        <section>
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-[13px] font-medium" style={{ color: "var(--text-2)" }}>
              Participants
            </h3>
            <span className="chip" style={{ height: 24, fontSize: 11 }}>
              <Users size={12} />
              {participants.length}/8
            </span>
          </div>
          <div className="flex flex-col gap-1">
            {participants.map((p) => (
              <div
                key={p.id}
                className="flex items-center gap-2.5 rounded-xl px-2 py-2 hover:bg-[var(--hover-soft)] transition-colors"
              >
                <Avatar name={p.name} color={p.color} size={30} />
                <div className="flex-1 min-w-0">
                  <div className="text-[13.5px] font-medium truncate">
                    {p.name}
                    {p.self && " (you)"}
                  </div>
                  <div className="text-[11px]" style={{ color: "var(--text-3)" }}>
                    {p.self ? "host" : "viewer"}
                  </div>
                </div>
                {!p.self && (
                  <button
                    type="button"
                    className="icon-btn danger"
                    style={{ width: 32, height: 32 }}
                    title={`Remove ${p.name}`}
                    aria-label={`Remove ${p.name}`}
                    onClick={() => setPendingRemove(p)}
                  >
                    <UserMinus size={15} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>

        <section className="flex flex-col gap-4">
          <h3 className="text-[13px] font-medium" style={{ color: "var(--text-2)" }}>
            Camera and microphone
          </h3>
          <div className="field">
            <span className="field-label">Camera</span>
            <select
              className="input"
              aria-label="Camera"
              value={selectedCameraId}
              onChange={(e) => onSelectCamera(e.target.value)}
            >
              <option value="">
                {cameras.length === 0 ? "No camera found" : "Default camera"}
              </option>
              {cameras
                .filter((device) => device.deviceId)
                .map((device, index) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label || `Camera ${index + 1}`}
                  </option>
                ))}
            </select>
          </div>
          <div className="field">
            <span className="field-label">Microphone</span>
            <select
              className="input"
              aria-label="Microphone"
              value={selectedMicrophoneId}
              onChange={(e) => onSelectMicrophone(e.target.value)}
            >
              <option value="">
                {microphones.length === 0 ? "No microphone found" : "Default microphone"}
              </option>
              {microphones
                .filter((device) => device.deviceId)
                .map((device, index) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label || `Microphone ${index + 1}`}
                  </option>
                ))}
            </select>
          </div>
          <button
            type="button"
            className="btn btn-outlined btn-sm self-start"
            onClick={onRetryMedia}
          >
            Retry camera and mic
          </button>
        </section>

        <section className="flex flex-col gap-4">
          <h3 className="text-[13px] font-medium" style={{ color: "var(--text-2)" }}>
            Room settings
          </h3>

          <div className="field">
            <span className="field-label">Disconnect timeout (seconds)</span>
            <input
              className={`input ${timeoutValid ? "" : "invalid"}`}
              type="number"
              inputMode="numeric"
              min={TIMEOUT_MIN}
              max={TIMEOUT_MAX}
              step={1}
              aria-invalid={!timeoutValid}
              aria-label="Disconnect timeout in seconds"
              value={settings.timeout}
              onChange={(e) => onSettings({ ...settings, timeout: e.target.value })}
            />
            {!timeoutValid && (
              <span className="field-error" role="alert">
                Enter a whole number from {TIMEOUT_MIN} to {TIMEOUT_MAX} seconds.
              </span>
            )}
          </div>

          <div className="field">
            <span className="field-label">Room password</span>
            {settings.hasPassword ? (
              <div className="flex items-center gap-2 flex-wrap">
                <span className="chip" style={{ height: 36 }}>
                  <Lock size={13} />
                  Password is set
                </span>
                <button
                  type="button"
                  className="btn btn-ghost-danger btn-sm"
                  onClick={() => onSettings({ ...settings, hasPassword: false, password: null })}
                >
                  Remove
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                <div className="flex gap-2">
                  <input
                    className={`input min-w-0 ${pwInvalid ? "invalid" : ""}`}
                    type="password"
                    placeholder="Set a password"
                    aria-label="New room password"
                    aria-invalid={pwInvalid}
                    value={pw}
                    maxLength={PASSWORD_MAX}
                    onChange={(e) => setPw(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        applyPassword();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-outlined btn-sm flex-none"
                    disabled={!pwValid}
                    onClick={applyPassword}
                  >
                    Apply
                  </button>
                </div>
                {pwInvalid ? (
                  <span className="field-error" role="alert">
                    Password must be {PASSWORD_MIN}–{PASSWORD_MAX} characters.
                  </span>
                ) : (
                  <span className="field-hint">
                    {PASSWORD_MIN}–{PASSWORD_MAX} characters. Leave empty to keep the room open.
                  </span>
                )}
              </div>
            )}
          </div>

          {[
            {
              key: "discoverable" as const,
              label: "Show in active rooms list",
              hint: "Others can discover this meeting while it is live",
            },
            {
              key: "locked" as const,
              label: "Lock room",
              hint: "Nobody new can join",
            },
            {
              key: "approval" as const,
              label: "Require host approval",
              hint: "New participants wait until you approve them",
            },
          ].map((row) => (
            <label
              key={row.key}
              className="flex items-center justify-between gap-4 cursor-pointer select-none"
            >
              <span className="flex flex-col">
                <span className="text-[14px]">{row.label}</span>
                <span className="text-xs" style={{ color: "var(--text-3)" }}>
                  {row.hint}
                </span>
              </span>
              <input
                type="checkbox"
                className="switch"
                role="switch"
                checked={settings[row.key]}
                onChange={(e) => onSettings({ ...settings, [row.key]: e.target.checked })}
                aria-label={row.label}
              />
            </label>
          ))}

          <div className="flex flex-col gap-2 mt-1">
            <button
              type="button"
              className="btn btn-tonal w-full"
              disabled={!timeoutValid}
              onClick={onSave}
            >
              Save settings
            </button>
            <button type="button" className="btn btn-danger w-full" onClick={() => setConfirmEnd(true)}>
              End meeting
            </button>
          </div>
        </section>
      </div>

      <ConfirmDialog
        open={!!pendingRemove}
        title={pendingRemove ? `Remove ${pendingRemove.name}?` : ""}
        message="They will be removed from this meeting and can rejoin unless the room is locked."
        confirmLabel="Remove"
        danger
        onConfirm={() => {
          if (pendingRemove) onRemove(pendingRemove.id);
          setPendingRemove(null);
        }}
        onCancel={() => setPendingRemove(null)}
      />
      <ConfirmDialog
        open={confirmEnd}
        title="End meeting?"
        message="This ends the meeting for everyone in the room. You will return to Home."
        confirmLabel="End meeting"
        danger
        onConfirm={() => {
          setConfirmEnd(false);
          onEnd();
        }}
        onCancel={() => setConfirmEnd(false)}
      />
    </>
  );
}
