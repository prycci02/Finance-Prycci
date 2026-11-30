import { NextResponse } from "next/server";
import { getBearerToken, verifySupabaseToken } from "@/lib/supabase/verify-token";

// Helper para API routes: verifica o token do header Authorization no Supabase
// e devolve o user_id. Não confia em nenhum header vindo do cliente (ex.: x-user-id).
export async function requireAuth(request: Request): Promise<{ userId: string } | NextResponse> {
  const token = getBearerToken(request);
  if (!token) {
    return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  }

  const userId = await verifySupabaseToken(token);
  if (!userId) {
    return NextResponse.json({ error: "Token inválido ou expirado" }, { status: 401 });
  }

  return { userId };
}
