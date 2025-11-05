"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";

function normalizeMathDelimiters(md: string) {
  // Convert display math \[ ... \] → $$ ... $$
  md = md.replace(/\\\[((?:.|\n)+?)\\\]/g, (_m, inner) => `$$\n${inner}\n$$`);
  // Convert inline math \( ... \) → $ ... $
  md = md.replace(/\\\(((?:.|\n)+?)\\\)/g, (_m, inner) => `$${inner}$`);
  return md;
}

/* ----------------------------- Types ------------------------------------- */

type Role = "user" | "assistant" | "system";

type Attachment = {
  id: string;
  file: File;
  url: string;
  ocrText?: string;
  status: "pending" | "processing" | "done" | "error";
  error?: string;
};

type Message = {
  id: string;
  role: Role;
  content: string;
  attachments?: Attachment[];
  createdAt: number;
};

type ChatThread = {
  id: string;
  title: string;
  messages: Message[];
  createdAt: number;
  updatedAt: number;
};

/* ------------------------- Utils & Storage ------------------------------- */

function uid() {
  try {
    return crypto.randomUUID();
  } catch {
    return Math.random().toString(36).slice(2);
  }
}

function classNames(...xs: Array<string | false | undefined | null>) {
  return xs.filter(Boolean).join(" ");
}

const LS_KEY = "aimt.chats.v1";
function loadChats(): ChatThread[] {
  try {
    const raw = localStorage.getItem(LS_KEY);
    return raw ? (JSON.parse(raw) as ChatThread[]) : [];
  } catch {
    return [];
  }
}
function saveChats(chats: ChatThread[]) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(chats));
  } catch {}
}

/* ---------------------- KaTeX / Sanitize config -------------------------- */

// Allow className so KaTeX + highlight.js can style
const sanitizeSchema: any = (() => {
  const s: any = JSON.parse(JSON.stringify(defaultSchema));
  s.attributes = s.attributes || {};
  s.attributes["*"] = [...(s.attributes["*"] || []), "className"];
  return s;
})();

/* ================================ App ==================================== */

