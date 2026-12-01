// Cadastra (ou lista/remove) os webhooks da Pluggy que avisam o app sobre mudanças nos bancos.
//
// Uso (na raiz do projeto, com PLUGGY_CLIENT_ID, PLUGGY_CLIENT_SECRET e PLUGGY_WEBHOOK_SECRET no .env.local):
//   node scripts/pluggy-webhooks.mjs list
//   node scripts/pluggy-webhooks.mjs register https://SEU-DOMINIO/api/pluggy/webhook
//   node scripts/pluggy-webhooks.mjs delete-all
//
// O cabeçalho x-prycci-webhook-secret vai junto em cada aviso; a rota recusa avisos sem ele.
import fs from "fs";
import { PluggyClient } from "pluggy-sdk";

const EVENTS = [
  "item/updated", "item/error", "item/deleted",
  "item/waiting_user_input", "item/waiting_user_action", "item/login_succeeded",
  // Dados novos: o app puxa as transações do banco assim que a Pluggy avisa
  "transactions/created", "transactions/updated", "transactions/deleted",
];

function loadEnv() {
  const env = { ...process.env };
  if (fs.existsSync(".env.local")) {
    for (const line of fs.readFileSync(".env.local", "utf8").split("\n")) {
      const i = line.indexOf("=");
      if (i < 1 || line.startsWith("#")) continue;
      const k = line.slice(0, i).trim();
      if (!env[k]) env[k] = line.slice(i + 1).trim().replace(/^"|"$/g, "");
    }
  }
  return env;
}

const env = loadEnv();
const [cmd, url] = process.argv.slice(2);
const client = new PluggyClient({ clientId: env.PLUGGY_CLIENT_ID, clientSecret: env.PLUGGY_CLIENT_SECRET });
const { results: existing } = await client.fetchWebhooks();

if (cmd === "list" || !cmd) {
  for (const w of existing) console.log(`${w.id}  ${w.event.padEnd(26)} ${w.url}${w.disabledAt ? "  (DESATIVADO)" : ""}`);
  if (!existing.length) console.log("Nenhum webhook cadastrado.");
} else if (cmd === "register") {
  if (!url || !/^https:\/\//.test(url)) throw new Error("Informe a URL https:// da rota /api/pluggy/webhook");
  const secret = (env.PLUGGY_WEBHOOK_SECRET || "").trim();
  if (secret.length < 24) throw new Error("PLUGGY_WEBHOOK_SECRET ausente ou curto (use 32+ caracteres aleatórios)");
  for (const event of EVENTS) {
    const same = existing.find((w) => w.event === event && w.url === url);
    if (same) {
      await client.updateWebhook(same.id, { headers: { "x-prycci-webhook-secret": secret }, enabled: true });
      console.log(`atualizado  ${event}`);
    } else {
      await client.createWebhook(event, url, { "x-prycci-webhook-secret": secret });
      console.log(`criado      ${event}`);
    }
  }
} else if (cmd === "delete-all") {
  for (const w of existing) { await client.deleteWebhook(w.id); console.log(`removido ${w.event} ${w.url}`); }
} else {
  console.log("Comandos: list | register <url> | delete-all");
}
