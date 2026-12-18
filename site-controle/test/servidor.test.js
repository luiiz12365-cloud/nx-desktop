import test from 'node:test';
import assert from 'node:assert/strict';
import { criarGerenciador } from '../servidor.js';
import { validarEvento, mapearPonteiro } from '../protocolo.js';

function montar(extra = {}) {
  const out = [], notif = [];
  const timers = [];
  const g = criarGerenciador({
    emitir: (u, e, d) => out.push([u, e, d]), notificar: async (u, n) => { notif.push([u, n]); },
    agendar: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; }, cancelarAgenda: t => { t.cancelado = true; }, ...extra
  });
  g.anunciar('L1', 'dono', true);
  return { g, out, notif, timers, ultimos: (u, e) => out.filter(o => o[0] === u && o[1] === e).map(o => o[2]) };
}
const maria = { id: 'maria', nome: 'Maria' }, joao = { id: 'joao', nome: 'João' };
async function conceder(m, u = maria) {
  await m.g.pedir('L1', u); m.g.responder('L1', 'dono', u.id, true); return m.g.confirmar('L1', 'dono', u.id, true);
}

test('pedido entra na fila, avisa o dono e gera notificação persistente', async () => {
  const m = montar();
  assert.deepEqual(await m.g.pedir('L1', maria), { ok: true, posicao: 1 });
  assert.equal(m.ultimos('dono', 'controle:pedido')[0].nome, 'Maria');
  assert.equal(m.notif[0][0], 'dono'); assert.equal(m.notif[0][1].tipo, 'controle-pedido');
  assert.deepEqual(await m.g.pedir('L1', joao), { ok: true, posicao: 2 });
  assert.equal((await m.g.pedir('L1', maria)).motivo, 'ja-pedido');
});

test('dono não pede para si; sem desktop não aceita pedidos; live inexistente', async () => {
  const m = montar();
  assert.equal((await m.g.pedir('L1', { id: 'dono', nome: 'D' })).motivo, 'e-o-dono');
  assert.equal((await m.g.pedir('X', maria)).motivo, 'sem-live');
  m.g.anunciar('L1', 'dono', false);
  assert.equal((await m.g.pedir('L1', maria)).motivo, 'sem-desktop');
});

test('só o dono responde/confirma/revoga/pausa', async () => {
  const m = montar(); await m.g.pedir('L1', maria);
  assert.equal(m.g.responder('L1', 'maria', 'maria', true).motivo, 'nao-e-dono');
  m.g.responder('L1', 'dono', 'maria', true);
  assert.equal(m.g.confirmar('L1', 'maria', 'maria', true).motivo, 'nao-e-dono');
  assert.equal(m.g.revogar('L1', 'maria').motivo, 'nao-e-dono');
  assert.equal(m.g.pausar('L1', 'maria', true).motivo, 'nao-e-dono');
  assert.equal(m.g.anunciar('L1', 'maria', true).motivo, 'nao-e-dono');
});

test('aceitar só manda autorizar ao app; controle só começa após a confirmação nativa', async () => {
  const m = montar(); await m.g.pedir('L1', maria);
  m.g.responder('L1', 'dono', 'maria', true);
  assert.equal(m.ultimos('dono', 'controle:autorizar').length, 1);
  assert.equal(m.g.evento('L1', 'maria', { t: 'm', x: 0.5, y: 0.5 }), false, 'ainda sem controle');
  m.g.confirmar('L1', 'dono', 'maria', true);
  assert.equal(m.ultimos('maria', 'controle:concedido').length, 1);
  assert.equal(m.g.evento('L1', 'maria', { t: 'm', x: 0.5, y: 0.5 }), true);
  assert.deepEqual(m.ultimos('dono', 'controle:evento').at(-1), { id: 'maria', ev: { t: 'm', x: 0.5, y: 0.5 } });
});

test('dono recusa no app: controlador é avisado e nada é liberado', async () => {
  const m = montar(); await m.g.pedir('L1', maria); m.g.responder('L1', 'dono', 'maria', true);
  m.g.confirmar('L1', 'dono', 'maria', false, 'recusado');
  assert.equal(m.ultimos('maria', 'controle:recusado').length, 1);
  assert.equal(m.g.evento('L1', 'maria', { t: 'm', x: 0, y: 0 }), false);
});

test('um controlador por vez: segundo aceite é negado até revogar', async () => {
  const m = montar(); await conceder(m); await m.g.pedir('L1', joao);
  assert.equal(m.g.responder('L1', 'dono', 'joao', true).motivo, 'ocupado');
  assert.equal(m.g.evento('L1', 'joao', { t: 'm', x: 0, y: 0 }), false);
  m.g.revogar('L1', 'dono');
  assert.equal(m.g.responder('L1', 'dono', 'joao', true).ok, true);
});

test('revogar: controlador é avisado, desktop para, eventos deixam de passar; fila é mantida', async () => {
  const m = montar(); await conceder(m); await m.g.pedir('L1', joao);
  m.g.revogar('L1', 'dono');
  assert.equal(m.ultimos('maria', 'controle:revogado').length, 1);
  assert.equal(m.ultimos('dono', 'controle:parar-local').length, 1);
  assert.equal(m.g.evento('L1', 'maria', { t: 'm', x: 0, y: 0 }), false);
  assert.equal(m.g.estado('L1', 'dono').fila.length, 1);
});

