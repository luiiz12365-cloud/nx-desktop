// Ponta a ponta: espectador (cliente) -> servidor -> dono (cliente) -> app desktop REAL (controle-input.js) com injetor falso.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { criarServidorControle } from '../servidor.js';
import { criarControleDono, criarControleEspectador } from '../cliente.js';
const require = createRequire(import.meta.url);
const controleInput = require('../../controle-input.js');
const tick = () => new Promise(r => setImmediate(r));
const ticks = async (n = 10) => { for (let i = 0; i < n; i++) await tick(); };

function mundo({ dialogoResposta = () => 0 } = {}) {
  // ---- app desktop real com dependências falsas ----
  const handlers = {}, ons = {}, log = [], hook = {};
  const sender = { isDestroyed: () => false, send: () => {} };
  const e = { sender, senderFrame: { url: 'https://nx-site-psi.vercel.app/' } };
  const screen = {
    getAllDisplays: () => [{ id: 7, bounds: { x: 0, y: 0, width: 1000, height: 500 }, scaleFactor: 1 }],
    getPrimaryDisplay: () => ({ id: 7, bounds: { x: 0, y: 0, width: 1000, height: 500 }, scaleFactor: 1 }),
    dipToScreenRect: (w, r) => ({ ...r, width: r.width, height: r.height })
  };
  const injetor = { disponivel: () => true, limitesJanela: () => null, mover: (x, y) => log.push(['mover', x, y]), botao: (b, d) => log.push(['botao', b, d]),
    roda: (x, y) => log.push(['roda', x, y]), tecla: (s, ex, d) => log.push(['tecla', s, d]), emFoco: () => true, focar() {} };
  const gancho = { disponivel: () => true, UiohookKey: { Ctrl: 29, Alt: 56, Shift: 42, C: 46 }, uio: { on: (n, f) => { hook[n] = f; } }, usar: () => true, soltar() {} };
  const fonte = { id: 'screen:1:0', name: 'Tela 1', display_id: '7' };
  const app = controleInput({
    ipcMain: { handle: (c, f) => { handlers[c] = f; }, on: (c, f) => { ons[c] = f; } },
    dialog: { showMessageBox: async () => ({ response: dialogoResposta() }) }, screen, BrowserWindow: null,
    doSite: ev => !!ev.senderFrame, registrar: () => {}, injetor, gancho, obterFonte: () => fonte, obterJanela: () => null
  });
  let fimCb = null;
  sender.send = (c, d) => { if (c === 'nx:controle-fim' && fimCb) fimCb(d); };
  const nxDesktop = {
    controleDisponivel: async () => handlers['nx:controle-disponivel'](e),
    controleAutorizar: (id, nome) => handlers['nx:controle-autorizar'](e, { id, nome }),
    controleEvento: (id, ev) => ons['nx:controle-evento'](e, id, ev),
    controlePausar: p => ons['nx:controle-pausar'](e, !!p), controleRevogar: () => ons['nx:controle-revogar'](e),
    controleFimDaLive() {}, aoControleFim: fn => { fimCb = fn; }
  };

  // ---- servidor + sockets falsos ----
  const clientes = new Map(); // userId -> [socketCliente]
  const srvHandlers = new Map();
  const srv = criarServidorControle({
    usuario: s => s.user, donoDaLive: () => 'dono', aindaOnline: () => false, notificar: async () => {},
    emitirParaUsuario: (u, ev, d) => (clientes.get(u) || []).forEach(c => (c.ls[ev] || []).forEach(f => f(JSON.parse(JSON.stringify(d)))))
  });
  function conectar(user) {
    const ls = {}; const sSrv = { user, on: (n, f) => { srvHandlers.set(user.id + '|' + n, f); } };
    srv.registrar(sSrv);
    const c = { ls, on: (n, f) => { (ls[n] ||= []).push(f); },
      emit: (n, d, ack) => { const f = srvHandlers.get(user.id + '|' + n); if (f) f(JSON.parse(JSON.stringify(d)), ack); } };
    (clientes.get(user.id) || clientes.set(user.id, []).get(user.id)).push(c);
    return c;
  }
  return { nxDesktop, log, hook, app, srv, conectar, ons, e };
}

