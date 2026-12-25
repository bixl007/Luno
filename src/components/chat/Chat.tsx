"use client";

import { UserButton, useClerk, useUser } from "@clerk/nextjs";
import { Lock, PanelLeft, PanelRight } from "lucide-react";
import { useState, useRef, useEffect, useMemo } from "react";
import { useRouter } from "next/navigation";
import { MAX_ATTACHMENTS, MAX_TOTAL_BYTES, attachmentMeta } from "@/lib/attachments";
import type { ModelOption } from "@/lib/ai/models";
import type { RunEnd } from "@/lib/http/runFollower";
import { DEFAULT_PREFERENCES, hueOf, type Preferences } from "@/lib/preferences";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Toaster, notify } from "@/components/ui/Toaster";
import { cn } from "@/lib/utils";
import { Composer, type ComposerExtras } from "./Composer";
import { ContextPanel } from "./ContextPanel";
import { EMPTY_DRAFT, giveBack, isSameDraft, type Draft } from "./drafts";
import { EmptyState } from "./EmptyState";
import { MessageBubble } from "./MessageBubble";
import { SettingsDialog } from "./SettingsDialog";
import { Sidebar } from "./Sidebar";
import type { Chat as ChatType, Message, StepChange } from "./types";
import { prepareFile, sizeOf } from "./files";
import { useMessageActions } from "./useMessageActions";
import { usePython } from "./usePython";
import { useRun, useSignedInFetch } from "./useRun";

const MODEL_KEY = "luno.model";
const SEND_TIMEOUT_MS = 90_000; // long enough for 3 MB of files on a slow phone
// Send and Stop are one button. A click just after it changed was meant for what it was before.
const CHANGED_BUTTON_MS = 600;
const FEW_REPLIES = 5;
const BUSY_TEXT = "Luno is still answering in this chat. Your message is kept in the box.";

/** Keeps the open chat in the address, so a refresh comes back to it. */
const rememberChat = (id: number | null) => window.history.replaceState(null, "", id === null ? window.location.pathname : `?chat=${id}`);

const iconButton =
  "grid size-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";

