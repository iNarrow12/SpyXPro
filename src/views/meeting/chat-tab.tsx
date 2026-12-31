"use client";

/* Side-panel chat tab — message list + composer. */

import { useEffect, useRef, useState } from "react";
import { Send } from "lucide-react";
import { colorFor } from "@/logic/ui-helpers";
import type { Msg } from "@/logic/types";

export function ChatTab({
  messages,
  onSend,
}: {
  messages: Msg[];
  onSend: (text: string) => void;
}) {
  const [text, setText] = useState("");
  const listRef = useRef<HTMLDivElement | null>(null);

  // Keep the newest message in view (also when the panel is re-opened).
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  return (
    <div className="flex flex-col h-full">
      <div
        className="m-3 rounded-xl p-3 text-xs leading-relaxed"
        style={{ background: "var(--blue-soft)", color: "var(--blue)" }}
      >
        Messages stay in the room and are visible only to people in the call.
      </div>
      <div ref={listRef} className="flex-1 overflow-y-auto scroll px-3 pb-2 flex flex-col gap-3.5">
        {messages.length === 0 ? (
          <div className="text-sm text-center py-8" style={{ color: "var(--text-3)" }}>
            No messages yet. Say hi!
          </div>
        ) : (
          messages.map((m) => (
            <div
              key={m.id}
              className={`msg flex flex-col ${m.self ? "items-end" : "items-start"}`}
            >
              <div className={`flex items-baseline gap-2 ${m.self ? "flex-row-reverse" : ""}`}>
                <span
                  className="text-[13px] font-medium"
                  style={{ color: m.self ? "var(--blue)" : colorFor(m.name) }}
                >
                  {m.self ? "You" : m.name}
                </span>
                <span className="text-[11px]" style={{ color: "var(--text-3)" }}>
                  {m.time}
                </span>
              </div>
              <div className={`chat-bubble ${m.self ? "self" : "other"}`}>{m.text}</div>
            </div>
          ))
        )}
      </div>
      <form
        className="p-3 flex gap-2"
        style={{ borderTop: "1px solid var(--border)" }}
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          onSend(text.trim());
          setText("");
        }}
      >
        <input
          className="input min-w-0"
          placeholder="Send a message"
          aria-label="Chat message"
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={2000}
        />
        <button type="submit" className="icon-btn active" title="Send" aria-label="Send message">
          <Send size={17} />
        </button>
      </form>
    </div>
  );
}
