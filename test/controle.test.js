const test = require('node:test');
const assert = require('node:assert/strict');
const controleInput = require('../controle-input');

function montar({ resposta = 0, fonte, limitesJanela, janelaPai = null, candidatos, medirFonte } = {}) {
  const handlers = {}, ons = {}, log = [], envios = [], teclasHook = {};
  let lim = limitesJanela === undefined ? { x: 100, y: 50, w: 400, h: 300 } : limitesJanela;
  const ipcMain = { handle: (c, f) => { handlers[c] = f; }, on: (c, f) => { ons[c] = f; } };
  let dialogos = 0;
  const dialog = { showMessageBox: async () => { dialogos++; return { response: resposta }; } };
  const screen = {
    getAllDisplays: () => [{ id: 7, bounds: { x: 0, y: 0, width: 1000, height: 500 }, scaleFactor: 1 }],
    getPrimaryDisplay: () => ({ id: 7, bounds: { x: 0, y: 0, width: 1000, height: 500 }, scaleFactor: 1 }),
    dipToScreenRect: (w, r) => ({ x: r.x, y: r.y, width: r.width, height: r.height })
  };
  let emFoco = true;
  const injetor = {
    disponivel: () => true,
    limitesJanela: () => lim,
    ...(candidatos ? { candidatosJanela: () => candidatos } : {}),
    mover: (x, y) => log.push(['mover', x, y]), botao: (b, d) => log.push(['botao', b, d]),
    roda: (x, y) => log.push(['roda', x, y]), tecla: (s, e, d) => log.push(['tecla', s, e, d]),
    emFoco: () => emFoco, focar: () => { log.push(['focar']); }
  };
  const K = { Ctrl: 29, CtrlRight: 3613, Alt: 56, AltRight: 3640, Shift: 42, ShiftRight: 54, C: 46 };
  let usos = 0;
  const gancho = {
    disponivel: () => true, UiohookKey: K,
    uio: { on: (n, f) => { teclasHook[n] = f; } },
    usar: () => { usos++; return true; }, soltar: () => { usos--; }
  };
  const fontePadrao = fonte || { id: 'screen:1:0', name: 'Tela 1', display_id: '7' };
  let fonteAtual = fontePadrao;
  const sender = { isDestroyed: () => false, send: (c, d) => envios.push([c, d]) };
  const e = { sender, senderFrame: { url: 'https://nx-site-psi.vercel.app/' } };
  const outro = { sender: { isDestroyed: () => false, send() {} }, senderFrame: e.senderFrame };
  const c = controleInput({
    ipcMain, dialog, screen, BrowserWindow: null, doSite: ev => !!ev.senderFrame, registrar: () => {},
    injetor, gancho, obterFonte: () => fonteAtual, obterJanela: () => janelaPai, medirFonte
  });
  return { c, handlers, ons, log, envios, e, outro, hook: teclasHook, usos: () => usos, dialogos: () => dialogos,
    setFonte: f => { fonteAtual = f; }, setLimites: v => { lim = v; }, setFoco: v => { emFoco = v; }, fonte: fontePadrao };
}
const autorizar = (m, id = 'u1') => m.handlers['nx:controle-autorizar'](m.e, { id, nome: 'Maria' });
const ev = (m, id, x) => m.ons['nx:controle-evento'](m.e, id, x);

test('nada é injetado antes da autorização', async () => {
  const m = montar();
  ev(m, 'u1', { t: 'm', x: 0.5, y: 0.5 });
  assert.equal(m.log.length, 0);
});

test('dono recusa na janela nativa: nenhum evento passa', async () => {
  const m = montar({ resposta: 1 });
  const r = await autorizar(m);
  assert.deepEqual(r, { ok: false, motivo: 'recusado' });
  ev(m, 'u1', { t: 'm', x: 0.5, y: 0.5 });
  assert.equal(m.log.length, 0);
  assert.equal(m.c.ativo(), false);
});

test('sem live compartilhada não autoriza', async () => {
  const m = montar(); m.setFonte(null);
  assert.equal((await autorizar(m)).motivo, 'sem-live');
  assert.equal(m.dialogos(), 0);
});

test('origem diferente do site é rejeitada', async () => {
  const m = montar();
  const r = await m.handlers['nx:controle-autorizar']({ sender: m.e.sender, senderFrame: null }, { id: 'u1', nome: 'X' });
  assert.equal(r.motivo, 'origem');
});

test('autorizado: mouse em tela inteira converte coordenadas', async () => {
  const m = montar();
  assert.equal((await autorizar(m)).ok, true);
  ev(m, 'u1', { t: 'm', x: 0.5, y: 0.5 });
  ev(m, 'u1', { t: 'd', b: 0, x: 1, y: 1 });
  ev(m, 'u1', { t: 'u', b: 0, x: 1, y: 1 });
  assert.deepEqual(m.log, [['mover', 500, 250], ['mover', 999, 499], ['botao', 0, true], ['mover', 999, 499], ['botao', 0, false]]);
});

