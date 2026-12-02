// Uso de cada conta: Pessoal ou Empresa (sem dependências: testável e usável no navegador).
//
// accounts.usage guarda a escolha do usuário; NULL = automático pelo nome do banco.
// O Score Prycci do plano Pro usa só as contas Pessoais. A visão Empresa fica para o plano Business.

export type AccountUsage = "pessoal" | "empresa";

// Bancos com "Empresas", "PJ" ou "Business" no nome → Empresa. Mesma regra em SQL: USAGE_REGEX_SQL.
const EMPRESA_RE = /empresas|\bpj\b|business/i;
export const USAGE_REGEX_SQL = "(empresas|\\mpj\\M|business)";

export function defaultUsage(institutionName: string | null | undefined): AccountUsage {
  return institutionName && EMPRESA_RE.test(institutionName) ? "empresa" : "pessoal";
}

export function effectiveUsage(stored: string | null | undefined, institutionName: string | null | undefined): AccountUsage {
  return stored === "pessoal" || stored === "empresa" ? stored : defaultUsage(institutionName);
}

export const USAGE_LABEL: Record<AccountUsage, string> = { pessoal: "Pessoal", empresa: "Empresa" };
