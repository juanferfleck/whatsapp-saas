/**
 * pendientes.ts — which chats are waiting for an answer.
 *
 * Pure module (no `@/`, no Supabase) so it runs under `node --test`.
 */

/** How long the assistant gets before an unanswered chat is reported. */
export const AI_GRACE_MINUTES = 30;
/** Newest unanswered messages returned per chat. */
export const MAX_MESSAGES = 5;
/** Characters returned per message. */
export const MAX_TEXT = 300;

export interface ThreadMessage {
  direction: "in" | "out";
  type: string;
  body: string | null;
  status: string | null;
  created_at: string;
}

export interface Thread {
  id: string;
  aiEnabled: boolean;
  /** Newest first, as the query returns them. */
  messages: ThreadMessage[];
}

export interface PendingChat {
  id: string;
  /** When the newest unanswered message arrived, in the requested zone. */
  hora: string;
  mensajes: { tipo: string; texto: string }[];
  /** Older unanswered messages left out. */
  omitidos: number;
}

export interface PendingReport {
  /** The assistant is off: a person has to answer. */
  para_responder: PendingChat[];
  /** The assistant is on and has not answered in time. */
  ia_sin_contestar: PendingChat[];
}

/** The inbound messages at the end of a thread, oldest first. */
export function unansweredTail(newestFirst: ThreadMessage[]): ThreadMessage[] {
  const tail: ThreadMessage[] = [];
  for (const message of newestFirst) {
    // Internal notes never reach WhatsApp and a failed send never arrived:
    // neither one answers anybody.
    if (message.type === "system") continue;
    if (message.direction === "out") {
      if (message.status === "failed") continue;
      break;
    }
    tail.push(message);
  }
  return tail.reverse();
}

/** A reaction or a sticker asks nothing. */
export function asksSomething(message: ThreadMessage): boolean {
  if (message.type === "sticker") return false;
  return !/^\[Reacción(:| retirada\])/.test(message.body ?? "");
}

/** `AAAA-MM-DD HH:MM` in the given IANA time zone. */
export function localTime(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`;
}

function clip(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

export function buildReport(
  threads: Thread[],
  options: { now: Date; since: Date; timeZone: string },
): PendingReport {
  const found: { aiEnabled: boolean; at: number; chat: PendingChat }[] = [];

  for (const thread of threads) {
    const waiting = unansweredTail(thread.messages).filter(asksSomething);
    if (waiting.length === 0) continue;

    const first = Date.parse(waiting[0].created_at);
    const last = Date.parse(waiting[waiting.length - 1].created_at);
    if (last < options.since.getTime()) continue;
    // Counted from the first unanswered message: writing again must not
    // restart the clock.
    if (thread.aiEnabled && options.now.getTime() - first < AI_GRACE_MINUTES * 60_000) {
      continue;
    }

    const shown = waiting.slice(-MAX_MESSAGES);
    found.push({
      aiEnabled: thread.aiEnabled,
      at: last,
      chat: {
        id: thread.id,
        hora: localTime(new Date(last), options.timeZone),
        mensajes: shown.map((m) => ({
          tipo: m.type,
          texto: clip(m.body ?? `[${m.type}]`),
        })),
        omitidos: waiting.length - shown.length,
      },
    });
  }

  found.sort((a, b) => b.at - a.at);
  return {
    para_responder: found.filter((f) => !f.aiEnabled).map((f) => f.chat),
    ia_sin_contestar: found.filter((f) => f.aiEnabled).map((f) => f.chat),
  };
}
