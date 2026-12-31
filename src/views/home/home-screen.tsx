"use client";

/* Home shell — top bar, icon rail and the active tab. All room/join/theme
   behaviour comes from useHomeRooms (src/logic/use-home-rooms.ts); each tab
   renders its own file from src/views/home/. */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  History,
  CalendarPlus,
  Home,
  LogOut,
  Moon,
  Radio,
  Search,
  Settings,
  Sun,
  Video,
  X,
} from "lucide-react";
import { useRouter } from "@/lib/router";
import { Avatar } from "@/ui/avatar";
import { stopLocalCamera } from "@/logic/camera";
import { clearProtoUser, getProtoUser, setProtoUser } from "@/logic/session-user";
import { useHomeRooms } from "@/logic/use-home-rooms";
import { HomeTab } from "./home-tab";
import { NewMeetingTab } from "./new-meeting-tab";
import { RoomsTab } from "./rooms-tab";
import { LiveTab } from "./live-tab";
import { HistoryTab } from "./history-tab";
import { SettingsTab } from "./settings-tab";

type Tab = "home" | "new" | "rooms" | "live" | "history" | "settings";

const TAB_TITLES: Record<Tab, string> = {
  home: "Home",
  new: "New meeting",
  rooms: "My rooms",
  live: "Live rooms",
  history: "History",
  settings: "Settings",
};

