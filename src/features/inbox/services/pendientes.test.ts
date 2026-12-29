import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildReport,
  localTime,
  unansweredTail,
  type Thread,
  type ThreadMessage,
} from "./pendientes.ts";

const NOW = new Date("2026-05-20T18:00:00Z");
const OPTIONS = {
  now: NOW,
  since: new Date("2026-05-13T18:00:00Z"),
  timeZone: "America/Mexico_City",
};

const minutesAgo = (minutes: number) =>
  new Date(NOW.getTime() - minutes * 60_000).toISOString();

function msg(
  direction: "in" | "out",
  minutes: number,
  body: string | null = "hola",
  extra: Partial<ThreadMessage> = {},
): ThreadMessage {
  return {
    direction,
    type: "text",
    body,
    status: direction === "out" ? "sent" : "delivered",
    created_at: minutesAgo(minutes),
    ...extra,
  };
}

const thread = (messages: ThreadMessage[], aiEnabled = false, id = "c1"): Thread => ({
  id,
  aiEnabled,
  messages,
});

const texts = (messages: ThreadMessage[]) => messages.map((m) => m.body);

test("the tail stops at the last reply that went out, oldest first", () => {
  const tail = unansweredTail([
    msg("in", 1, "¿y el sábado?"),
    msg("in", 2, "¿a qué hora?"),
    msg("out", 3, "¡Hola!"),
    msg("in", 4, "hola"),
  ]);
  assert.deepEqual(texts(tail), ["¿a qué hora?", "¿y el sábado?"]);
});

test("internal notes and failed sends do not answer anybody", () => {
  const tail = unansweredTail([
    msg("out", 1, "No se envió esta respuesta", { type: "system" }),
    msg("out", 2, "Sí, a las 8", { status: "failed" }),
    msg("in", 3, "¿hay lugar?"),
    msg("out", 4, "¡Hola!"),
  ]);
  assert.deepEqual(texts(tail), ["¿hay lugar?"]);
});

test("reactions and stickers alone are not pending", () => {
  const report = buildReport(
    [
      thread([msg("in", 60, "[Reacción: ❤️]"), msg("out", 70)], false, "a"),
      thread([msg("in", 60, "[Multimedia]", { type: "sticker" })], false, "b"),
      thread([msg("in", 60, "[Reacción retirada]")], true, "c"),
    ],
    OPTIONS,
  );
  assert.deepEqual(report, { para_responder: [], ia_sin_contestar: [] });
});

test("a reaction after a question keeps the question pending", () => {
  const report = buildReport(
    [thread([msg("in", 30, "[Reacción: 👍]"), msg("in", 40, "¿cuánto sale?")])],
    OPTIONS,
  );
  assert.deepEqual(report.para_responder[0].mensajes, [
    { tipo: "text", texto: "¿cuánto sale?" },
  ]);
});

test("a chat whose last message is older than the window is left out", () => {
  const eightDays = 8 * 24 * 60;
  const report = buildReport([thread([msg("in", eightDays)])], OPTIONS);
  assert.deepEqual(report.para_responder, []);
});

test("with the assistant off a chat is pending at once", () => {
  const report = buildReport([thread([msg("in", 1)])], OPTIONS);
  assert.equal(report.para_responder.length, 1);
});

test("with the assistant on it is reported only after 30 minutes", () => {
  const report = buildReport(
    [
      thread([msg("in", 29)], true, "reciente"),
      thread([msg("in", 31)], true, "demorado"),
      // Wrote again five minutes ago, waiting since 45.
      thread([msg("in", 5), msg("in", 45)], true, "insiste"),
    ],
    OPTIONS,
  );
  assert.deepEqual(
    report.ia_sin_contestar.map((c) => c.id),
    ["insiste", "demorado"],
  );
  assert.deepEqual(report.para_responder, []);
});

test("long chats are clipped and say how much was left out", () => {
  const messages = [msg("in", 1, "x".repeat(400))];
  for (let i = 2; i <= 7; i++) messages.push(msg("in", i, `m${i}`));
  const [chat] = buildReport([thread(messages)], OPTIONS).para_responder;
  assert.equal(chat.mensajes.length, 5);
  assert.equal(chat.omitidos, 2);
  assert.equal(chat.mensajes.at(-1)?.texto, `${"x".repeat(300)}…`);
});

test("a message without text is named by its type", () => {
  const [chat] = buildReport(
    [thread([msg("in", 1, null, { type: "audio" })])],
    OPTIONS,
  ).para_responder;
  assert.deepEqual(chat.mensajes, [{ tipo: "audio", texto: "[audio]" }]);
});

test("times are written in the requested zone", () => {
  assert.equal(
    localTime(new Date("2026-05-20T03:05:00Z"), "America/Mexico_City"),
    "2026-05-19 21:05",
  );
  assert.equal(localTime(new Date("2026-05-20T00:00:00Z"), "UTC"), "2026-05-20 00:00");
});
