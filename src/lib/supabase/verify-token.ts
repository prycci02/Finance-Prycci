// Verifica um access token (JWT) do Supabase perguntando ao próprio Supabase Auth.
// Diferente de apenas decodificar o JWT, isso valida a assinatura, a expiração
// e se a sessão ainda existe. Usa fetch puro para funcionar tanto no middleware
// (Edge runtime) quanto nas API routes (Node).

const CACHE_TTL_MS = 60_000; // reaproveita uma verificação por até 60s
const CACHE_MAX = 500;
const cache = new Map<string, { userId: string; until: number }>();

export async function verifySupabaseToken(token: string): Promise<string | null> {
  if (!token) return null;

  const now = Date.now();
  const hit = cache.get(token);
  if (hit && hit.until > now) return hit.userId;
  if (hit) cache.delete(token);

  const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
  const anonKey = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "").trim();
  if (!supabaseUrl || !anonKey) {
    console.error("[auth] NEXT_PUBLIC_SUPABASE_URL ou NEXT_PUBLIC_SUPABASE_ANON_KEY ausentes");
    return null;
  }

  try {
    const res = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${token}`, apikey: anonKey },
      cache: "no-store",
    });
    if (!res.ok) return null;

    const user = (await res.json()) as { id?: string };
    if (!user?.id) return null;

    // Não guardar no cache além da expiração do próprio token
    let until = now + CACHE_TTL_MS;
    try {
      const exp = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).exp;
      if (typeof exp === "number") until = Math.min(until, exp * 1000);
    } catch {
      // token já foi validado pelo Supabase; só não conseguimos ler o exp
    }

    if (cache.size >= CACHE_MAX) cache.clear();
    cache.set(token, { userId: user.id, until });
    return user.id;
  } catch (e) {
    console.error("[auth] Falha ao verificar token no Supabase:", e);
    return null;
  }
}

export function getBearerToken(request: Request): string | null {
  const authHeader = request.headers.get("Authorization");
  return authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() || null : null;
}
