import { createClient } from "@supabase/supabase-js";

/**
 * Service-role client. Only ever imported from route handlers — the key is not
 * NEXT_PUBLIC_ prefixed, so a client component importing this fails the build.
 */
export function serverClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env.local",
    );
  }
  return createClient(url, key, {
    auth: { persistSession: false },
    global: { fetch: describedFetch(url) },
  });
}

/**
 * Network failures reach supabase-js as a bare "TypeError: fetch failed",
 * which is what the page would then show. Naming the host and the underlying
 * cause (DNS failure, refused connection, timeout) makes the message
 * diagnosable from the interface alone.
 */
function describedFetch(url: string): typeof fetch {
  const host = new URL(url).host;
  return async (input, init) => {
    try {
      return await fetch(input, init);
    } catch (err) {
      const cause = (err as { cause?: { code?: string; message?: string } })?.cause;
      const detail = cause?.code ?? cause?.message ?? (err instanceof Error ? err.message : String(err));
      throw new Error(`Could not reach Supabase at ${host} (${detail}).`);
    }
  };
}