test('pausar: eventos param e voltam ao retomar', async () => {
  const m = montar(); await conceder(m);
  m.g.pausar('L1', 'dono', true);
  assert.equal(m.ultimos('maria', 'controle:pausado').at(-1).pausado, true);
  assert.equal(m.g.evento('L1', 'maria', { t: 'm', x: 0, y: 0 }), false);
  m.g.pausar('L1', 'dono', false);
  assert.equal(m.g.evento('L1', 'maria', { t: 'm', x: 0, y: 0 }), true);
});

test('permissão individual: bloqueado nem notifica o dono; bloquear revoga e tira da fila', async () => {
  const m = montar();
  await m.g.definirPermissao('dono', 'joao', 'bloqueado');
  assert.equal((await m.g.pedir('L1', joao)).motivo, 'bloqueado');
  assert.equal(m.notif.length, 0);
  await conceder(m); await m.g.pedir('L1', { id: 'ana', nome: 'Ana' });
  await m.g.definirPermissao('dono', 'maria', 'bloqueado');
  assert.equal(m.ultimos('maria', 'controle:revogado').length, 1);
  await m.g.definirPermissao('dono', 'ana', 'bloqueado');
  assert.equal(m.g.estado('L1', 'dono').fila.length, 0);
  assert.equal((await m.g.permissoes('dono')).permissoes.maria, 'bloqueado');
  await m.g.definirPermissao('dono', 'maria', 'pedir');
  assert.equal((await m.g.permissoes('dono')).permissoes.maria, undefined);
});

test('permissão inválida e auto-permissão são recusadas; confiável marca o pedido', async () => {
  const m = montar();
  assert.equal((await m.g.definirPermissao('dono', 'dono', 'confiavel')).ok, false);
  assert.equal((await m.g.definirPermissao('dono', 'joao', 'admin')).ok, false);
  await m.g.definirPermissao('dono', 'joao', 'confiavel');
  await m.g.pedir('L1', joao);
  assert.equal(m.ultimos('dono', 'controle:pedido')[0].confiavel, true);
});

test('cancelar / controlador desiste / sai: libera e desktop para', async () => {
  const m = montar(); await m.g.pedir('L1', joao); m.g.cancelar('L1', 'joao');
  assert.equal(m.g.estado('L1', 'dono').fila.length, 0);
  await conceder(m); m.g.usuarioSaiu('maria');
  assert.equal(m.g.estado('L1', 'dono').ativo, null);
  assert.ok(m.ultimos('dono', 'controle:parar-local').length >= 1);
});

test('dono sai ou live acaba: tudo encerrado', async () => {
  const m = montar(); await conceder(m); await m.g.pedir('L1', joao);
  m.g.encerrarLive('L1');
  assert.equal(m.ultimos('maria', 'controle:revogado').at(-1).motivo, 'live-encerrada');
  assert.equal(m.ultimos('joao', 'controle:recusado').at(-1).motivo, 'live-encerrada');
  assert.equal(m.g.estado('L1', 'dono').ok, false);
});

test('confirmação nativa que não chega expira e libera a vez', async () => {
  const m = montar(); await m.g.pedir('L1', maria); m.g.responder('L1', 'dono', 'maria', true);
  m.timers.at(-1).fn();
  assert.equal(m.ultimos('maria', 'controle:recusado').at(-1).motivo, 'sem-resposta');
  assert.equal(m.g.estado('L1', 'dono').pendente, null);
  assert.equal(m.g.confirmar('L1', 'dono', 'maria', true).motivo, 'sem-pendente');
});

test('fila limitada e eventos inválidos/forjados não passam', async () => {
  const m = montar();
  for (let i = 0; i < 10; i++) await m.g.pedir('L1', { id: 'u' + i, nome: 'U' + i });
  assert.equal((await m.g.pedir('L1', maria)).motivo, 'fila-cheia');
  const m2 = montar(); await conceder(m2);
  assert.equal(m2.g.evento('L1', 'maria', { t: 'kd', c: '../x' }), false);
  assert.equal(m2.g.evento('L1', 'joao', { t: 'm', x: 0, y: 0 }), false, 'não é o controlador');
  assert.equal(m2.g.evento('L1', 'maria', { t: 'm', x: 'a', y: 0 }), false);
});

test('limite de eventos por segundo no relé', async () => {
  let t = 1000; const m = montar({ agora: () => t }); await conceder(m);
  let ok = 0; for (let i = 0; i < 1200; i++) if (m.g.evento('L1', 'maria', { t: 'm', x: 0, y: 0 })) ok++;
  assert.equal(ok, 1000);
  t += 1000; assert.equal(m.g.evento('L1', 'maria', { t: 'm', x: 0, y: 0 }), true);
});

test('protocolo: validação e mapeamento com faixas pretas', () => {
  assert.deepEqual(validarEvento({ t: 'm', x: 2, y: -1 }), { t: 'm', x: 1, y: 0 });
  assert.equal(validarEvento({ t: 'd', b: 7, x: 0, y: 0 }), null);
  // vídeo 1600x900 numa caixa 1000x1000: sobra faixa em cima/embaixo (conteúdo 1000x562.5, começa em y=218.75)
  const r = { left: 0, top: 0, width: 1000, height: 1000 };
  const p = mapearPonteiro(500, 500, r, 1600, 900);
  assert.ok(Math.abs(p.x - 0.5) < 1e-9 && Math.abs(p.y - 0.5) < 1e-9 && p.dentro);
  assert.equal(mapearPonteiro(500, 100, r, 1600, 900).dentro, false);
});
