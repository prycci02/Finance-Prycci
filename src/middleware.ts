import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getBearerToken, verifySupabaseToken } from "@/lib/supabase/verify-token";

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Só interceptar API routes — páginas são protegidas client-side pelo AuthSessionProvider
  if (!pathname.startsWith("/api/")) {
    return NextResponse.next();
  }

  // Exceções: chamadas de fora do app, sem login de usuário. Cada rota valida o próprio segredo:
  // - /api/billing/webhook  → assinatura x-signature do Mercado Pago
  // - /api/pluggy/webhook   → cabeçalho x-prycci-webhook-secret (PLUGGY_WEBHOOK_SECRET)
  // - /api/cron/sync-banks  → Authorization: Bearer CRON_SECRET (Vercel Cron)
  if (
    pathname === "/api/billing/webhook" ||
    pathname === "/api/pluggy/webhook" ||
    pathname === "/api/cron/sync-banks"
  ) {
    return NextResponse.next();
  }

  // Todas as outras API routes exigem um token válido, verificado pelo Supabase
  const token = getBearerToken(request);
  if (!token) {
    return NextResponse.json({ error: "Não autorizado — token ausente" }, { status: 401 });
  }

  const userId = await verifySupabaseToken(token);
  if (!userId) {
    return NextResponse.json({ error: "Token inválido ou expirado" }, { status: 401 });
  }

  // Sobrescreve qualquer x-user-id enviado pelo cliente
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-user-id", userId);
  return NextResponse.next({ request: { headers: requestHeaders } });
}

export const config = {
  matcher: ["/api/:path*"],
};
