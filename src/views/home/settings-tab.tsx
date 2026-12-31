"use client";

/* Settings — profile, appearance theme, meeting defaults, about. */

import { useEffect, useRef, useState } from "react";
import {
  Camera,
  Check,
  FlipHorizontal2,
  MonitorPlay,
  Moon,
  Sun,
  Video,
} from "lucide-react";
import { Avatar } from "@/ui/avatar";
import { MdButton } from "@/ui/material/buttons";
import { MdCard } from "@/ui/material/card";
import { MdFilterChip } from "@/ui/material/chips";
import { MdSwitch, MdTextField } from "@/ui/material/fields";
import { colorFor } from "@/logic/ui-helpers";
import { loadPrefs, savePrefs, type Prefs } from "@/logic/preferences";
import { IconBadge } from "@/ui/icon-badge";
import { PageHead } from "@/ui/page-heads";

export function SettingsTab({
  name,
  onRename,
  theme,
  onChangeTheme,
}: {
  name: string;
  onRename: (n: string) => void;
  theme: Prefs["theme"];
  onChangeTheme: (t: Prefs["theme"]) => void;
}) {
  const [draft, setDraft] = useState(name);
  const [saved, setSaved] = useState(false);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // SettingsView mounts on the client only (after a tab click), so reading
  // localStorage in the initializer cannot cause a hydration mismatch.
  const [prefs, setPrefs] = useState<Prefs>(() => loadPrefs());

  useEffect(
    () => () => {
      if (savedTimer.current) clearTimeout(savedTimer.current);
    },
    [],
  );

  function updatePrefs(patch: Partial<Prefs>) {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      savePrefs(next);
      return next;
    });
  }

  function save() {
    const v = draft.trim();
    if (!v || v === name) return;
    onRename(v);
    setSaved(true);
    if (savedTimer.current) clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => setSaved(false), 1600);
  }

  return (
    <div className="flex flex-col gap-6 w-full">
      <PageHead title="Settings" subtitle="Profile and meeting defaults." />

      <div className="grid gap-5 lg:grid-cols-2 items-start">
        <div className="flex flex-col gap-5">
          {/* Profile */}
          <MdCard className="p-6 sm:p-8 gap-5 animate-[fadeInUp_0.42s_var(--ease)_both]">
        <div className="flex items-center gap-4">
          <Avatar name={draft || name} color={colorFor(draft || name)} size={56} />
          <div className="min-w-0">
            <h2 className="text-[16px] font-semibold leading-tight tracking-[-0.006em]">Profile</h2>
            <p className="text-[13px] mt-0.5" style={{ color: "var(--text-3)" }}>
              This is how you appear in meetings
            </p>
          </div>
          {saved && (
            <span
              className="msg ml-auto inline-flex items-center gap-1 text-[13px] font-medium"
              style={{ color: "var(--green)" }}
            >
              <Check size={15} />
              Saved
            </span>
          )}
        </div>
        <div className="flex flex-col sm:flex-row sm:items-start gap-3">
          <MdTextField
            label="Display name"
            value={draft}
            onChange={setDraft}
            onEnter={save}
            maxLength={60}
            placeholder="Your name"
            className="flex-1 min-w-0"
          />
          <MdButton
            variant="filled"
            disabled={!draft.trim() || draft.trim() === name}
            onClick={save}
            className="m3-cta-lg"
          >
            Save
          </MdButton>
        </div>
      </MdCard>

      {/* Appearance */}
      <MdCard className="px-6 sm:px-8 py-5 gap-1 animate-[fadeInUp_0.44s_var(--ease)_both]">
        <h2 className="text-[16px] font-semibold pt-2 pb-2 tracking-[-0.006em]">Appearance</h2>
        <div className="m3-list">
          <div className="flex flex-wrap items-center justify-between gap-4 py-4">
            <button
              type="button"
              className="flex items-center gap-3.5 min-w-0 text-left rounded-xl"
              onClick={() => onChangeTheme(theme === "dark" ? "light" : "dark")}
              aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
              title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            >
              <IconBadge>
                {theme === "dark" ? <Moon size={20} /> : <Sun size={20} />}
              </IconBadge>
              <span className="flex flex-col min-w-0">
                <span className="text-[15px]">Theme</span>
                <span className="text-[13px] mt-0.5" style={{ color: "var(--text-3)" }}>
                  {theme === "dark" ? "Dark look — tap for light" : "Light look — tap for dark"}
                </span>
              </span>
            </button>
            <md-chip-set role="group" aria-label="Theme">
              <MdFilterChip
                selected={theme === "light"}
                onSelect={() => onChangeTheme("light")}
                icon={<Sun size={16} />}
              >
                Light
              </MdFilterChip>
              <MdFilterChip
                selected={theme === "dark"}
                onSelect={() => onChangeTheme("dark")}
                icon={<Moon size={16} />}
              >
                Dark
              </MdFilterChip>
            </md-chip-set>
          </div>
        </div>
      </MdCard>
        </div>

        <div className="flex flex-col gap-5">
      {/* Meeting defaults */}
      <MdCard className="px-6 sm:px-8 py-5 gap-1 animate-[fadeInUp_0.46s_var(--ease)_both]">
        <h2 className="text-[16px] font-semibold pt-2 pb-2 tracking-[-0.006em]">Meeting defaults</h2>
        <div className="m3-list">
          {[
            {
              icon: <Camera size={20} />,
              title: "Turn on camera when joining",
              sub: "Start with video enabled",
              on: prefs.camDefault,
              set: (v: boolean) => updatePrefs({ camDefault: v }),
            },
            {
              icon: <Video size={20} />,
              title: "Turn on microphone when joining",
              sub: "Start unmuted",
              on: prefs.micDefault,
              set: (v: boolean) => updatePrefs({ micDefault: v }),
            },
            {
              icon: <FlipHorizontal2 size={20} />,
              title: "Mirror my video",
              sub: "Flip your own preview only — others see you correctly",
              on: prefs.mirror,
              set: (v: boolean) => updatePrefs({ mirror: v }),
            },
          ].map((row) => (
            <div key={row.title} className="flex items-center justify-between gap-4 py-4">
              <span className="flex items-center gap-3.5 min-w-0">
                <IconBadge>{row.icon}</IconBadge>
                <span className="flex flex-col min-w-0">
                  <span className="text-[15px]">{row.title}</span>
                  <span className="text-[13px] mt-0.5 truncate" style={{ color: "var(--text-3)" }}>
                    {row.sub}
                  </span>
                </span>
              </span>
              <MdSwitch selected={row.on} onChange={row.set} label={row.title} />
            </div>
          ))}

          <div className="flex flex-wrap items-center justify-between gap-4 py-4">
            <span className="flex items-center gap-3.5 min-w-0">
              <IconBadge>
                <MonitorPlay size={20} />
              </IconBadge>
              <span className="flex flex-col min-w-0">
                <span className="text-[15px]">Video quality</span>
                <span className="text-[13px] mt-0.5" style={{ color: "var(--text-3)" }}>
                  Applies to your outgoing stream
                </span>
              </span>
            </span>
            <md-chip-set role="group" aria-label="Video quality">
              {(
                [
                  ["auto", "Auto"],
                  ["high", "High"],
                  ["saver", "Saver"],
                ] as const
              ).map(([v, label]) => (
                <MdFilterChip
                  key={v}
                  selected={prefs.quality === v}
                  onSelect={() => updatePrefs({ quality: v })}
                >
                  {label}
                </MdFilterChip>
              ))}
            </md-chip-set>
          </div>
        </div>
      </MdCard>

      {/* About */}
      <MdCard className="px-6 sm:px-8 py-5 gap-1 animate-[fadeInUp_0.5s_var(--ease)_both]">
        <h2 className="text-[16px] font-semibold pt-2 pb-2 tracking-[-0.006em]">About</h2>
        <div className="m3-list">
          {[
            ["Version", "1.0"],
            ["Engine", "WebRTC mesh · 8 participants"],
            ["Signaling", "Firebase Auth + Firestore"],
            ["TURN relay", "Cloudflare Worker"],
          ].map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-4 text-[14px] py-4">
              <span style={{ color: "var(--text-3)" }}>{k}</span>
              <span className="font-medium text-right">{v}</span>
            </div>
          ))}
        </div>
      </MdCard>
        </div>
      </div>
    </div>
  );
}
