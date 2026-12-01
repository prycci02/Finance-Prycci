// Bug 1 — sincronização assíncrona: leitura de erros da Pluggy e estado de cada banco.
// Rodar: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { isAlreadyUpdatingError, pluggyErrorInfo } from "../src/lib/pluggy/errors.ts";
import { isPluggyUpdating, needsDataPull, stateFromRow } from "../src/lib/pluggy/sync-state.ts";

test("erro da API da Pluggy: lê HTTP, código e mensagem", () => {
  const info = pluggyErrorInfo({ code: 400, message: "Item is already updating", codeDescription: "ITEM_IS_ALREADY_UPDATING" });
  assert.deepEqual(info, { status: 400, code: "ITEM_IS_ALREADY_UPDATING", message: "Item is already updating" });
  assert.equal(pluggyErrorInfo(new Error("socket hang up")).status, null);
});

test("resposta REAL da Pluggy (01/12/2026) para atualização em andamento é reconhecida", () => {
  const real = {
    message: "An update is already in progress, wait until the last execution ends",
    code: 400, codeDescription: "ITEM_ALREADY_UPDATING", errorId: "bbb11046-e951-42cd-bfea-b963507d820a",
  };
  assert.equal(isAlreadyUpdatingError(real), true);
  assert.equal(isAlreadyUpdatingError({ code: 400, message: real.message }), true, "só a mensagem");
});

test("ITEM_IS_ALREADY_UPDATING é reconhecido (código ou só a mensagem)", () => {
  assert.equal(isAlreadyUpdatingError({ code: 400, codeDescription: "ITEM_IS_ALREADY_UPDATING", message: "x" }), true);
  assert.equal(isAlreadyUpdatingError({ code: 400, message: "ITEM_IS_ALREADY_UPDATING" }), true);
  assert.equal(isAlreadyUpdatingError(new Error("Item is already updating")), true);
  assert.equal(isAlreadyUpdatingError({ code: 404, message: "Item not found" }), false);
  assert.equal(isAlreadyUpdatingError(null), false);
});

test("banco ainda coletando na Pluggy → sincronizando", () => {
  assert.equal(isPluggyUpdating({ status: "UPDATING" }), true);
  assert.equal(isPluggyUpdating({ status: "UPDATED" }), false);
  assert.equal(isPluggyUpdating({ status: "LOGIN_ERROR" }), false);
});

test("só puxa dados quando a Pluggy tem algo mais novo que o app", () => {
  assert.equal(needsDataPull("2026-12-01T10:00:00Z", null), true, "nunca sincronizado");
  assert.equal(needsDataPull("2026-12-01T10:00:00Z", "2026-12-01T09:00:00Z"), true, "Pluggy mais nova");
  assert.equal(needsDataPull("2026-12-01T08:00:00Z", "2026-12-01T09:00:00Z"), false, "app já em dia");
  assert.equal(needsDataPull(null, "2026-12-01T09:00:00Z"), false);
});

test("estado mostrado na tela a partir do banco de dados", () => {
  assert.equal(stateFromRow({ status: "UPDATING", needs_reconnect: false, last_sync_error: null }), "syncing");
  assert.equal(stateFromRow({ status: "UPDATED", needs_reconnect: false, last_sync_error: null }), "updated");
  assert.equal(stateFromRow({ status: "UPDATED", needs_reconnect: false, last_sync_error: "falhou" }), "error");
  assert.equal(stateFromRow({ status: "LOGIN_ERROR", needs_reconnect: true, last_sync_error: null }), "reconnect");
});
