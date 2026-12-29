import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { phoneKey } from "@/features/inbox/services/phone";
import {
  buildReport,
  localTime,
  type PendingChat,
  type Thread,
  type ThreadMessage,
} from "@/features/inbox/services/pendientes";

// ──────────────────────────────────────────────────────────────────────────────
// Read-only list of the WhatsApp chats waiting for an answer, for an external
// daily summary. It only runs SELECTs, only on the columns it needs, for the
// one workspace in PENDIENTES_WORKSPACE_ID, and returns no phone numbers or ids.
//
// It authenticates with its own key, only as
// `Authorization: Bearer ${PENDIENTES_SECRET}` — never in the URL, so it does
// not end up in logs.
//
// GET /api/pendientes?tz=<IANA zone>&dias=<1..30>
//
// Any failed read answers 500: a partial list must never look like "nothing is
// pending".
// ──────────────────────────────────────────────────────────────────────────────

export const dynamic = "force-dynamic";

const DEFAULT_DAYS = 7;
const MAX_DAYS = 30;
const MAX_CHATS = 200;
const MESSAGES_PER_CHAT = 30;

interface ConversationRow {
  id: string;
  ai_enabled: boolean;
  contacts: { name: string | null; phone: string } | null;
}

function isAuthorized(header: string | null): boolean {
  const secret = process.env.PENDIENTES_SECRET;
  // Fail closed: a missing secret must never turn into `Bearer undefined`.
  if (!secret || !header) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const provided = Buffer.from(header);
  if (expected.length !== provided.length) return false;
  return timingSafeEqual(expected, provided);
}

function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

function fail(error: string, status: number): NextResponse {
  return NextResponse.json({ error }, { status });
}

export async function GET(request: Request): Promise<NextResponse> {
  if (!isAuthorized(request.headers.get("authorization"))) {
    return fail("No autorizado", 401);
  }

  const workspaceId = process.env.PENDIENTES_WORKSPACE_ID;
  if (!workspaceId) return fail("Falta PENDIENTES_WORKSPACE_ID", 503);

  const params = new URL(request.url).searchParams;
  const timeZone = params.get("tz") || "UTC";
  if (!isTimeZone(timeZone)) return fail("Zona horaria inválida", 400);
  const requested = Number(params.get("dias"));
  const days =
    Number.isInteger(requested) && requested > 0
      ? Math.min(requested, MAX_DAYS)
      : DEFAULT_DAYS;

  const now = new Date();
  const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );

  const { data: conversationRows, error: conversationsError } = await supabase
    .from("conversations")
    .select("id, ai_enabled, contacts!inner(name, phone)")
    .eq("workspace_id", workspaceId)
    .eq("channel", "whatsapp")
    .gte("last_message_at", since.toISOString())
    .order("last_message_at", { ascending: false })
    .limit(MAX_CHATS);
  if (conversationsError) {
    console.error("[pendientes] conversations:", conversationsError.message);
    return fail("No se pudieron leer las conversaciones", 500);
  }
  const conversations = (conversationRows ?? []) as unknown as ConversationRow[];

  const results = await Promise.all(
    conversations.map((conversation) =>
      supabase
        .from("messages")
        .select("direction, type, body, status, created_at")
        .eq("workspace_id", workspaceId)
        .eq("conversation_id", conversation.id)
        .order("created_at", { ascending: false })
        .limit(MESSAGES_PER_CHAT),
    ),
  );
  const failed = results.find((result) => result.error);
  if (failed?.error) {
    console.error("[pendientes] messages:", failed.error.message);
    return fail("No se pudieron leer los mensajes", 500);
  }

  const threads: Thread[] = conversations.map((conversation, index) => ({
    id: conversation.id,
    aiEnabled: conversation.ai_enabled,
    messages: (results[index].data ?? []) as ThreadMessage[],
  }));
  const report = buildReport(threads, { now, since, timeZone });

  // Names only for the chats that are going to be returned. The business's own
  // address book wins over the WhatsApp profile name; it is cosmetic, so a
  // failed lookup falls back instead of failing the list.
  const contactById = new Map(conversations.map((c) => [c.id, c.contacts]));
  const pending = [...report.para_responder, ...report.ia_sin_contestar];
  const keys = pending.flatMap((chat) => {
    const phone = contactById.get(chat.id)?.phone;
    return phone ? [phoneKey(phone)] : [];
  });
  const knownNames = new Map<string, string>();
  if (keys.length > 0) {
    const { data, error } = await supabase
      .from("known_contacts")
      .select("phone_key, name")
      .eq("workspace_id", workspaceId)
      .in("phone_key", keys);
    if (error) console.warn("[pendientes] known_contacts:", error.message);
    for (const row of (data ?? []) as { phone_key: string; name: string }[]) {
      knownNames.set(row.phone_key, row.name);
    }
  }

  const named = ({ id, ...chat }: PendingChat) => {
    const contact = contactById.get(id);
    const phone = contact?.phone ?? "";
    const nombre =
      knownNames.get(phoneKey(phone))?.trim() ||
      contact?.name?.trim() ||
      `número terminado en ${phone.slice(-4)}`;
    return { nombre, ...chat };
  };

  return NextResponse.json(
    {
      ahora: localTime(now, timeZone),
      zona: timeZone,
      dias: days,
      // More chats moved in the window than the endpoint reads.
      lista_incompleta: conversations.length === MAX_CHATS,
      para_responder: report.para_responder.map(named),
      ia_sin_contestar: report.ia_sin_contestar.map(named),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
