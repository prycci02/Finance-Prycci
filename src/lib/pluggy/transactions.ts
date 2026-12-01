// Regras de gravação das transações vindas da Pluggy (sem dependências: testável).

// Convenção do app (igual aos extratos importados): saída NEGATIVA, entrada POSITIVA.
// A Pluggy inverte o sinal nos cartões de crédito (compra = valor positivo), mas o campo
// `type` é sempre coerente: DEBIT = saída, CREDIT = entrada (conferido conta a conta em 01/12/2026).
// Sem essa normalização, compras no cartão eram somadas como RECEITA.
export function normalizeAmount(amount: number, type: string | null | undefined): number {
  const abs = Math.abs(Number(amount) || 0);
  if (type === "DEBIT") return -abs;
  if (type === "CREDIT") return abs;
  return Number(amount) || 0; // sem type: mantém o sinal original
}

// Data da transação no fuso do Brasil. A Pluggy manda data + hora em UTC
// (ex.: 2026-11-15T01:30:00Z = 14/11 às 22h30 em Brasília); cortar em UTC jogava
// compras da noite para o dia seguinte.
const BR_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" });

export function toBrazilDate(date: Date | string): string {
  if (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const d = typeof date === "string" ? new Date(date) : date;
  if (isNaN(d.getTime())) throw new Error(`Data inválida: ${String(date)}`);
  return BR_DATE.format(d); // en-CA → AAAA-MM-DD
}

// Desde quando buscar transações: 90 dias na primeira vez, 30 dias depois
// (cobre lançamentos que o banco publica com atraso).
export function transactionsFrom(lastSyncedAt: Date | string | null | undefined, now: Date = new Date()): string {
  const days = lastSyncedAt ? 30 : 90;
  return toBrazilDate(new Date(now.getTime() - days * 86_400_000));
}