function criarVideo() {
  const ls = {};
  return { videoWidth: 1000, videoHeight: 500, tabIndex: 0, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 500 }),
    addEventListener: (n, f) => { (ls[n] ||= []).push(f); }, removeEventListener: (n, f) => { ls[n] = (ls[n] || []).filter(x => x !== f); },
    matches: () => true, focus() {}, ls, disparar(n, ev) { (ls[n] || []).forEach(f => f({ preventDefault() {}, ...ev })); } };
}
function criarJanela() {
  const ls = {}, pend = [];
  return { addEventListener: (n, f) => { (ls[n] ||= []).push(f); }, removeEventListener: (n, f) => { ls[n] = (ls[n] || []).filter(x => x !== f); },
    requestAnimationFrame: f => { pend.push(f); return pend.length; }, cancelAnimationFrame() {}, quadro: () => pend.splice(0).forEach(f => f()),
    disparar(n, ev) { (ls[n] || []).forEach(f => f({ preventDefault() {}, ...ev })); } };
}

async function cenario(opts) {
  const w = mundo(opts);
  const sDono = w.conectar({ id: 'dono', nome: 'Dono' });
  const dono = criarControleDono({ socket: sDono, liveId: 'L1', desktop: w.nxDesktop });
  await dono.anunciar(); await tick();
  const video = criarVideo(), janela = criarJanela();
  const sMaria = w.conectar({ id: 'maria', nome: 'Maria' });
  const maria = criarControleEspectador({ socket: sMaria, liveId: 'L1', video, janela });
  return { w, dono, maria, video, janela, sMaria };
}

test('fluxo completo: pedir -> aceitar -> confirmação nativa -> controlar -> revogar', async () => {
  const { w, dono, maria, video, janela } = await cenario();
  assert.equal(dono.estado().desktop, true);
  await maria.pedir(); await tick();
  assert.equal(maria.situacao(), 'na-fila');
  assert.equal(dono.estado().fila[0].nome, 'Maria');

  // antes de aceitar nada passa
  video.disparar('pointermove', { clientX: 10, clientY: 10 });
  assert.equal(w.log.length, 0);

  await dono.aceitar('maria'); await tick(); await tick();
  assert.equal(maria.situacao(), 'ativo');
  assert.equal(w.app.ativo(), true);

  video.disparar('pointermove', { clientX: 500, clientY: 250 }); janela.quadro(); await tick();
  assert.deepEqual(w.log.at(-1), ['mover', 500, 250]);
  video.disparar('pointerdown', { clientX: 250, clientY: 125, button: 0 }); await tick();
  assert.deepEqual(w.log.slice(-2), [['mover', 250, 125], ['botao', 0, true]]);
  janela.disparar('pointerup', { clientX: 250, clientY: 125, button: 0 }); await tick();
  assert.deepEqual(w.log.at(-1), ['botao', 0, false]);
  video.disparar('keydown', { code: 'KeyA' }); await tick();
  assert.deepEqual(w.log.at(-1), ['tecla', 0x1E, true]);

  // dono revoga: para na hora no app e no espectador
  await dono.revogar(); await tick();
  assert.equal(w.app.ativo(), false);
  assert.equal(maria.situacao(), 'ocioso');
  w.log.length = 0;
  video.disparar('pointermove', { clientX: 1, clientY: 1 }); janela.quadro(); await tick();
  assert.equal(w.log.length, 0, 'depois de revogar, nenhum comando é executado');
});

test('dono recusa na janela nativa: nada é executado', async () => {
  const { w, dono, maria, video, janela } = await cenario({ dialogoResposta: () => 1 });
  await maria.pedir(); await tick();
  await dono.aceitar('maria'); await tick(); await tick();
  assert.equal(maria.situacao(), 'ocioso');
  assert.equal(w.app.ativo(), false);
  video.disparar('pointermove', { clientX: 5, clientY: 5 }); janela.quadro(); await tick();
  assert.equal(w.log.length, 0);
});