test('janela: coordenadas limitadas à janela e foco antes de clicar', async () => {
  const m = montar({ fonte: { id: 'window:123:0', name: 'Jogo' } });
  m.setFonte({ id: 'window:123:0', name: 'Jogo' });
  await autorizar(m);
  m.setFoco(false);
  ev(m, 'u1', { t: 'd', b: 0, x: 5, y: -3 });   // fora da janela -> prende dentro
  assert.deepEqual(m.log[0], ['focar']);
  assert.deepEqual(m.log[1], ['mover', 100 + 399, 50]);
  ev(m, 'u1', { t: 'kd', c: 'KeyA' });
  assert.equal(m.log.some(l => l[0] === 'tecla'), false, 'sem foco, tecla não é enviada');
});

test('um controlador por vez', async () => {
  const m = montar();
  assert.equal((await autorizar(m, 'u1')).ok, true);
  assert.equal((await autorizar(m, 'u2')).motivo, 'ocupado');
  assert.equal(m.dialogos(), 1);
  ev(m, 'u2', { t: 'm', x: 0.1, y: 0.1 });
  assert.equal(m.log.length, 0, 'eventos de outro id são ignorados');
});

test('eventos de outra página (sender diferente) são ignorados', async () => {
  const m = montar(); await autorizar(m);
  m.ons['nx:controle-evento'](m.outro, 'u1', { t: 'm', x: 0.5, y: 0.5 });
  assert.equal(m.log.length, 0);
});

test('payload inválido e teclas fora da lista são ignorados', async () => {
  const m = montar(); await autorizar(m);
  for (const x of [null, 5, {}, { t: 'm', x: 'a', y: 1 }, { t: 'm', x: NaN, y: 1 }, { t: 'd', b: 9, x: 0, y: 0 },
    { t: 'kd', c: 'Foo' }, { t: 'kd', c: '__proto__' }, { t: 'kd', c: 'constructor' }, { t: 'zz' }]) ev(m, 'u1', x);
  assert.equal(m.log.length, 0);
});

test('tecla Windows é bloqueada; teclas normais passam e soltam', async () => {
  const m = montar(); await autorizar(m);
  ev(m, 'u1', { t: 'kd', c: 'MetaLeft' });
  assert.equal(m.log.length, 0);
  ev(m, 'u1', { t: 'kd', c: 'ArrowUp' }); ev(m, 'u1', { t: 'ku', c: 'ArrowUp' });
  assert.deepEqual(m.log, [['tecla', 0x48, true, true], ['tecla', 0x48, true, false]]);
});

test('pausar devolve o controle: solta tudo e ignora eventos até retomar', async () => {
  const m = montar(); await autorizar(m);
  ev(m, 'u1', { t: 'kd', c: 'ShiftLeft' }); ev(m, 'u1', { t: 'd', b: 2, x: 0, y: 0 });
  m.log.length = 0;
  m.ons['nx:controle-pausar'](m.e, true);
  assert.deepEqual(m.log, [['tecla', 0x2A, false, false], ['botao', 2, false]]);
  m.log.length = 0;
  ev(m, 'u1', { t: 'm', x: 0.5, y: 0.5 });
  assert.equal(m.log.length, 0);
  m.ons['nx:controle-pausar'](m.e, false);
  ev(m, 'u1', { t: 'm', x: 0.5, y: 0.5 });
  assert.equal(m.log.length, 1);
});

test('revogar encerra, solta teclas, avisa o site e libera nova autorização', async () => {
  const m = montar(); await autorizar(m);
  ev(m, 'u1', { t: 'kd', c: 'KeyW' });
  m.log.length = 0;
  m.ons['nx:controle-revogar'](m.e);
  assert.deepEqual(m.log, [['tecla', 0x11, false, false]]);
  assert.deepEqual(m.envios.at(-1), ['nx:controle-fim', { motivo: 'dono' }]);
  assert.equal(m.usos(), 0, 'gancho liberado');
  m.log.length = 0;
  ev(m, 'u1', { t: 'm', x: 0.5, y: 0.5 });
  assert.equal(m.log.length, 0);
  assert.equal((await autorizar(m, 'u2')).ok, true);
});

test('atalho físico Ctrl+Alt+Shift+C revoga na hora', async () => {
  const m = montar(); await autorizar(m);
  assert.equal(m.usos(), 1);
  for (const k of [29, 56, 42]) m.hook.keydown({ keycode: k });
  m.hook.keydown({ keycode: 46 });
  assert.equal(m.c.ativo(), false);
  assert.equal(m.envios.at(-1)[1].motivo, 'atalho');
});

