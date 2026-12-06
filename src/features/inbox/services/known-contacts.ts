/**
 * known-contacts.ts — the names the business already has for a phone number.
 *
 * `known_contacts` is loaded in bulk from outside the app (the enrolment sheet,
 * the owner's address book). When the person writing is in it, the agent does
 * not ask or confirm their name.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { phoneKey } from "./phone";

/**
 * The name the business has for this number, or null when it is a stranger.
 * Never throws: the lookup is optional context, so on any failure the agent
 * simply falls back to asking the name, as it always did.
 */
export async function findKnownName(
  supabase: SupabaseClient,
  workspaceId: string,
  phone: string,
  defaultCountryCode?: string,
): Promise<string | null> {
  try {
    const { data, error } = await supabase
      .from("known_contacts")
      .select("name")
      .eq("workspace_id", workspaceId)
      .eq("phone_key", phoneKey(phone, defaultCountryCode))
      .maybeSingle();
    if (error) {
      console.warn("[known-contacts] lookup failed, asking the name:", {
        workspaceId,
        error: error.message,
      });
      return null;
    }
    const name = (data as { name?: unknown } | null)?.name;
    return typeof name === "string" && name.trim() ? name : null;
  } catch (err) {
    console.warn("[known-contacts] lookup threw, asking the name:", {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}
