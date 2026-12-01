import crypto from "crypto";

// Assinatura dos avisos (webhooks) da Pluggy.
// Cabeçalho: X-Pluggy-Signature: t=<timestamp>,v1=<HMAC-SHA256 hex de "<t>.<corpo bruto>">
// com a chave PLUGGY_SIGNING_SECRET. Avisos com timestamp fora da janela são recusados
// (impede reenviar um aviso antigo capturado).

export const SIGNATURE_TOLERANCE_SECONDS = 300;

export type SignatureCheck =
  | { ok: true }
  | { ok: false; reason: "sem_cabecalho" | "formato_invalido" | "timestamp_antigo" | "assinatura_invalida" | "sem_chave" };

export function parseSignatureHeader(header: string): { t: string; v1: string[] } | null {
  let t: string | null = null;
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === "t") t = v;
    else if (k === "v1" && v) v1.push(v);
  }
  if (!t || !/^\d+$/.test(t) || v1.length === 0) return null;
  return { t, v1 };
}

export function signPayload(secret: string, t: string, rawBody: string): string {
  return crypto.createHmac("sha256", secret).update(`${t}.${rawBody}`, "utf8").digest("hex");
}

export function verifyPluggySignature(
  header: string | null | undefined,
  rawBody: string,
  secret: string | null | undefined,
  nowMs: number = Date.now(),
  toleranceSeconds: number = SIGNATURE_TOLERANCE_SECONDS,
): SignatureCheck {
  const key = (secret || "").trim();
  if (!key) return { ok: false, reason: "sem_chave" };
  if (!header) return { ok: false, reason: "sem_cabecalho" };
  const parsed = parseSignatureHeader(header);
  if (!parsed) return { ok: false, reason: "formato_invalido" };

  // Timestamp em segundos (aceita milissegundos, se vier assim)
  let tSec = Number(parsed.t);
  if (tSec > 1e12) tSec = Math.floor(tSec / 1000);
  if (Math.abs(nowMs / 1000 - tSec) > toleranceSeconds) return { ok: false, reason: "timestamp_antigo" };

  const expected = Buffer.from(signPayload(key, parsed.t, rawBody), "hex");
  const match = parsed.v1.some((sig) => {
    if (!/^[0-9a-f]+$/i.test(sig)) return false;
    const got = Buffer.from(sig, "hex");
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  });
  return match ? { ok: true } : { ok: false, reason: "assinatura_invalida" };
}
