import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";

type Call = { table: string; method: string; args: unknown[] };

const calls: Call[] = [];
let rows: Record<string, unknown[]> = {};
let failing: string | null = null;

// Only the read methods exist: an insert, update, delete, upsert or rpc from
// the route would throw.
const fakeSupabase = {
  from(table: string) {
    const filters: [string, unknown][] = [];
    const chain: any = {
      then(resolve: (value: unknown) => void) {
        if (failing === table) {
          resolve({ data: null, error: { message: "boom" } });
          return;
        }
        const conversation = filters.find(([column]) => column === "conversation_id");
        const data = (rows[table] ?? []).filter(
          (row: any) => !conversation || row.conversation_id === conversation[1],
        );
        resolve({ data, error: null });
      },
    };
    for (const method of ["select", "eq", "in", "gte", "order", "limit"]) {
      chain[method] = (...args: unknown[]) => {
        calls.push({ table, method, args });
        if (method === "eq") filters.push([args[0] as string, args[1]]);
        return chain;
      };
    }
    return chain;
  },
};
mock.module("@supabase/supabase-js", {
  exports: { createClient: () => fakeSupabase },
});

const { GET } = await import("./route.ts");

const URL_BASE = "http://localhost/api/pendientes";
const AUTH = { authorization: "Bearer clave-de-prueba" };
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

const get = (query = "", headers: Record<string, string> = AUTH) =>
  GET(new Request(`${URL_BASE}${query}`, { headers }));

const incoming = (conversation_id: string, body: string) => ({
  conversation_id,
  direction: "in",
  type: "text",
  body,
  status: "delivered",
  created_at: hoursAgo(2),
});

beforeEach(() => {
  process.env.PENDIENTES_SECRET = "clave-de-prueba";
  process.env.PENDIENTES_WORKSPACE_ID = "ws_1";
  calls.length = 0;
  failing = null;
  rows = {
    conversations: [
      { id: "c1", ai_enabled: false, contacts: { name: "Perfil Uno", phone: "+520000000001" } },
      { id: "c2", ai_enabled: true, contacts: { name: null, phone: "+520000000002" } },
    ],
    messages: [incoming("c1", "¿hay lugar?"), incoming("c2", "buenas")],
    known_contacts: [{ phone_key: "520000000001", name: "Nombre Agendado" }],
  };
});

test("rejects a missing or wrong key without touching the database", async () => {
  for (const headers of [{}, { authorization: "Bearer otra" }, { authorization: "clave-de-prueba" }]) {
    assert.equal((await get("", headers as Record<string, string>)).status, 401);
  }
  assert.equal((await get("?key=clave-de-prueba", {})).status, 401);
  assert.equal(calls.length, 0);
});

test("rejects everything when no key is configured", async () => {
  delete process.env.PENDIENTES_SECRET;
  assert.equal((await get()).status, 401);
  assert.equal((await get("", { authorization: "Bearer undefined" })).status, 401);
});

test("answers 503 without a workspace and 400 on an unknown zone", async () => {
  assert.equal((await get("?tz=Marte/Olimpo")).status, 400);
  delete process.env.PENDIENTES_WORKSPACE_ID;
  assert.equal((await get()).status, 503);
  assert.equal(calls.length, 0);
});

test("returns the two lists with names and no phones or ids", async () => {
  const response = await get("?tz=America/Mexico_City");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json();
  assert.equal(body.zona, "America/Mexico_City");
  assert.equal(body.dias, 7);
  assert.equal(body.lista_incompleta, false);
  assert.deepEqual(Object.keys(body.para_responder[0]).sort(), [
    "hora",
    "mensajes",
    "nombre",
    "omitidos",
  ]);
  assert.equal(body.para_responder[0].nombre, "Nombre Agendado");
  assert.equal(body.ia_sin_contestar[0].nombre, "número terminado en 0002");
  assert.doesNotMatch(JSON.stringify(body), /520000000|"c1"|"c2"/);
});

test("every query is limited to the configured workspace", async () => {
  await get();
  const queries = calls.filter((c) => c.method === "select").length;
  const scoped = calls.filter(
    (c) => c.method === "eq" && c.args[0] === "workspace_id" && c.args[1] === "ws_1",
  ).length;
  assert.equal(queries, 4);
  assert.equal(scoped, queries);
});

test("caps the number of days", async () => {
  assert.equal((await (await get("?dias=365")).json()).dias, 30);
  assert.equal((await (await get("?dias=abc")).json()).dias, 7);
});

test("a failed read is an error, never an empty list", async () => {
  for (const table of ["conversations", "messages"]) {
    failing = table;
    const response = await get();
    assert.equal(response.status, 500, table);
    assert.equal((await response.json()).para_responder, undefined);
  }
});

test("a failed name lookup still returns the list", async () => {
  failing = "known_contacts";
  const body = await (await get()).json();
  assert.equal(body.para_responder[0].nombre, "Perfil Uno");
});