export default function Chat({ models }: { models: ModelOption[] }) {
  const { user } = useUser();
  const { signOut } = useClerk();
  const [preferences, setPreferences] = useState<Preferences>(DEFAULT_PREFERENCES);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [model, setModel] = useState(models[0]?.id ?? "auto");
  /** The choice in private chats, kept apart from the one for normal chats and not remembered. */
  const [privateModel, setPrivateModel] = useState<string | null>(null);
  const displayName = preferences.nickname || user?.firstName || user?.username;
  const [chats, setChats] = useState<ChatType[]>([]);
  const [chatsLoading, setChatsLoading] = useState(true);
  const [loading, setLoading] = useState<"loading" | "failed" | null>(null);
  const [selectedChat, setSelectedChat] = useState<ChatType | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ChatType | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  // One draft per chat, under its id or "new". Also in a ref: files are read one at a time and sends finish later, so a
  // closure over state would be stale.
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const draftsRef = useRef(drafts);
  /** The message on its way to the server, until its reply has an id. */
  const [sending, setSending] = useState<{ isPrivate: boolean } | null>(null);
  const sendsInFlight = useRef(new Set<string>());
  /** Sends without a clear answer. The server may have received one all the same, so sending it again uses the same key. */
  const failedSends = useRef<Record<string, { clientKey: string; draft: Draft }>>({});
  const [runId, setRunId] = useState<string | null>(null);
  const [stoppingRun, setStoppingRun] = useState<string | null>(null);
  const replyStartedAt = useRef(0);
  /** A reply has just ended, see CHANGED_BUTTON_MS. */
  const [justEnded, setJustEnded] = useState(false);
  /** The last retry, edit or restart without a clear answer: pressed again, it goes out with the same key. */
  /** A run whose answer has other versions beside it, which the page learns by reading the chat again when it ends. */
  const versionedRun = useRef<string | null>(null);
  /** Counts what was sent, so that a chat read before the last send does not replace what is on screen. */
  const sendCount = useRef(0);
  const failedBranch = useRef<{ wanted: string; clientKey: string } | null>(null);
  const [remaining, setRemaining] = useState<number | null>(null);
  /** What is on screen. Replaced whenever another chat is opened, so a late answer can tell it is no longer wanted. */
  const view = useRef<{ chatId: number | null }>({ chatId: null });
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isContextPanelOpen, setIsContextPanelOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const [isAtEnd, setIsAtEnd] = useState(true);
  const router = useRouter();
  const { isListening, speak, copyToClipboard, copyCodeToClipboard, exportAsPDF } = useMessageActions();
  const { signedInFetch, refreshSignIn } = useSignedInFetch();
  const reply = useRun(runId, refreshSignIn, replyEnded, () => {
    if (selectedChat) openChat(selectedChat);
    setJustEnded(true);
  });

  const results = usePython(runId, reply.activity, signedInFetch);

  const isReplying = sending !== null || runId !== null;
  const draftKey = String(selectedChat?.id ?? "new");
  const draft = drafts[draftKey] ?? EMPTY_DRAFT;
  const listed = selectedChat && chats.find((c) => c.id === selectedChat.id);
  // The list has the latest title.
  const chat = selectedChat && { ...selectedChat, title: listed?.title ?? selectedChat.title };
  // Only the server's word counts. Until it has come nothing is promised, no model is offered and nothing can be sent.
  const privacy = chat ? (chat.isPrivate ?? listed?.isPrivate) : (sending ?? draft).isPrivate;
  const isPrivate = privacy === true;
  const privateModels = models.filter((m) => m.provider === "groq");
  const allowedModels = privacy === undefined ? [] : isPrivate ? privateModels : models;
  const wantedModel = isPrivate ? (privateModel ?? model) : model;
  const chosenModel = allowedModels.some((m) => m.id === wantedModel) ? wantedModel : (allowedModels[0]?.id ?? "auto");
  const liveMessage = useMemo<Message>(() => ({ role: "assistant", content: reply.text, status: reply.status, activity: reply.activity, runId, live: true }), [reply.text, reply.status, reply.activity, runId]);
  /** Whether another version of a question or an answer can be started or shown now. */
  const canBranch = !isReplying && loading === null && privacy !== undefined;
  const visibleMessages = isReplying ? [...messages, liveMessage] : messages;

  useEffect(() => {
    if (user) {
      fetchChats();
      void loadPreferences(); // defaults are fine if this fails
    }
  }, [user]);

  useEffect(() => {
    document.documentElement.style.setProperty("--accent-hue", String(hueOf(preferences.accent)));
  }, [preferences.accent]);

  // Restored after mount (not in the initial state) so the server and browser render the same first frame.
  useEffect(() => {
    try {
      const saved = localStorage.getItem(MODEL_KEY);
      if (saved && models.some((m) => m.id === saved)) setModel(saved);
    } catch {
      // Storage can be blocked; Auto is fine.
    }
  }, [models]);

  // After a refresh, carry on with the chat that was open.
  useEffect(() => {
    const id = Number(new URLSearchParams(window.location.search).get("chat"));
    if (Number.isInteger(id) && id > 0) openChat({ id, title: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the page opens
  }, []);

  useEffect(() => {
    if (!justEnded) return;
    const timer = setTimeout(() => setJustEnded(false), CHANGED_BUTTON_MS);
    return () => clearTimeout(timer);
  }, [justEnded]);

  const showWelcome = !selectedChat && !sending;

  // Follow the reply only while the reader is at the bottom, and without animation while it streams: a new smooth
  // scroll on every update never finishes, which looks like flicker.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTo({ top: el.scrollHeight, behavior: isReplying ? "auto" : "smooth" });
  }, [messages, liveMessage, isReplying]);

  async function fetchChats() {
    try {
      const res = await signedInFetch("/api/chat");
      if (res.ok) setChats(await res.json());
      else notify.error("Couldn't load your chats");
    } catch {
      notify.error("Couldn't load your chats");
    }
    setChatsLoading(false);
  }

  /** Shows a chat, and the reply being written in it if there is one. `null` is the screen for a new chat. */
  async function openChat(next: ChatType | null) {
    const mine = (view.current = { chatId: next?.id ?? null });
    rememberChat(mine.chatId);
    stickToBottom.current = true;
    setSelectedChat(next);
    setMessages([]);
    setRunId(null);
    setSending(null);
    setJustEnded(false);
    setLoading(next ? "loading" : null);
    if (!next) return;

    const res = await signedInFetch(`/api/message?chatId=${next.id}`).catch(() => null);
    const body = res?.ok ? await res.json().catch(() => null) : null;
    if (mine !== view.current) return;
    if (body) {
      setSelectedChat({ ...next, isPrivate: body.isPrivate });
      setMessages(body.messages);
      setRunId(body.activeRun?.id ?? null);
      versionedRun.current = body.activeRun?.id ?? null;
      setLoading(null);
    } else if (res?.status === 404) {
      setChats((prev) => prev.filter((c) => c.id !== next.id));
      openChat(null);
      notify.error("That chat no longer exists.", 3000);
    } else {
      setLoading("failed");
    }
  }

  /** Reads the open chat again without clearing it: the versions of its messages, or another branch of it. */
  async function refreshMessages(): Promise<void> {
    const mine = view.current;
    const sends = sendCount.current;
    if (mine.chatId === null) return;
    const res = await signedInFetch(`/api/message?chatId=${mine.chatId}`).catch(() => null);
    const body = res?.ok ? await res.json().catch(() => null) : null;
    if (!body || mine !== view.current || sends !== sendCount.current) return;
    setMessages(body.messages);
    setRunId(body.activeRun?.id ?? null);
  }

  function replyEnded({ message }: RunEnd) {
    setJustEnded(true);
    setMessages((prev) => (prev.some((m) => m.id === message.id) ? prev : [...prev, message]));
    setRunId(null);
    fetchChats(); // its order, and a title made meanwhile
    if (message.runId === versionedRun.current) void refreshMessages();
  }

  function updateDraft(key: string, change: (draft: Draft) => Draft) {
    draftsRef.current = { ...draftsRef.current, [key]: change(draftsRef.current[key] ?? EMPTY_DRAFT) };
    setDrafts(draftsRef.current);
  }
  /** A change made by the person. What is in the box is then a new message, even if it reads like the one that failed. */
  function editDraft(change: (draft: Draft) => Draft) {
    delete failedSends.current[draftKey];
    updateDraft(draftKey, change);
  }
  const setInput = (text: string) => editDraft((d) => ({ ...d, text }));

  async function addFiles(files: File[]) {
    const mine = view.current;
    const forPrivate = draft.isPrivate;
    for (const file of files) {
      try {
        const prepared = await prepareFile(file);
        const key = String(mine.chatId ?? "new"); // the chat can have been created while the file was read
        const next = [...(draftsRef.current[key] ?? EMPTY_DRAFT).files, prepared];
        if (next.length > MAX_ATTACHMENTS) {
          notify.error(`You can attach up to ${MAX_ATTACHMENTS} files.`, 3000);
          return;
        }
        if (next.reduce((sum, a) => sum + sizeOf(a), 0) > MAX_TOTAL_BYTES) {
          notify.error("Those files are too large together. Keep them under 3 MB.", 3000);
          continue;
        }
        // By now the box can belong to a normal chat. A file picked for a private one makes it private again.
        updateDraft(key, (d) => ({ ...d, files: next, isPrivate: d.isPrivate || forPrivate }));
      } catch (error: any) {
        notify.error(error.message || "Couldn't read that file.", 3000);
      }
    }
  }

  /** Resolves to whether the saved settings are here now. */
  async function loadPreferences(): Promise<boolean> {
    const res = await signedInFetch("/api/preferences").catch(() => null);
    const saved = res?.ok ? await res.json().catch(() => null) : null;
    if (saved) setPreferences(saved);
    return Boolean(saved);
  }

  /** Saving replaces all settings, so the dialog opens only with those that are saved now. */
  async function openSettings() {
    closeDrawerOnMobile();
    if (await loadPreferences()) setIsSettingsOpen(true);
    else notify.error("Couldn't load your settings. Please try again.", 3000);
  }

  async function savePreferences(next: Preferences) {
    try {
      const res = await fetch("/api/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      });
      if (!res.ok) throw new Error("Request failed");
      setPreferences(await res.json());
      notify.success("Saved");
    } catch (error) {
      notify.error("Couldn't save your settings. Please try again.", 3000);
      throw error;
    }
  }

  async function deleteAccount() {
    const failed = "Couldn't delete your account. Please try again.";
    const res = await fetch("/api/account", { method: "DELETE" }).catch(() => null);
    if (!res?.ok) throw new Error((await res?.json().catch(() => null))?.error ?? failed);
    // The account is already gone, so leave the dashboard even if ending its session fails.
    await signOut({ redirectUrl: "/" }).catch(() => window.location.assign("/"));
  }

  function changeModel(id: string) {
    if (isPrivate) {
      setPrivateModel(id);
      return;
    }
    setModel(id);
    try {
      localStorage.setItem(MODEL_KEY, id);
    } catch {
      // Not remembered across visits, but this session still uses it.
    }
  }

  const composerExtras: ComposerExtras = {
    attachments: draft.files,
    onAttach: addFiles,
    onRemoveAttachment: (index) => editDraft((d) => ({ ...d, files: d.files.filter((_, i) => i !== index) })),
    models: allowedModels,
    model: chosenModel,
    onModelChange: changeModel,
    companion: preferences.companion,
    busy: isReplying,
    onStop: runId ? stopReply : undefined,
    justEnded,
    stopping: stoppingRun !== null && stoppingRun === runId,
    research: isPrivate || privacy === undefined ? undefined : { isOn: draft.isResearch, onChange: (on) => editDraft((d) => ({ ...d, isResearch: on })) },
    privacy: !chat && !sending && privateModels.length > 0 ? { isPrivate, onChange: (on) => editDraft((d) => ({ ...d, isPrivate: on })) } : undefined,
  };

  async function postRun(payload: object): Promise<{ res: Response | null; body: any }> {
    let res: Response | null = null;
    try {
      res = await signedInFetch("/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      return { res, body: await res.json() };
    } catch {
      return { res, body: null }; // no answer, or not one of ours: a failed send
    }
  }

  function explainFailure(res: Response | null, body: any) {
    const reason = res?.status === 401 ? "Your sign-in has expired. Please sign in again." : body?.error;
    notify.error(typeof reason === "string" ? reason : "Failed to send message. Please try again.", 4000);
  }

  /**
   * Asks for another version of something in the open chat: a new answer, a changed question, or an answer from one of
   * its steps. `kept` is what stays on screen above it. Resolves to whether an editor can close:
   * it was accepted, or its text is in the message box.
   */
  async function startBranch(wanted: { content?: string; [key: string]: unknown }, kept: Message[]): Promise<boolean> {
    const mine = view.current;
    const key = String(mine.chatId);
    if (!canBranch || !chat || sendsInFlight.current.has(key)) return false;
    const signature = JSON.stringify([key, wanted]);
    const clientKey = failedBranch.current?.wanted === signature ? failedBranch.current.clientKey : crypto.randomUUID();
    const before = messages;
    sendsInFlight.current.add(key);
    sendCount.current++;
    stickToBottom.current = true;
    setSending({ isPrivate });
    setMessages(kept);
    const { res, body } = await postRun({ ...wanted, clientKey, chatId: chat.id, model: chosenModel, isPrivate });
    sendsInFlight.current.delete(key);
    const isOnScreen = mine === view.current;

    if (!res?.ok || !body?.runId) {
      failedBranch.current = !res || res.status >= 500 ? { wanted: signature, clientKey } : null;
      if (isOnScreen) {
        setMessages(before);
        setSending(null);
      }
      const isBusy = res?.status === 409;
      // Reading the chat again, or having left it, closes the editor that holds the new question.
      const isGivenBack = Boolean(wanted.content) && (isBusy || !isOnScreen);
      if (isGivenBack) updateDraft(key, (now) => giveBack({ ...EMPTY_DRAFT, text: wanted.content! }, now));
      if (isBusy && isOnScreen) openChat(chat);
      if (isBusy && wanted.content) notify.info(BUSY_TEXT, 4000);
      else explainFailure(res, body);
      return isGivenBack;
    }
    failedBranch.current = null;
    if (typeof body.remaining === "number") setRemaining(body.remaining);
    if (isOnScreen) {
      setMessages([...kept.slice(0, -1), { ...kept[kept.length - 1], id: body.questionId }]);
      setSending(null);
      setRunId(body.runId);
      versionedRun.current = body.runId;
      replyStartedAt.current = Date.now();
    } else if (view.current.chatId === chat.id) openChat(chat);
    return true;
  }

  /** The messages up to the question that the message at `index` is or answers. */
  const upToQuestion = (index: number) => messages.slice(0, messages.findLastIndex((m, i) => i <= index && m.role === "user") + 1);

  const branchActions = {
    retry: (message: Message) => void startBranch({ retryOf: message.id }, upToQuestion(messages.indexOf(message))),
    edit: (message: Message, text: string) => {
      const { attachments } = message;
      return startBranch({ editOf: message.id, content: text }, [...messages.slice(0, messages.indexOf(message)), { role: "user", content: text, attachments }]);
    },
    restart: (fromRun: string, step: number, change?: StepChange) =>
      void startBranch({ fork: { runId: fromRun, step, ...(change ? { change } : {}) } }, upToQuestion(messages.findLastIndex((m) => m.runId === fromRun))),
    show: async (leafId: number) => {
      if (!canBranch || !chat) return;
      const init = { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ leafId }) };
      const res = await signedInFetch(`/api/chat/${chat.id}`, init).catch(() => null);
      if (res?.ok) await refreshMessages();
      else notify.error("Couldn't show that version. Please try again.", 3000);
    },
  };
  // Memoised bubbles can hold old handlers, which must still act on what is on screen now.
  const latestActions = useRef(branchActions);
  useEffect(() => {
    latestActions.current = branchActions;
  });

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    const key = draftKey;
    const sent = draftsRef.current[key] ?? EMPTY_DRAFT;
    if (isReplying || loading !== null || privacy === undefined || sendsInFlight.current.has(key)) return;
    if (!sent.text.trim() && sent.files.length === 0) return;
    const { submitter } = e.nativeEvent as SubmitEvent; // empty when Enter was pressed in the box
    if (submitter && justEnded) return;

    const mine = view.current;
    const chatId = mine.chatId ?? undefined;
    const failed = failedSends.current[key];
    const clientKey = failed && isSameDraft(failed.draft, sent) ? failed.clientKey : crypto.randomUUID();
    const question: Message = { content: sent.text, role: "user", ...(sent.files.length ? { attachments: sent.files.map(attachmentMeta) } : {}) };
    sendsInFlight.current.add(key);
    sendCount.current++;
    stickToBottom.current = true;
    setSending({ isPrivate });
    setMessages((prev) => [...prev, question]);
    // What is typed from here on belongs to the same chat, so it stays private too.
    updateDraft(key, () => ({ ...EMPTY_DRAFT, isPrivate: sent.isPrivate }));

    const asPrivate = chatId === undefined ? sent.isPrivate : isPrivate;
    const { res, body } = await postRun({
      // The message above this one here: another tab can have opened another version.
      parentId: messages.at(-1)?.id,
      clientKey, chatId, content: sent.text, attachments: sent.files, model: chosenModel, isPrivate: asPrivate,
      ...(sent.isResearch && !asPrivate ? { mode: "research" } : {}),
    });
    sendsInFlight.current.delete(key);
    const isOnScreen = mine === view.current;

    if (!res?.ok || !body?.runId) {
      // After a refusal nothing is saved under this key; without a clear answer it may be. A 401 is decided before the
      // key is looked at, so it says nothing about an earlier try.
      const isUnclear = !res || res.status >= 500 || (res.status === 401 && clientKey === failed?.clientKey);
      if (isUnclear) failedSends.current[key] = { clientKey, draft: sent };
      else delete failedSends.current[key];
      updateDraft(key, (now) => giveBack(sent, now));
      if (isOnScreen) {
        setMessages((prev) => prev.filter((m) => m !== question));
        setSending(null);
      }
      if (res?.status === 409) {
        notify.info(BUSY_TEXT, 4000);
        if (isOnScreen && selectedChat) openChat(selectedChat);
      } else explainFailure(res, body);
      return;
    }

    delete failedSends.current[key];
    if (typeof body.remaining === "number") setRemaining(body.remaining);
    const sentTo: ChatType = chat ?? { id: body.chatId, title: body.title, isPrivate: sent.isPrivate, updatedAt: new Date().toISOString() };
    if (!chat) setChats((prev) => [sentTo, ...prev.filter((c) => c.id !== sentTo.id)]);
    if (isOnScreen) {
      mine.chatId = sentTo.id;
      rememberChat(sentTo.id);
      setSelectedChat(sentTo);
      if (!chat) {
        // What was typed meanwhile belongs to the chat this has become.
        const typed = draftsRef.current[key];
        updateDraft(key, () => EMPTY_DRAFT);
        updateDraft(String(sentTo.id), () => ({ ...typed, isPrivate: false }));
      }
      // A message sent again may be in the conversation already.
      setMessages((prev) => (prev.some((m) => m.id === body.questionId) ? prev.filter((m) => m !== question) : prev.map((m) => (m === question ? { ...m, id: body.questionId } : m))));
      setSending(null);
      setRunId(body.runId);
      replyStartedAt.current = Date.now();
    } else {
      if (view.current.chatId === sentTo.id) openChat(sentTo); // opened again before the send was answered
      // The next new chat is normal again, unless something private is waiting in its box or it is on screen now.
      const waiting = draftsRef.current[key];
      if (!chat && sent.isPrivate && view.current.chatId !== null && !waiting.text && waiting.files.length === 0) updateDraft(key, () => EMPTY_DRAFT);
    }
  }

  async function stopReply() {
    if (!runId || stoppingRun === runId || Date.now() - replyStartedAt.current < CHANGED_BUTTON_MS) return;
    setStoppingRun(runId);
    // The reply itself stops with its `end` event.
    const res = await signedInFetch(`/api/runs/${runId}/stop`, { method: "POST" }).catch(() => null);
    if (res?.ok || res?.status === 404) return;
    setStoppingRun(null);
    notify.error("Couldn't stop the reply. Please try again.", 3000);
  }

  async function deleteChat(chatId: number) {
    try {
      const res = await fetch(`/api/chat?chatId=${chatId}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Request failed");
    } catch {
      notify.error("Couldn't delete that chat. Please try again.", 3000);
      return;
    }
    setChats((prev) => prev.filter((c) => c.id !== chatId));
    if (view.current.chatId === chatId) openChat(null);
    notify.success("Chat deleted");
  }

  const closeDrawerOnMobile = () => {
    if (window.innerWidth < 768) setIsSidebarOpen(false);
  };

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-background text-foreground">
      <Toaster />

      <Sidebar
        chats={chats}
        loading={chatsLoading}
        selectedId={selectedChat?.id ?? null}
        open={isSidebarOpen}
        collapsed={isSidebarCollapsed}
        onNewChat={() => {
          openChat(null);
          router.refresh();
          closeDrawerOnMobile();
        }}
        onSelect={(chat) => {
          openChat(chat);
          closeDrawerOnMobile();
        }}
        onDelete={setPendingDelete}
        onChanged={(id, change) => setChats((prev) => prev.map((c) => (c.id === id ? { ...c, ...change } : c)))}
        onOpen={() => {
          setIsSidebarOpen(true);
          setIsSidebarCollapsed(false);
        }}
        onStop={stopReply}
        onClose={() => setIsSidebarOpen(false)}
        onCollapse={() => setIsSidebarCollapsed(true)}
        onOpenSettings={openSettings}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2 px-3 sm:px-4">
          <button
            type="button"
            onClick={() => {
              setIsSidebarOpen(true);
              setIsSidebarCollapsed(false);
            }}
            className={cn(iconButton, !isSidebarCollapsed && "md:hidden")}
            aria-label="Open sidebar"
          >
            <PanelLeft className="size-4" aria-hidden />
          </button>
          {/* The welcome screen carries the page's h1, so the title is plain text there. */}
          <p role={showWelcome ? undefined : "heading"} aria-level={showWelcome ? undefined : 1} className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {chat ? chat.title || (chatsLoading ? "" : "Untitled chat") : "New chat"}
          </p>
          {isPrivate && (
            <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-brand-soft px-2.5 py-1 text-xs font-medium text-brand">
              <Lock className="size-3" aria-hidden />
              Private
            </span>
          )}
          <ThemeToggle className="hidden sm:inline-flex" />
          <button
            type="button"
            onClick={() => setIsContextPanelOpen((prev) => !prev)}
            className={cn(iconButton, isContextPanelOpen && "bg-accent text-foreground")}
            aria-label={isContextPanelOpen ? "Close context panel" : "Open context panel"}
            aria-expanded={isContextPanelOpen}
          >
            <PanelRight className="size-4" aria-hidden />
          </button>
          <UserButton afterSignOutUrl="/" />
        </header>

        <main className="relative min-h-0 flex-1">
          {showWelcome ? (
            <EmptyState name={displayName} input={draft.text} onInputChange={setInput} onSubmit={handleSend} disabled={isReplying} extras={composerExtras} />
          ) : (
            <div className="flex h-full flex-col">
              <div
                ref={scrollRef}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  const left = el.scrollHeight - el.scrollTop - el.clientHeight;
                  stickToBottom.current = left < 160;
                  setIsAtEnd(left < 16);
                }}
                className="scrollbar-quiet flex-1 overflow-y-auto"
              >
                <div className={cn("mx-auto w-full max-w-3xl space-y-8 px-4 pt-6", preferences.companion ? "pb-24" : "pb-8")}>
                  {loading === "loading" ? (
                    <div className="space-y-8" aria-label="Loading conversation" role="status">
                      <div className="flex justify-end"><div className="h-10 w-2/5 animate-pulse rounded-2xl bg-muted" /></div>
                      <div className="space-y-2.5">
                        <div className="h-3.5 w-11/12 animate-pulse rounded bg-muted" />
                        <div className="h-3.5 w-4/5 animate-pulse rounded bg-muted" />
                        <div className="h-3.5 w-3/5 animate-pulse rounded bg-muted" />
                      </div>
                    </div>
                  ) : loading === "failed" ? (
                    <div className="py-10 text-center text-sm text-muted-foreground" role="alert">
                      <p>Couldn&apos;t load this conversation.</p>
                      <button type="button" onClick={() => openChat(selectedChat)} className="mt-2 rounded-lg border border-border-strong bg-card px-3 py-1.5 font-medium text-foreground transition-colors hover:bg-accent">
                        Try again
                      </button>
                    </div>
                  ) : (
                    visibleMessages.map((msg, i) => (
                      <MessageBubble
                        key={i}
                        message={msg}
                        index={i}
                        isListening={isListening === i}
                        onCopy={copyToClipboard}
                        onCopyCode={copyCodeToClipboard}
                        onSpeak={speak}
                        onExport={exportAsPDF}
                        canBranch={canBranch}
                        onRetry={(message) => latestActions.current.retry(message)}
                        onEdit={(message, text) => latestActions.current.edit(message, text)}
                        onShowBranch={(id) => latestActions.current.show(id)}
                        load={signedInFetch}
                        results={results}
                      />
                    ))
                  )}
                </div>
              </div>
              <div className="shrink-0 bg-gradient-to-t from-background from-70% to-transparent px-4 pt-2 pb-4">
                <div className="mx-auto w-full max-w-3xl">
                  {/* The first message of a chat is typed in another box, so the focus is carried over to this one. */}
                  <Composer value={draft.text} onChange={setInput} onSubmit={handleSend} disabled={isReplying || loading !== null || privacy === undefined} placeholder="Ask a follow-up…" extras={composerExtras} autoFocus={sending !== null} conversation={{ isAtEnd }} />
                  <p className="mt-2 text-center text-xs text-subtle-foreground">
                    {isPrivate ? "Deleted 24 hours after its last message. " : ""}
                    {remaining !== null && remaining <= FEW_REPLIES ? `${remaining} ${remaining === 1 ? "reply" : "replies"} left today. ` : ""}
                    Luno can make mistakes. Check important information.
                  </p>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      <ContextPanel open={isContextPanelOpen} chat={chat} messages={messages} onClose={() => setIsContextPanelOpen(false)} load={signedInFetch} onRestart={canBranch ? branchActions.restart : undefined} />

      <SettingsDialog open={isSettingsOpen} preferences={preferences} onClose={() => setIsSettingsOpen(false)} onSave={savePreferences} onDeleteAccount={deleteAccount} />

      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete this chat?"
        description={`“${pendingDelete?.title || "Untitled chat"}” and its messages will be permanently removed.`}
        confirmLabel="Delete"
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (pendingDelete) deleteChat(pendingDelete.id);
          setPendingDelete(null);
        }}
      />
    </div>
  );
}
