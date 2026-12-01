import { PluggyClient } from "pluggy-sdk";

// Cria instância do Pluggy Client com as credenciais do ambiente.
// O SDK faz autenticação (POST /auth) automaticamente ao primeiro uso.
export function createPluggyClient(): PluggyClient {
  return new PluggyClient({
    clientId: (process.env.PLUGGY_CLIENT_ID || "").trim(),
    clientSecret: (process.env.PLUGGY_CLIENT_SECRET || "").trim(),
  });
}

// Confere se a Pluggy aceita as chaves (CLIENT_ID/SECRET) antes de um sync em lote.
// Falha aqui = problema das chaves/conta Pluggy (ex.: trial expirado), não dos bancos dos usuários.
export async function checkPluggyCredentials(client: PluggyClient): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await (client as unknown as { getApiKey(): Promise<string> }).getApiKey();
    return { ok: true };
  } catch (e) {
    const err = e as { message?: string; response?: { statusCode?: number } };
    const status = err.response?.statusCode;
    return { ok: false, error: `Pluggy recusou as chaves${status ? ` (HTTP ${status})` : ""}: ${err.message ?? String(e)}` };
  }
}