export default function Page() {
  // Inject KaTeX CSS (CDN) once on client
  useEffect(() => {
    const id = "katex-css-link";
    if (!document.getElementById(id)) {
      const link = document.createElement("link");
      link.id = id;
      link.rel = "stylesheet";
      link.href = "https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.css";
      link.integrity =
        "sha384-n8MVd4RsNIU0tAv4ct0nTaAbDJwPJzDEaqSD1odI+WdtXRGWt2kTvGFasHpSy3SV";
      link.crossOrigin = "anonymous";
      document.head.appendChild(link);
    }
  }, []);

  // Hydration gate — prevents SSR/client mismatches
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  function makeNewChat(): ChatThread {
    const now = Date.now();
    return {
      id: uid(),
      title: "New chat",
      messages: [],
      createdAt: now,
      updatedAt: now,
    };
  }

  // Start empty on server; load localStorage on client after mount
  const [chats, setChats] = useState<ChatThread[]>([]);
  const [activeId, setActiveId] = useState<string>("");

  useEffect(() => {
    const loaded = loadChats();
    if (loaded.length) {
      setChats(loaded);
      setActiveId(loaded[0].id);
    } else {
      const c = makeNewChat();
      setChats([c]);
      setActiveId(c.id);
    }
  }, []);

  // Persist when chats change (client only)
  useEffect(() => {
    if (mounted) saveChats(chats);
  }, [mounted, chats]);

  const active = useMemo(
    () => chats.find((c) => c.id === activeId) ?? null,
    [chats, activeId]
  );

  function handleNewChat() {
    const c = makeNewChat();
    setChats((prev) => [c, ...prev]);
    setActiveId(c.id);
  }

  function updateActive(updater: (c: ChatThread) => ChatThread) {
    setChats((prev) => prev.map((c) => (c.id === activeId ? updater({ ...c }) : c)));
  }

  /* ------------------------- Composer state ------------------------------ */

  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [active?.messages.length]);

  function onFilesSelected(files: FileList | null) {
    if (!files || files.length === 0) return;
    const next: Attachment[] = [];
    for (const f of Array.from(files)) {
      if (!f.type.startsWith("image/")) continue;
      next.push({ id: uid(), file: f, url: URL.createObjectURL(f), status: "pending" });
    }
    setAttachments((prev) => [...prev, ...next]);
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    onFilesSelected(e.dataTransfer.files);
  }

  function onPaste(e: React.ClipboardEvent) {
    if (!e.clipboardData?.items) return;
    const items = e.clipboardData.items;
    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.kind === "file") {
        const f = it.getAsFile();
        if (f && f.type.startsWith("image/")) files.push(f);
      }
    }
    if (files.length)
      onFilesSelected({ length: files.length, item: (i: number) => files[i], 0: files[0] } as any);
  }

  function removeAttachment(id: string) {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  }

  /* ----------------------------- Send flow ------------------------------- */

  const [sending, setSending] = useState(false);

  async function handleSend() {
    if (!active) return;
    const trimmed = text.trim();
    if (!trimmed && attachments.length === 0) return;

    setSending(true);

    const userMsg: Message = {
      id: uid(),
      role: "user",
      content: trimmed,
      createdAt: Date.now(),
      attachments: attachments.map((a) => ({ ...a })),
    };

    updateActive((c) => ({
      ...c,
      title:
        c.messages.length === 0 && trimmed
          ? trimmed.slice(0, 40) + (trimmed.length > 40 ? "…" : "")
          : c.title,
      messages: [...c.messages, userMsg],
      updatedAt: Date.now(),
    }));

    setText("");
    setAttachments([]);

    try {
      // OCR attachments
      const withOcr = await Promise.all(
        (userMsg.attachments ?? []).map(async (att) => {
          try {
            const ocrText = await callOcrEndpoint(att.file);
            return { ...att, ocrText, status: "done" as const };
          } catch (err: any) {
            return { ...att, status: "error" as const, error: String(err?.message || err) };
          }
        })
      );

      // Ask assistant
      const assistantText = await callChatEndpointFromThread({
        ...active,
        // we need to reflect the OCR on the last user message for this call
        messages: [
          ...active.messages.filter(m => m.id !== userMsg.id),
          { ...userMsg, attachments: withOcr }
        ],
      });

      const asstMsg: Message = {
        id: uid(),
        role: "assistant",
        content: assistantText,
        createdAt: Date.now(),
      };

      updateActive((c) => {
        const msgs = [...c.messages];
        const idx = msgs.findIndex((m) => m.id === userMsg.id);
        if (idx >= 0) msgs[idx] = { ...msgs[idx], attachments: withOcr };
        return { ...c, messages: [...msgs, asstMsg], updatedAt: Date.now() };
      });
    } catch (err: any) {
      updateActive((c) => ({
        ...c,
        messages: [
          ...c.messages,
          {
            id: uid(),
            role: "assistant",
            content: `Sorry—something went wrong: ${String(err?.message || err)}`,
            createdAt: Date.now(),
          },
        ],
        updatedAt: Date.now(),
      }));
    } finally {
      setSending(false);
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!sending) handleSend();
    }
  }

  function formatUpdatedAt(ts: number) {
    // Only called when mounted to avoid SSR/locale drift
    return new Intl.DateTimeFormat("en-US", {
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(ts));
  }

  /* ------------------------------- Render -------------------------------- */

  return (
    <div className="h-screen w-screen bg-zinc-950 text-zinc-100 flex">
      {/* Sidebar */}
      <aside className="w-72 shrink-0 border-r border-zinc-800 flex flex-col">
        <div className="p-3 border-b border-zinc-800">
          <button
            onClick={handleNewChat}
            className="w-full rounded-xl bg-zinc-800 hover:bg-zinc-700 transition px-3 py-2 text-left text-sm"
          >
            + New chat
          </button>
        </div>

        <div className="flex-1 overflow-auto">
          <ul className="p-2 space-y-1">
            {!mounted ? (
              <li className="px-3 py-2 text-sm text-zinc-400">Loading chats…</li>
            ) : chats.length === 0 ? (
              <li className="px-3 py-2 text-sm text-zinc-400">No chats yet</li>
            ) : (
              chats.map((c) => (
                <li key={c.id}>
                  <button
                    onClick={() => setActiveId(c.id)}
                    className={
                      c.id === activeId
                        ? "w-full text-left px-3 py-2 rounded-lg bg-zinc-800"
                        : "w-full text-left px-3 py-2 rounded-lg hover:bg-zinc-900"
                    }
                  >
                    <div className="truncate text-sm">{c.title || "New chat"}</div>
                    <div className="text-[10px] text-zinc-400 mt-0.5">
                      {mounted ? formatUpdatedAt(c.updatedAt) : ""}
                    </div>
                  </button>
                </li>
              ))
            )}
          </ul>
        </div>
      </aside>

      {/* Main */}
      <section className="flex-1 flex flex-col">
        <header className="h-12 border-b border-zinc-800 flex items-center px-4 text-sm text-zinc-300">
          AI Math Tutor
        </header>

        {/* Messages */}
        <div
          ref={scrollRef}
          className="flex-1 overflow-auto p-4 space-y-4"
          onDrop={onDrop}
          onDragOver={(e) => e.preventDefault()}
        >
          <div className="space-y-4">
            {!mounted ? (
              <div className="text-sm text-zinc-400">Loading…</div>
            ) : !active || active.messages.length === 0 ? (
              <div>
                <EmptyState onExample={(s) => setText(s)} />
              </div>
            ) : (
              active.messages.map((m) => <MessageBubble key={m.id} msg={m} />)
            )}
          </div>
        </div>

        {/* Composer */}
        <div className="border-t border-zinc-800 p-3">
          <div className="max-w-3xl mx-auto">
            {attachments.length > 0 && (
              <div className="mb-2 flex gap-2 flex-wrap">
                {attachments.map((att) => (
                  <div key={att.id} className="relative">
                    <img
                      src={att.url}
                      alt="preview"
                      className="h-16 w-16 object-cover rounded-lg border border-zinc-800"
                    />
                    <button
                      onClick={() => removeAttachment(att.id)}
                      className="absolute -top-2 -right-2 h-6 w-6 rounded-full bg-zinc-900 border border-zinc-700 hover:bg-zinc-800 text-xs"
                      title="Remove"
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="rounded-2xl border border-zinc-700 bg-zinc-900 focus-within:border-zinc-500">
              <textarea
                ref={inputRef}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={onKeyDown}
                onPaste={onPaste}
                placeholder="Ask a math question…  (Shift+Enter = newline). Inline math with $...$, display math with $$...$$"
                className="w-full bg-transparent resize-none outline-none text-sm p-3 min-h-[72px]"
              />
              <div className="flex items-center justify-between px-3 pb-2">
                <div className="flex items-center gap-2">
                  <label className="cursor-pointer text-xs px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700">
                    Upload image
                    <input
                      className="hidden"
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={(e) => onFilesSelected(e.target.files)}
                    />
                  </label>
                  <span className="text-[11px] text-zinc-500">Drag & drop or paste images too</span>
                </div>
                <button
                  disabled={sending}
                  onClick={handleSend}
                  className={classNames(
                    "px-3 py-1.5 rounded-xl text-sm",
                    sending ? "bg-zinc-700 text-zinc-400" : "bg-zinc-200 text-zinc-900 hover:bg-white"
                  )}
                >
                  {sending ? "Sending…" : "Send"}
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

/* --------------------------- Subcomponents -------------------------------- */

function MessageBubble({ msg }: { msg: Message }) {
  const isUser = msg.role === "user";
  return (
    <div className={classNames("flex gap-3", isUser ? "justify-end" : "justify-start")}>
      {!isUser && (
        <div className="h-8 w-8 rounded-full bg-emerald-400/15 border border-emerald-700/30 flex items-center justify-center text-emerald-300 text-xs">
          AI
        </div>
      )}

      <div
        className={classNames(
          "max-w-[80%] rounded-2xl px-3 py-2 border",
          isUser ? "bg-zinc-800 border-zinc-700" : "bg-zinc-900 border-zinc-800"
        )}
      >
        <div className="text-[11px] text-zinc-400 mb-1">
          {new Date(msg.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
        </div>

        {msg.attachments && msg.attachments.length > 0 && (
          <div className="mb-2 flex gap-2 flex-wrap">
            {msg.attachments.map((att) => (
              <figure key={att.id}>
                <img
                  src={att.url}
                  alt="attachment"
                  className="h-24 w-24 object-cover rounded-lg border border-zinc-800"
                />
                {att.ocrText ? (
                  <figcaption className="mt-1 text-[10px] text-zinc-400 line-clamp-2">
                    {att.ocrText}
                  </figcaption>
                ) : att.status === "error" ? (
                  <figcaption className="mt-1 text-[10px] text-red-400">OCR failed</figcaption>
                ) : null}
              </figure>
            ))}
          </div>
        )}

        <div className="prose prose-invert max-w-none prose-p:my-2 prose-pre:bg-zinc-900 prose-pre:border prose-pre:border-zinc-800">
          <ReactMarkdown
            remarkPlugins={[remarkGfm, remarkMath]}
            rehypePlugins={[rehypeKatex, [rehypeSanitize, sanitizeSchema], rehypeHighlight]}
          >
            {normalizeMathDelimiters(msg.content)}
          </ReactMarkdown>
        </div>
      </div>

      {isUser && (
        <div className="h-8 w-8 rounded-full bg-sky-400/15 border border-sky-700/30 flex items-center justify-center text-sky-300 text-xs">
          You
        </div>
      )}
    </div>
  );
}

function EmptyState({ onExample }: { onExample: (s: string) => void }) {
  return (
    <div className="h-full w-full grid place-items-center text-center">
      <div>
        <h2 className="text-lg font-semibold mb-2">Ask a math question</h2>
        <p className="text-zinc-400 text-sm mb-4">
          Type a question and optionally attach a photo of your work. I’ll OCR it with Mathpix and
          explain step-by-step.
        </p>
        <div className="flex gap-2 justify-center">
          {[
            "How do I solve x^2 - 5x + 6 = 0?",
            "Differentiate y = x^x",
            "Find the integral of (2x)/(x^2+1)",
          ].map((ex) => (
            <button
              key={ex}
              onClick={() => onExample(ex)}
              className="text-xs px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700"
            >
              {ex}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ------------------------ Prompt construction ------------------------------ */

function buildPrompt(userText: string, atts: Attachment[]) {
  const ocrChunks = atts
    .map((a, i) =>
      a.ocrText ? `Image ${i + 1} OCR (from Mathpix):\n"""\n${a.ocrText}\n"""` : null
    )
    .filter(Boolean)
    .join("\n\n");

  const instruction =
    "You are an AI math tutor. Show steps, check work, and highlight mistakes gently. If the OCR contains LaTeX, render math in LaTeX. If images show partial work, pick up from there.";

  return [instruction, userText && `User question:\n${userText}`, ocrChunks]
    .filter(Boolean)
    .join("\n\n");
}

/* --------------------- Backend integration calls --------------------------- */

async function callOcrEndpoint(file: File): Promise<string> {
  const fd = new FormData();
  fd.append("file", file);
  fd.append(
    "options_json",
    JSON.stringify({ rm_spaces: true, math_inline_delimiters: ["$", "$"] })
  );

  const res = await fetch("/api/ocr", { method: "POST", body: fd });
  if (!res.ok) throw new Error(`OCR failed: ${res.status}`);
  const data = await res.json();
  return data.text as string;
}

// ---- System prompt ----
const DEFAULT_SYSTEM_PROMPT = `
You are a patient math tutor. NEVER give direct answers. Guide through questions: 'What information do we have?' 'What method might help?' If stuck >2 turns, provide concrete hint. Use encouraging language.
`.trim();

// Build a ChatML-like messages array from the active thread.
// We inject any OCR text INTO the user's message for that turn so the model sees it.
function buildMessagesForModel(thread: ChatThread, system = DEFAULT_SYSTEM_PROMPT) {
  const msgs: Array<{ role: "system" | "user" | "assistant"; content: string }> = [];
  msgs.push({ role: "system", content: system });

  for (const m of thread.messages) {
    if (m.role === "system") {
      // Keep just in case you had any prior system messages
      msgs.push({ role: "system", content: m.content });
      continue;
    }
    if (m.role === "user") {
      const ocrChunks =
        (m.attachments ?? [])
          .filter(a => a.ocrText && a.status === "done")
          .map((a, i) => `Image ${i + 1} OCR:\n"""\n${a.ocrText}\n"""`)
          .join("\n\n") || "";

      const combined =
        ocrChunks
          ? `User message:\n${m.content || "(no text)"}\n\n${ocrChunks}`
          : (m.content || "(no text)");

      msgs.push({ role: "user", content: combined });
    } else if (m.role === "assistant") {
      msgs.push({ role: "assistant", content: m.content });
    }
  }

  return msgs;
}

// Simple token-ish budget: trim older turns if too long.
// You can swap this for tiktoken later; this is a character budget fallback.
function trimHistory(messages: Array<{ role: "system" | "user" | "assistant"; content: string }>, maxChars = 12000) {
  const keep: typeof messages = [];
  let used = 0;
  // always keep the first system message
  if (messages.length && messages[0].role === "system") {
    keep.push(messages[0]);
  }
  // walk backwards through conversational turns until we hit the budget
  for (let i = messages.length - 1; i >= 1; i--) {
    const m = messages[i];
    const len = (m.content?.length || 0) + 20; // fudge role + structure
    if (used + len > maxChars) break;
    keep.unshift(m);
    used += len;
  }
  return keep;
}

async function callChatEndpointFromThread(thread: ChatThread): Promise<string> {
  let messages = buildMessagesForModel(thread);
  messages = trimHistory(messages); // keep recent turns under budget

  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages }),
  });
  if (!res.ok) throw new Error(`Chat failed: ${res.status}`);
  const data = await res.json();
  return data.answer as string;
}

