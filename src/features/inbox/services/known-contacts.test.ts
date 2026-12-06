import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { findKnownName } from "./known-contacts";

/** A client whose known_contacts query resolves to `result`; records the filters. */
function fakeClient(
  result: { data: unknown; error: { message: string } | null } | "throw",
) {
  const calls: { table?: string; filters: [string, unknown][] } = { filters: [] };
  const chain = {
    select() {
      return chain;
    },
    eq(column: string, value: unknown) {
      calls.filters.push([column, value]);
      return chain;
    },
    async maybeSingle() {
      if (result === "throw") throw new Error("network down");
      return result;
    },
  };
  const client = {
    from(table: string) {
      calls.table = table;
      return chain;
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}

test("finds the name by workspace and by the phone key, whatever the number's format", async () => {
  const { client, calls } = fakeClient({ data: { name: "Ana Pérez" }, error: null });
  // WhatsApp writes an Argentine mobile with the 9: the key drops it.
  const name = await findKnownName(client, "ws-1", "+5493764123456", "54");

  assert.equal(name, "Ana Pérez");
  assert.equal(calls.table, "known_contacts");
  assert.deepEqual(calls.filters, [
    ["workspace_id", "ws-1"],
    ["phone_key", "543764123456"],
  ]);
});

test("the same line written without the 9 looks up the same key", async () => {
  const { client, calls } = fakeClient({ data: null, error: null });
  await findKnownName(client, "ws-1", "+543764123456", "54");
  assert.deepEqual(calls.filters[1], ["phone_key", "543764123456"]);
});

test("a stranger, an empty name, an error and a thrown error all mean: ask the name", async () => {
  for (const result of [
    { data: null, error: null },
    { data: { name: "   " }, error: null },
    { data: null, error: { message: "relation does not exist" } },
    "throw" as const,
  ]) {
    const { client } = fakeClient(result);
    assert.equal(await findKnownName(client, "ws-1", "+5493764123456", "54"), null);
  }
});
