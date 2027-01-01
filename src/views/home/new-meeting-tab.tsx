"use client";

/* New meeting — room settings form + live summary sidebar. */

import { useState } from "react";
import { CalendarPlus, SlidersHorizontal, Video } from "lucide-react";
import { MdButton } from "@/ui/material/buttons";
import { MdCard } from "@/ui/material/card";
import { MdSelect, MdSwitch, MdTextField } from "@/ui/material/fields";
import { IconBadge } from "@/ui/icon-badge";
import { PageHead } from "@/ui/page-heads";
import type { CreatePayload } from "@/logic/types";

type NewMeetingErrors = Partial<Record<"permName" | "timeout" | "password", string>>;

const PERM_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,31}$/;

export function NewMeetingTab({
  onCreate,
  existingNames = [],
}: {
  onCreate: (p: CreatePayload) => void;
  existingNames?: string[];
}) {
  const [title, setTitle] = useState("");
  const [roomType, setRoomType] = useState<"temporary" | "permanent">("temporary");
  const [permName, setPermName] = useState("");
  const [password, setPassword] = useState("");
  const [timeout_, setTimeout_] = useState("60");
  const [discoverable, setDiscoverable] = useState(true);
  const [errors, setErrors] = useState<NewMeetingErrors>({});

  const pwValue = password.trim();

  function clearError(key: keyof NewMeetingErrors) {
    setErrors((e) => (e[key] ? { ...e, [key]: undefined } : e));
  }

  function validate(): NewMeetingErrors {
    const next: NewMeetingErrors = {};
    if (roomType === "permanent") {
      const name = permName.trim();
      if (!name) {
        next.permName = "Enter a permanent room name.";
      } else if (!PERM_NAME_RE.test(name)) {
        next.permName =
          "Use 2–32 characters: letters, digits, hyphen or underscore, starting with a letter or digit.";
      } else if (existingNames.some((n) => n.toLowerCase() === name.toLowerCase())) {
        next.permName = "You already have a permanent room with this name.";
      }
    }
    const timeoutText = timeout_.trim();
    const timeoutNum = Number(timeoutText);
    if (
      !timeoutText ||
      !/^\d+$/.test(timeoutText) ||
      !Number.isInteger(timeoutNum) ||
      timeoutNum < 10 ||
      timeoutNum > 3600
    ) {
      next.timeout = "Enter a whole number from 10 to 3600 seconds.";
    }
    if (password.length > 0 && (pwValue.length < 4 || pwValue.length > 128)) {
      next.password = "Password must be 4–128 characters (or leave it empty).";
    }
    return next;
  }

  function submit() {
    const next = validate();
    setErrors(next);
    if (Object.values(next).some(Boolean)) return;
    onCreate({
      title: title.trim(),
      roomType,
      permName: permName.trim(),
      password: pwValue.length > 0,
      passwordValue: pwValue,
      timeout: String(Number(timeout_.trim())),
      discoverable,
    });
  }

  return (
    <div className="flex flex-col gap-8">
      <PageHead title="New meeting" subtitle="Set up the room before you go live." />

      <div className="grid gap-5 lg:grid-cols-[1.35fr_1fr] items-start">
        <MdCard
          className="p-6 sm:p-8 gap-5 animate-[fadeInUp_0.42s_var(--ease)_both]"
        >
          {/* md-* fields are custom elements — a real <form> only triggers
              React 19's submitter tracking (which throws for them). */}
          <div className="flex flex-col gap-5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3.5 min-w-0">
                <IconBadge size={44}>
                  <SlidersHorizontal size={20} />
                </IconBadge>
                <h2 className="text-[16px] font-semibold leading-tight tracking-[-0.006em]">Room settings</h2>
              </div>
              <span className="m3-badge">applied when you start</span>
            </div>
            <MdTextField
              label="Meeting title"
              placeholder="Team standup"
              value={title}
              onChange={setTitle}
              maxLength={80}
            />

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <MdSelect<"temporary" | "permanent">
                label="Room type"
                value={roomType}
                onChange={(value) => {
                  setRoomType(value);
                  clearError("permName");
                }}
                options={[
                  { value: "temporary", label: "Temporary room", displayText: "Temporary" },
                  { value: "permanent", label: "Permanent room", displayText: "Permanent" },
                ]}
              />
              <MdTextField
                label="Disconnect timeout (s)"
                type="number"
                inputMode="numeric"
                min={10}
                max={3600}
                step={1}
                value={timeout_}
                onChange={(value) => {
                  setTimeout_(value);
                  clearError("timeout");
                }}
                errorText={errors.timeout}
              />
            </div>

            {roomType === "permanent" && (
              <MdTextField
                label="Permanent room name"
                placeholder="Weekly sync"
                hint="2–32 characters: letters, digits, hyphen, underscore."
                value={permName}
                onChange={(value) => {
                  setPermName(value);
                  clearError("permName");
                }}
                maxLength={32}
                errorText={errors.permName}
              />
            )}

            <MdTextField
              label="Password (optional)"
              type="password"
              placeholder="Leave empty for no password"
              value={password}
              onChange={(value) => {
                setPassword(value);
                clearError("password");
              }}
              maxLength={128}
              autoComplete="new-password"
              errorText={errors.password}
            />

            <div
              className="flex items-center justify-between gap-4 rounded-[12px] px-5 py-4"
              style={{ background: "var(--surface-2)" }}
            >
              <span className="flex flex-col">
                <span className="text-[14.5px]">Show in active rooms list</span>
                <span className="text-[13px] mt-0.5" style={{ color: "var(--text-3)" }}>
                  Others can discover this meeting while it is live
                </span>
              </span>
              <MdSwitch
                selected={discoverable}
                onChange={setDiscoverable}
                label="Show in active rooms list"
              />
            </div>

            <MdButton
              variant="filled"
              onClick={submit}
              icon={<CalendarPlus size={19} />}
              className="w-full mt-1 m3-cta"
            >
              Start meeting
            </MdButton>
            <p className="text-[13px] text-center" style={{ color: "var(--text-3)" }}>
              Next: a quick camera check, then you are in the room.
            </p>
          </div>
        </MdCard>

        {/* Live summary */}
        <aside className="m3-hero p-6 sm:p-8 flex flex-col gap-1 animate-[fadeInUp_0.5s_var(--ease)_both]">
          <div className="flex items-center gap-3.5 mb-3">
            <span className="m3-hero-icon">
              <Video size={24} />
            </span>
            <h3 className="text-[16px] font-semibold leading-tight tracking-[-0.006em]">Summary</h3>
          </div>
          {[
            {
              k: "Type",
              v: roomType === "permanent" ? "Permanent room" : "Temporary room",
            },
            {
              k: "Name",
              v:
                roomType === "permanent"
                  ? permName.trim() || "—"
                  : title.trim() || "Random room ID",
            },
            { k: "Password", v: pwValue ? "Required" : "None" },
            { k: "Timeout", v: `${timeout_ || "60"}s after last leave` },
            { k: "Discoverable", v: discoverable ? "Yes" : "No" },
            { k: "Capacity", v: "8 participants" },
          ].map((row, i, arr) => (
            <div
              key={row.k}
              className="flex items-center justify-between gap-4 text-[14px] py-2.5"
              style={{
                borderBottom:
                  i === arr.length - 1
                    ? "none"
                    : "1px solid color-mix(in srgb, var(--m3-hero-text) 16%, transparent)",
              }}
            >
              <span style={{ color: "var(--m3-hero-text-2)" }}>{row.k}</span>
              <span className="font-medium text-right">{row.v}</span>
            </div>
          ))}
          <p className="text-[13px] mt-2 leading-relaxed" style={{ color: "var(--m3-hero-text-2)" }}>
            Temporary rooms get a random ID like{" "}
            <code style={{ color: "var(--m3-hero-text)", fontWeight: 600 }}>abcd1234efgh</code> and close
            when everyone leaves.
          </p>
        </aside>
      </div>
    </div>
  );
}
