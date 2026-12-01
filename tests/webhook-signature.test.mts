// Webhook da Pluggy: validação do cabeçalho X-Pluggy-Signature.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSignatureHeader, signPayload, verifyPluggySignature } from "../src/lib/pluggy/webhook-signature.ts";

const SECRET = "chave-de-teste-nao-e-real";
const BODY = '{"event":"item/updated","itemId":"abc","eventId":"e1"}';
const NOW = Date.UTC(2026, 11, 1, 18, 0, 0);
const T = String(NOW / 1000);
const header = (t: string, body = BODY, secret = SECRET) => `t=${t},v1=${signPayload(secret, t, body)}`;

test("assinatura correta e recente é aceita", () => {
  assert.deepEqual(verifyPluggySignature(header(T), BODY, SECRET, NOW), { ok: true });
  // espaços e ordem diferente no cabeçalho
  const h = header(T).split(",").reverse().join(", ");
  assert.deepEqual(verifyPluggySignature(h, BODY, SECRET, NOW), { ok: true });
});

test("corpo alterado, chave errada ou assinatura lixo são recusados", () => {
  assert.equal(verifyPluggySignature(header(T), BODY.replace("abc", "xyz"), SECRET, NOW).ok, false);
  assert.deepEqual(verifyPluggySignature(header(T, BODY, "outra-chave"), BODY, SECRET, NOW), { ok: false, reason: "assinatura_invalida" });
  assert.deepEqual(verifyPluggySignature(`t=${T},v1=zzzz`, BODY, SECRET, NOW), { ok: false, reason: "assinatura_invalida" });
});

test("timestamp antigo (ou do futuro) além de 5 min é recusado", () => {
  const old = String(NOW / 1000 - 301);
  assert.deepEqual(verifyPluggySignature(header(old), BODY, SECRET, NOW), { ok: false, reason: "timestamp_antigo" });
  const future = String(NOW / 1000 + 301);
  assert.deepEqual(verifyPluggySignature(header(future), BODY, SECRET, NOW), { ok: false, reason: "timestamp_antigo" });
  const ok = String(NOW / 1000 - 299);
  assert.deepEqual(verifyPluggySignature(header(ok), BODY, SECRET, NOW), { ok: true });
});

test("timestamp em milissegundos também funciona", () => {
  const tMs = String(NOW);
  assert.deepEqual(verifyPluggySignature(header(tMs), BODY, SECRET, NOW), { ok: true });
});

test("cabeçalho ausente, malformado ou sem chave configurada", () => {
  assert.deepEqual(verifyPluggySignature(null, BODY, SECRET, NOW), { ok: false, reason: "sem_cabecalho" });
  assert.deepEqual(verifyPluggySignature("v1=abc", BODY, SECRET, NOW), { ok: false, reason: "formato_invalido" });
  assert.deepEqual(verifyPluggySignature(header(T), BODY, "", NOW), { ok: false, reason: "sem_chave" });
  assert.equal(parseSignatureHeader("t=abc,v1=00"), null);
});
