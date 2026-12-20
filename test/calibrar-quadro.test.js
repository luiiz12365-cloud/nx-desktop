const test = require('node:test');
const assert = require('node:assert/strict');
const { acharRegiao } = require('../calibrar-quadro');
const controleInput = require('../controle-input');

// imagem "de tela" com blocos de cinza pseudo-aleatórios (tem bordas por todo lado), em BGRA
function tela(w, h) {
  let s = 12345; const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {   // ruído por pixel: cada posição tem um encaixe único, como numa tela de verdade
    const v = Math.floor(rnd() * 256), i = (y * w + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = 255;
  }
  return { w, h, data };
}
function recorte(img, x, y, w, h) {
  const data = Buffer.alloc(w * h * 4);
  for (let j = 0; j < h; j++) img.data.copy(data, j * w * 4, ((y + j) * img.w + x) * 4, ((y + j) * img.w + x + w) * 4);
  return { w, h, data };
}

test('acha o quadro que NÃO tem a barra de título (só o conteúdo)', () => {
  const t = tela(400, 300);
  const janela = recorte(t, 50, 71, 120, 59);          // o que foi capturado: só a área de dentro
  const r = acharRegiao({
    tela: { ...t, origemX: 0, origemY: 0, fisW: 400, fisH: 300 }, janela,
    candidatos: [{ nome: 'visivel', x: 50, y: 40, w: 120, h: 90, raio: 24 }, { nome: 'cliente', x: 50, y: 71, w: 120, h: 59, raio: 24 }]
  });
  assert.equal(r.nome, 'cliente'); assert.deepEqual([r.x, r.y], [50, 71]);
});

test('corrige um deslocamento pequeno em volta da candidata', () => {
  const t = tela(400, 300);
  const r = acharRegiao({
    tela: { ...t, origemX: 0, origemY: 0, fisW: 400, fisH: 300 }, janela: recorte(t, 58, 44, 120, 90),
    candidatos: [{ nome: 'visivel', x: 50, y: 40, w: 120, h: 90, raio: 24 }]
  });
  assert.deepEqual([r.nome, r.x, r.y], ['visivel', 58, 44]);
});

test('monitor que não começa em 0,0 (vários monitores)', () => {
  const t = tela(400, 300);
  const r = acharRegiao({
    tela: { ...t, origemX: 1920, origemY: -300, fisW: 400, fisH: 300 }, janela: recorte(t, 30, 60, 100, 80),
    candidatos: [{ nome: 'visivel', x: 1950, y: -236, w: 100, h: 80, raio: 24 }]
  });
  assert.deepEqual([r.x, r.y], [1950, -240]);
});

test('imagem lisa (sem detalhes): não conclui', () => {
  const lisa = { w: 100, h: 80, data: Buffer.alloc(100 * 80 * 4, 40) };
  assert.equal(acharRegiao({ tela: { ...lisa, origemX: 0, origemY: 0, fisW: 100, fisH: 80 }, janela: lisa, candidatos: [{ nome: 'a', x: 0, y: 0, w: 100, h: 80, raio: 4 }] }), null);
});

test('integração: o controle passa a usar a posição medida pela imagem', async () => {
  const FONTE = { id: 'window:5:0', name: 'Jogo' };
  const t = tela(1000, 500), lim = { x: 100, y: 50, w: 400, h: 300 };
  const log = [], sender = { isDestroyed: () => false, send() {} };
  const handlers = {}, ons = {};
  const c = controleInput({
    ipcMain: { handle: (n, f) => { handlers[n] = f; }, on: (n, f) => { ons[n] = f; } },
    dialog: { showMessageBox: async () => ({ response: 0 }) },
    screen: {
      getAllDisplays: () => [{ id: 7, bounds: { x: 0, y: 0, width: 1000, height: 500 }, scaleFactor: 1 }],
      getPrimaryDisplay: () => ({ id: 7, bounds: { x: 0, y: 0, width: 1000, height: 500 }, scaleFactor: 1 }),
      getDisplayNearestPoint: () => ({ id: 7, bounds: { x: 0, y: 0, width: 1000, height: 500 }, scaleFactor: 1 }),
      dipToScreenRect: (w, r) => ({ x: r.x, y: r.y, width: r.width, height: r.height })
    },
    BrowserWindow: null, doSite: ev => !!ev.senderFrame, registrar: () => {},
    injetor: {
      disponivel: () => true,
      candidatosJanela: () => ({ visivel: lim, total: null, cliente: { x: 100, y: 81, w: 400, h: 269 } }),
      limitesJanela: () => lim, mover: (x, y) => log.push(['mover', x, y]), botao() {}, roda() {}, tecla() {}, emFoco: () => true, focar() {}
    },
    gancho: { disponivel: () => true, UiohookKey: { Ctrl: 29, CtrlRight: 3613, Alt: 56, AltRight: 3640, Shift: 42, ShiftRight: 54, C: 46 }, uio: { on() {} }, usar: () => true, soltar() {} },
    obterFonte: () => FONTE, obterJanela: () => null,
    lerQuadros: async () => ({ tela: t, janela: recorte(t, 100, 81, 400, 269) })   // o vídeo mostra só o conteúdo (sem barra de título)
  });
  const e = { sender, senderFrame: { url: 'https://nx-site-psi.vercel.app/' } };
  const aut = await handlers['nx:controle-autorizar'](e, { id: 'u1', nome: 'Maria' }); assert.equal(aut.ok, true, JSON.stringify(aut));
  ons['nx:controle-evento'](e, 'u1', { t: 'm', x: 0, y: 0 });      // dispara a calibração em segundo plano
  await new Promise(r => setTimeout(r, 50));
  log.length = 0;
  ons['nx:controle-evento'](e, 'u1', { t: 'm', x: 0, y: 0 });
  assert.deepEqual(log[0], ['mover', 100, 81]);                    // antes caía em 100,50 (31 px acima)
  ons['nx:controle-evento'](e, 'u1', { t: 'm', x: 1, y: 1 });
  assert.deepEqual(log[1], ['mover', 499, 349]);
  c.parar('teste');
});