export function HomeScreen() {
  const router = useRouter();
  const [name, setName] = useState(() => getProtoUser() ?? "");
  const [ready] = useState(() => getProtoUser() !== null);
  const [tab, setTab] = useState<Tab>("home");
  const [menuOpen, setMenuOpen] = useState<"avatar" | null>(null);
  const [search, setSearch] = useState("");
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((text: string) => {
    setToastMsg(text);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastMsg(null), 2400);
  }, []);

  const rooms = useHomeRooms(showToast);
  const {
    permRooms, activeRooms, history, markRoomActive, spinning, updated,
    manualRefresh, openJoin, joinByValue, copyInviteLink, createMeeting,
    startInstant, deletePermRoom, theme, changeTheme,
  } = rooms;

  useEffect(() => {
    if (!getProtoUser()) router.replace("/");
  }, [ready, router]);

  useEffect(() => {
    if (!ready) return;
    document.title = `${TAB_TITLES[tab]} — SpyXPro`;
  }, [tab, ready]);

  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    [],
  );

  function signOut() {
    stopLocalCamera();
    void clearProtoUser();
    router.push("/");
  }

  function go(t: Tab) {
    setTab(t);
    setMenuOpen(null);
  }

  if (!ready) {
    return (
      <main className="min-h-screen grid place-items-center" style={{ background: "var(--bg)" }} aria-busy="true">
        <div className="flex flex-col items-center gap-3">
          <span
            className="w-9 h-9 rounded-full border-[3px] animate-spin"
            style={{ borderColor: "var(--border)", borderTopColor: "var(--brand)" }}
          />
          <span className="text-sm" style={{ color: "var(--text-3)" }}>
            Loading…
          </span>
        </div>
      </main>
    );
  }

  type RailItem = {
    id: Tab;
    label: string;
    icon: React.ReactNode;
  };

  const railItems: RailItem[] = [
    { id: "home", label: "Home", icon: <Home size={21} strokeWidth={1.6} /> },
    { id: "new", label: "New meeting", icon: <CalendarPlus size={21} strokeWidth={1.6} /> },
    { id: "rooms", label: "My rooms", icon: <Video size={21} strokeWidth={1.6} /> },
    { id: "live", label: "Live rooms", icon: <Radio size={21} strokeWidth={1.6} /> },
    { id: "history", label: "History", icon: <History size={21} strokeWidth={1.6} /> },
  ];

  return (
    <div className="h-screen flex flex-col overflow-hidden zp" style={{ background: "var(--bg)" }}>
      {/* click-away layer for rail / avatar menus */}
      {menuOpen && <div className="z-scrim" onClick={() => setMenuOpen(null)} />}

      {/* ---------- top bar ---------- */}
      <header className="z-topbar">
        <button type="button" className="z-brand" aria-label="Home" onClick={() => go("home")}>
          <span className="z-wordmark">SpyXPro</span>
        </button>

        <span className="z-vr" aria-hidden="true" />
        <span className="z-product">Workplace</span>

        <div className="z-top-center">
          <label className="z-search">
            <Search size={15} strokeWidth={2} />
            <input
              type="text"
              placeholder="Search (Ctrl+E)"
              aria-label="Search meetings"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && search.trim()) {
                  const err = joinByValue(search);
                  if (err) showToast(err);
                  else setSearch("");
                }
              }}
            />
            {search && (
              <button
                type="button"
                className="z-search-clear"
                aria-label="Clear search"
                onClick={() => setSearch("")}
              >
                <X size={14} strokeWidth={2} />
              </button>
            )}
          </label>
        </div>

        <div className="z-top-right">
          <button
            type="button"
            className="z-theme-btn"
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            onClick={() => changeTheme(theme === "dark" ? "light" : "dark")}
          >
            {theme === "dark" ? <Sun size={17} strokeWidth={1.8} /> : <Moon size={17} strokeWidth={1.8} />}
          </button>
          <div className="z-avatar-wrap">
            <button
              type="button"
              className="z-avatar-btn"
              aria-label="Account menu"
              onClick={() => setMenuOpen(menuOpen === "avatar" ? null : "avatar")}
            >
              <Avatar name={name} color="#8b5cc9" size={34} />
              <span className="z-presence" />
            </button>
            {menuOpen === "avatar" && (
              <div className="z-pop right" role="menu">
                <div className="z-pop-head">
                  <Avatar name={name} color="#8b5cc9" size={36} />
                  <span className="min-w-0">
                    <span className="block text-[14px] font-medium truncate">{name}</span>
                    <span className="block text-[12px] z-muted">SpyXPro account</span>
                  </span>
                </div>
                <button
                  type="button"
                  className="z-pop-item"
                  onClick={() => go("settings")}
                >
                  <Settings size={16} strokeWidth={1.8} /> Settings
                </button>
                <button type="button" className="z-pop-item danger" onClick={signOut}>
                  <LogOut size={16} strokeWidth={1.8} /> Sign out
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* ---------- rail + content (gray canvas, rounded content sheet) ---------- */}
      <div className="z-shell flex flex-1 min-h-0">
        <aside className="z-rail">
          <div className="z-rail-scroll">
            {railItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`z-rail-item ${tab === item.id ? "active" : ""}`}
                title={item.label}
                aria-current={tab === item.id ? "page" : undefined}
                onClick={() => go(item.id)}
              >
                {item.icon}
                <span className="z-rail-label">{item.label}</span>
              </button>
            ))}
          </div>

          <button
            type="button"
            className={`z-rail-item settings ${tab === "settings" ? "active" : ""}`}
            title="Settings"
            aria-current={tab === "settings" ? "page" : undefined}
            onClick={() => go("settings")}
          >
            <Settings size={21} strokeWidth={1.6} />
            <span className="z-rail-label">Settings</span>
          </button>
        </aside>

        <main className="z-content scroll">
          {tab === "home" ? (
            <HomeTab
              toast={showToast}
              liveRooms={activeRooms}
              onStartInstant={() => void startInstant()}
              onNewMeeting={() => go("new")}
              onJoinValue={joinByValue}
              onJoinRoom={(r) => openJoin(r.id, r.title)}
              onCopyRoom={(r) => void copyInviteLink(r.id, r.title)}
              onRefreshLive={manualRefresh}
              onOpenLive={() => go("live")}
            />
          ) : (
            <div
              key={tab}
              className="max-w-[880px] mx-auto px-4 sm:px-6 py-6 lg:py-8 animate-[fadeInUp_0.35s_var(--ease)_both]"
            >
              {tab === "new" && (
                <NewMeetingTab existingNames={permRooms.map((r) => r.name)} onCreate={createMeeting} />
              )}

              {tab === "rooms" && (
                <RoomsTab
                  rooms={permRooms}
                  onOpen={(p) => {
                    markRoomActive(p.name);
                    openJoin(p.name, p.name, p.password);
                  }}
                  onDelete={(p) => {
                    deletePermRoom(p.name);
                    showToast(`Deleted “${p.name}”`);
                  }}
                  onNavigateNew={() => go("new")}
                />
              )}

              {tab === "live" && (
                <LiveTab
                  rooms={activeRooms}
                  updated={updated}
                  spinning={spinning}
                  onRefresh={manualRefresh}
                  onJoin={(r) => openJoin(r.id, r.title)}
                  onCopy={(r) => void copyInviteLink(r.id, r.title)}
                />
              )}

              {tab === "history" && (
                <HistoryTab
                  entries={history}
                  onRejoin={(e) => {
                    markRoomActive(e.title);
                    openJoin(e.id, e.title);
                  }}
                  onCopy={(e) => void copyInviteLink(e.id, e.title)}
                />
              )}

              {tab === "settings" && (
                <SettingsTab
                  name={name}
                  onRename={(n) => {
                    setName(n);
                    void setProtoUser(n);
                  }}
                  theme={theme}
                  onChangeTheme={changeTheme}
                />
              )}
            </div>
          )}
        </main>
      </div>

      {toastMsg && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[70] pointer-events-none px-4 w-full flex justify-center">
          <div className="toast" role="status" aria-live="polite">
            {toastMsg}
          </div>
        </div>
      )}
    </div>
  );
}