test('dono recusa no site: espectador volta ao ocioso com motivo', async () => {
  const { dono, maria } = await cenario();
  await maria.pedir(); await tick();
  await dono.recusar('maria'); await tick();
  assert.equal(maria.situacao(), 'ocioso');
});

test('atalho de emergência no PC derruba o controle no app, no servidor e no espectador', async () => {
  const { w, dono, maria } = await cenario();
  await maria.pedir(); await tick(); await dono.aceitar('maria'); await tick(); await tick();
  assert.equal(maria.situacao(), 'ativo');
  [29, 56, 42].forEach(k => w.hook.keydown({ keycode: k })); w.hook.keydown({ keycode: 46 });
  await tick(); await tick();
  assert.equal(w.app.ativo(), false);
  assert.equal(dono.estado().ativo, null);
  assert.equal(maria.situacao(), 'ocioso');
});

test('segundo espectador espera na fila; só assume após revogação e nova confirmação', async () => {
  const { w, dono, maria } = await cenario();
  const video2 = criarVideo(), janela2 = criarJanela();
  const joao = criarControleEspectador({ socket: w.conectar({ id: 'joao', nome: 'João' }), liveId: 'L1', video: video2, janela: janela2 });
  await maria.pedir(); await joao.pedir(); await tick();
  await dono.aceitar('maria'); await tick(); await tick();
  const r = await dono.aceitar('joao'); await tick();
  assert.equal(r.motivo, 'ocupado');
  assert.equal(joao.situacao(), 'na-fila');
  await dono.revogar(); await tick();
  assert.equal(joao.situacao(), 'na-fila', 'não vira controlador sozinho');
  await dono.aceitar('joao'); await tick(); await tick();
  assert.equal(joao.situacao(), 'ativo');
  assert.equal(maria.situacao(), 'ocioso');
});

test('bloquear quem está controlando encerra o app na hora', async () => {
  const { w, dono, maria } = await cenario();
  await maria.pedir(); await tick(); await dono.aceitar('maria'); await tick(); await tick();
  await dono.permissao('maria', 'bloqueado'); await tick();
  assert.equal(w.app.ativo(), false);
  assert.equal(maria.situacao(), 'ocioso');
  const r = await maria.pedir();
  assert.equal(r.motivo, 'bloqueado');
});

test('confiável: o site aceita sozinho, mas a janela nativa ainda decide', async () => {
  let resp = 1;
  const { w, dono, maria } = await cenario({ dialogoResposta: () => resp });
  await dono.permissao('maria', 'confiavel');
  await maria.pedir(); await ticks();
  assert.equal(w.app.ativo(), false, 'recusou na janela nativa: nada liberado');
  assert.equal(maria.situacao(), 'ocioso');
  resp = 0;
  const r = await maria.pedir(); await ticks();
  assert.equal(r.ok, true);
  assert.equal(maria.situacao(), 'ativo');
});

test('pausar devolve o controle ao dono e retomar volta', async () => {
  const { w, dono, maria, video, janela } = await cenario();
  await maria.pedir(); await tick(); await dono.aceitar('maria'); await tick(); await tick();
  await dono.pausar(true); await tick();
  assert.equal(maria.situacao(), 'pausado');
  w.log.length = 0;
  video.disparar('pointermove', { clientX: 5, clientY: 5 }); janela.quadro(); await tick();
  assert.equal(w.log.length, 0);
  await dono.pausar(false); await tick();
  video.disparar('pointermove', { clientX: 5, clientY: 5 }); janela.quadro(); await tick();
  assert.equal(w.log.length, 1);
});

test('fim da live encerra tudo', async () => {
  const { w, dono, maria } = await cenario();
  await maria.pedir(); await tick(); await dono.aceitar('maria'); await tick(); await tick();
  w.srv.encerrarLive('L1'); await tick();
  assert.equal(w.app.ativo(), false);
  assert.equal(maria.situacao(), 'ocioso');
});
