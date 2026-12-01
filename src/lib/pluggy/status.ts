import type { Item } from "pluggy-sdk";

// Traduz o estado de um item da Pluggy em algo que o app entende:
// "está ok", "está atualizando" ou "o usuário precisa reconectar".

export interface ItemAssessment {
  status: string;            // status bruto da Pluggy (UPDATED, LOGIN_ERROR, ...)
  needsReconnect: boolean;   // só o usuário resolve (refazer login / renovar consentimento)
  reason: string | null;     // código do problema, se houver
  message: string | null;    // explicação em português para a tela
}

// Erros que só se resolvem com o usuário refazendo a conexão
const RECONNECT_CODES = new Set([
  "INVALID_CREDENTIALS",
  "INVALID_CREDENTIALS_MFA",
  "ACCOUNT_LOCKED",
  "ACCOUNT_CREDENTIALS_RESET",
  "ACCOUNT_NEEDS_ACTION",
  "USER_AUTHORIZATION_PENDING",
  "USER_AUTHORIZATION_NOT_GRANTED",
  "USER_INPUT_TIMEOUT",
  "CONSENT_EXPIRED",
  "CONSENT_REVOKED",
]);

const MESSAGES: Record<string, string> = {
  INVALID_CREDENTIALS: "A senha do banco mudou ou não é mais válida.",
  INVALID_CREDENTIALS_MFA: "O código de verificação do banco não foi aceito.",
  ACCOUNT_LOCKED: "O banco bloqueou o acesso. Desbloqueie no app do banco e reconecte.",
  ACCOUNT_CREDENTIALS_RESET: "O banco pediu para redefinir a senha.",
  ACCOUNT_NEEDS_ACTION: "O banco está pedindo uma ação sua (ex.: aceitar termos).",
  USER_AUTHORIZATION_PENDING: "Falta autorizar o acesso no app do banco.",
  USER_AUTHORIZATION_NOT_GRANTED: "O acesso não foi autorizado no banco.",
  USER_INPUT_TIMEOUT: "A conexão expirou esperando sua confirmação.",
  CONSENT_EXPIRED: "A autorização do Open Finance venceu. Renove para continuar recebendo dados.",
  CONSENT_REVOKED: "A autorização do Open Finance foi cancelada.",
  ITEM_DELETED: "A conexão foi removida. Conecte o banco de novo.",
  ITEM_NOT_FOUND: "A conexão não existe mais. Conecte o banco de novo.",
  SITE_NOT_AVAILABLE: "O banco está fora do ar. Tentaremos de novo automaticamente.",
  CONNECTION_ERROR: "Falha de conexão com o banco. Tentaremos de novo automaticamente.",
  UNEXPECTED_ERROR: "Erro inesperado no banco. Tentaremos de novo automaticamente.",
};

export function reasonMessage(reason: string | null | undefined): string | null {
  if (!reason) return null;
  return MESSAGES[reason] ?? "Houve um problema ao atualizar este banco.";
}

export function assessItem(item: Pick<Item, "status" | "executionStatus" | "error"> & { consentExpiresAt?: Date | string | null }): ItemAssessment {
  const status = String(item.status);
  const code = item.error?.code ? String(item.error.code) : null;

  // Consentimento do Open Finance vencido (campo existe em itens Open Finance)
  const consentExpiresAt = item.consentExpiresAt ? new Date(item.consentExpiresAt) : null;
  if (consentExpiresAt && !isNaN(consentExpiresAt.getTime()) && consentExpiresAt <= new Date()) {
    return { status, needsReconnect: true, reason: "CONSENT_EXPIRED", message: reasonMessage("CONSENT_EXPIRED") };
  }

  if (status === "LOGIN_ERROR" || status === "WAITING_USER_INPUT" || status === "WAITING_USER_ACTION") {
    const reason = code ?? (status === "LOGIN_ERROR" ? "INVALID_CREDENTIALS" : "ACCOUNT_NEEDS_ACTION");
    return { status, needsReconnect: true, reason, message: reasonMessage(reason) };
  }

  if (code && RECONNECT_CODES.has(code)) {
    return { status, needsReconnect: true, reason: code, message: reasonMessage(code) };
  }

  // OUTDATED com erro passageiro (banco fora do ar etc.): a Pluggy tenta de novo sozinha
  if (status === "OUTDATED") {
    const reason = code ?? "UNEXPECTED_ERROR";
    return { status, needsReconnect: false, reason, message: reasonMessage(reason) };
  }

  return { status, needsReconnect: false, reason: null, message: null };
}

// Erro da API da Pluggy dizendo que o item não existe mais (foi apagado).
//
// O SDK da Pluggy devolve dois tipos de erro:
//  - resposta da API (objeto JSON, ex.: { code: 404, message: "Item not found" }) → pode ser "item apagado";
//  - Error (falha de rede ou das CHAVES, ex.: trial expirado, chave errada) → nunca é "item apagado".
// Sem essa separação, chaves recusadas marcariam todos os bancos de todos os usuários como removidos.
export function isItemGoneError(err: unknown): boolean {
  if (!err || typeof err !== "object" || err instanceof Error) return false;
  const e = err as { status?: unknown; code?: unknown };
  return Number(e.status ?? e.code) === 404;
}
