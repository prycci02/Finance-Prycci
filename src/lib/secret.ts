import crypto from "crypto";

// Compara um segredo recebido com o esperado sem vazar informação pelo tempo de resposta.
// Segredo esperado vazio/ausente → sempre falso (rota fica fechada até configurar).
export function secretMatches(received: string | null | undefined, expected: string | undefined): boolean {
  const exp = (expected || "").trim();
  if (!exp || !received) return false;
  const a = crypto.createHash("sha256").update(received).digest();
  const b = crypto.createHash("sha256").update(exp).digest();
  return crypto.timingSafeEqual(a, b);
}