test('C sozinho não revoga', async () => {
  const m = montar(); await autorizar(m);
  m.hook.keydown({ keycode: 46 });
  assert.equal(m.c.ativo(), true);
});

test('live trocada enquanto o dono decidia invalida a autorização', async () => {
  const m = montar();
  const p = autorizar(m); m.setFonte({ id: 'screen:2:0', name: 'Tela 2', display_id: '7' });
  assert.equal((await p).motivo, 'fonte-mudou');
});

test('parar() externo (site recarregou, live acabou) encerra a sessão', async () => {
  const m = montar(); await autorizar(m);
  m.c.parar('site-recarregou');
  assert.equal(m.c.ativo(), false);
  assert.equal(m.envios.at(-1)[1].motivo, 'site-recarregou');
});

test('janela fechada/minimizada encerra a sessão no próximo evento', async () => {
  const m = montar({ fonte: { id: 'window:9:0', name: 'J' } });
  m.setFonte({ id: 'window:9:0', name: 'J' });
  assert.equal((await autorizar(m)).ok, true);
  m.setLimites(null);
  await new Promise(r => setTimeout(r, 250));   // passa o cache de 200 ms
  ev(m, 'u1', { t: 'm', x: 0.5, y: 0.5 });
  assert.equal(m.c.ativo(), false);
  assert.equal(m.envios.at(-1)[1].motivo, 'fonte-indisponivel');
});

test('limite de movimentos por segundo', async () => {
  const m = montar(); await autorizar(m);
  for (let i = 0; i < 500; i++) ev(m, 'u1', { t: 'm', x: 0.1, y: 0.1 });
  assert.equal(m.log.filter(l => l[0] === 'mover').length, 240);
  ev(m, 'u1', { t: 'kd', c: 'KeyA' });
  assert.equal(m.log.some(l => l[0] === 'tecla'), true, 'cliques/teclas não são cortados pelo limite de movimento');
});

test('roda do mouse e botão que não foi apertado', async () => {
  const m = montar(); await autorizar(m);
  ev(m, 'u1', { t: 'u', b: 0, x: 0, y: 0 });
  assert.equal(m.log.length, 0, 'soltar botão que não estava apertado é ignorado');
  ev(m, 'u1', { t: 'w', dx: 0, dy: 100, x: 0.5, y: 0.5 });
  assert.deepEqual(m.log, [['mover', 500, 250], ['roda', 0, 100]]);
});

test('NX+ minimizado: a janela volta para a frente antes de pedir a confirmação', async () => {
  const chamadas = [];
  const janelaPai = { isDestroyed: () => false, isMinimized: () => true, restore: () => chamadas.push('restore'), show: () => chamadas.push('show'), focus: () => chamadas.push('focus') };
  const m = montar({ janelaPai });
  const r = await autorizar(m);
  assert.equal(r.ok, true);
  assert.deepEqual(chamadas, ['restore', 'show', 'focus']);
  assert.equal(m.dialogos(), 1);
});

test('janela: usa a área que bate com o quadro capturado (visível ou total)', async () => {
  const fonteJanela = { id: 'window:123:0', name: 'Jogo' };
  const cand = { visivel: { x: 108, y: 50, w: 400, h: 300 }, total: { x: 100, y: 42, w: 416, h: 308 } };
  // o quadro capturado tem o formato da área VISÍVEL (400x300): o ponto 0,0 cai no canto da área visível
  let m = montar({ fonte: fonteJanela, candidatos: cand, medirFonte: async () => ({ w: 400, h: 300 }) });
  assert.equal((await autorizar(m)).ok, true);
  ev(m, 'u1', { t: 'm', x: 0, y: 0 });
  assert.deepEqual(m.log[0], ['mover', 108, 50]);
  // o quadro capturado tem o formato da área TOTAL (416x308): o ponto 0,0 cai no canto da área total
  m = montar({ fonte: fonteJanela, candidatos: cand, medirFonte: async () => ({ w: 416, h: 308 }) });
  assert.equal((await autorizar(m)).ok, true);
  ev(m, 'u1', { t: 'm', x: 0, y: 0 });
  assert.deepEqual(m.log[0], ['mover', 100, 42]);
});

test('posição: o meio e as bordas do vídeo caem no pixel certo', async () => {
  const m = montar({ fonte: { id: 'window:9:0', name: 'J' }, limitesJanela: { x: 10, y: 20, w: 101, h: 51 } });
  assert.equal((await autorizar(m)).ok, true);
  ev(m, 'u1', { t: 'm', x: 0, y: 0 });
  ev(m, 'u1', { t: 'm', x: 1, y: 1 });
  ev(m, 'u1', { t: 'm', x: 0.5, y: 0.5 });
  assert.deepEqual(m.log, [['mover', 10, 20], ['mover', 110, 70], ['mover', 60, 45]]);
});
