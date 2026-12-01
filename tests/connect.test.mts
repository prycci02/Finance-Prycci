// Bug 4 — conectar banco com conexão já em andamento (ITEM_IS_ALREADY_UPDATING).
import { test } from "node:test";
import assert from "node:assert/strict";
import { decideConnectError } from "../src/lib/pluggy/errors.ts";

test("antes: qualquer erro do widget virava falha; agora 'já em andamento' reaproveita o item do erro", () => {
  const d = decideConnectError({ message: "ITEM_IS_ALREADY_UPDATING", data: { item: { id: "item-caixa", status: "UPDATING" } } });
  assert.deepEqual(d, { kind: "reuse", itemId: "item-caixa" });
});

test("mensagem da API ('An update is already in progress') também é reconhecida", () => {
  const d = decideConnectError({ message: "An update is already in progress, wait until the last execution ends" }, { lastItemId: "item-visto-no-evento" });
  assert.deepEqual(d, { kind: "reuse", itemId: "item-visto-no-evento" });
});

test("modo reconectar: sem item no erro, usa o item que está sendo reconectado", () => {
  const d = decideConnectError({ message: "ITEM_IS_ALREADY_UPDATING" }, { updateItemId: "item-salvo" });
  assert.deepEqual(d, { kind: "reuse", itemId: "item-salvo" });
});

test("em andamento sem nenhum id → procurar o banco já salvo (mensagem amigável, sem erro)", () => {
  assert.deepEqual(decideConnectError({ message: "ITEM_IS_ALREADY_UPDATING" }), { kind: "reuse-by-bank" });
});

test("item UPDATING no erro conta como 'em andamento' mesmo com outra mensagem", () => {
  const d = decideConnectError({ message: "Timeout", data: { item: { id: "x", status: "UPDATING" } } });
  assert.deepEqual(d, { kind: "reuse", itemId: "x" });
});

test("outros erros continuam sendo erro", () => {
  assert.deepEqual(decideConnectError({ message: "Credenciais inválidas" }), { kind: "error", message: "Credenciais inválidas" });
  assert.deepEqual(decideConnectError({ message: "" }), { kind: "error", message: "Erro desconhecido" });
  assert.deepEqual(decideConnectError({ message: "Falhou", data: { item: { id: "y", status: "LOGIN_ERROR" } } }), { kind: "error", message: "Falhou" });
});
