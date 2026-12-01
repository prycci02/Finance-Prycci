// Leitura dos erros da API da Pluggy (sem dependências: testável com node --test).
//
// O SDK devolve o corpo da resposta como erro: { code: 400, message: "...", codeDescription: "ITEM_IS_ALREADY_UPDATING" }.
// Falhas de rede chegam como Error comum.

export interface PluggyErrorInfo {
  status: number | null;   // HTTP (ex.: 400, 404)
  code: string | null;     // código textual (ex.: ITEM_IS_ALREADY_UPDATING)
  message: string;
}

export function pluggyErrorInfo(err: unknown): PluggyErrorInfo {
  if (err instanceof Error) return { status: null, code: null, message: err.message };
  if (err && typeof err === "object") {
    const e = err as { code?: unknown; status?: unknown; codeDescription?: unknown; message?: unknown };
    const status = Number(e.status ?? e.code);
    const code = typeof e.codeDescription === "string" ? e.codeDescription
      : typeof e.code === "string" && isNaN(Number(e.code)) ? e.code : null;
    return {
      status: Number.isFinite(status) && status > 0 ? status : null,
      code,
      message: typeof e.message === "string" ? e.message : JSON.stringify(err).slice(0, 300),
    };
  }
  return { status: null, code: null, message: String(err) };
}

// "Já existe uma atualização em andamento para este banco" — não é erro de verdade:
// a sincronização já está rodando; basta acompanhar o item existente.
// A API responde (testado em 01/12/2026): 400 { codeDescription: "ITEM_ALREADY_UPDATING",
// message: "An update is already in progress, wait until the last execution ends" };
// o widget de conexão mostra ITEM_IS_ALREADY_UPDATING. Aceitamos as duas formas.
const ALREADY_UPDATING_CODES = new Set(["ITEM_ALREADY_UPDATING", "ITEM_IS_ALREADY_UPDATING"]);

export function isAlreadyUpdatingError(err: unknown): boolean {
  const { code, message } = pluggyErrorInfo(err);
  if (code && ALREADY_UPDATING_CODES.has(code)) return true;
  return /ITEM_(IS_)?ALREADY_UPDATING|already (being )?updat|update is already in progress/i.test(message);
}
