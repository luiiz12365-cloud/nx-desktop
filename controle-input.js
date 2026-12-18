// Controle interativo: um espectador autorizado pelo dono controla o mouse e o teclado do PC de quem transmite.
//
// Regras (todas aplicadas AQUI, no processo principal, e não só no site):
//  - nada é injetado sem o dono confirmar numa janela nativa do app (o site não consegue aprovar sozinho);
//  - um controlador por vez; só vale enquanto há uma live sendo compartilhada pelo app;
//  - só o mesmo site que autorizou envia eventos, e só os do controlador autorizado;
//  - o dono retoma na hora: pausar, revogar (botão no site) ou o atalho global Ctrl+Alt+Shift+C;
//  - a sessão acaba sozinha se o site recarregar, a janela fechar, a fonte mudar ou a live parar;
//  - ao pausar/encerrar, toda tecla e botão que estava pressionado é solto.
//
// API do site (window.nxDesktop, ver preload-site.js):
//   controleDisponivel()               -> { ok, motivo? }
//   controleAutorizar(id, nome)        -> { ok, atalho? , motivo? }  (abre a confirmação nativa)
//   controleEvento(id, ev)             eventos: {t:'m',x,y} {t:'d'|'u',b,x,y} {t:'w',dx,dy,x,y} {t:'kd'|'ku',c}; x,y de 0 a 1
//   controlePausar(true|false)         dono retoma / devolve o controle
//   controleRevogar()                  dono encerra
//   controleFimDaLive()                a live acabou
//   aoControleFim(fn)                  fn({ motivo }) quando a sessão acaba por qualquer motivo
const TECLAS = require('./controle-teclas');

const ATALHO = 'Ctrl+Alt+Shift+C';
const BLOQUEADAS = new Set(['MetaLeft', 'MetaRight']); // tecla Windows: evita abrir Iniciar/Executar e sair da janela compartilhada
const LIMITE_MOVE = 240;   // movimentos de mouse por segundo
const LIMITE_TOTAL = 1000; // qualquer evento por segundo

const num = v => typeof v === 'number' && Number.isFinite(v);
const c01 = v => Math.min(1, Math.max(0, v));
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// valida e normaliza um evento vindo do site (nunca confia no formato)
function validar(ev) {
  if (!ev || typeof ev !== 'object') return null;
  switch (ev.t) {
    case 'm': return num(ev.x) && num(ev.y) ? { t: 'm', x: c01(ev.x), y: c01(ev.y) } : null;
    case 'd': case 'u':
      return Number.isInteger(ev.b) && ev.b >= 0 && ev.b <= 4 && num(ev.x) && num(ev.y)
        ? { t: ev.t, b: ev.b, x: c01(ev.x), y: c01(ev.y) } : null;
    case 'w': {
      if (!num(ev.dx) || !num(ev.dy) || !num(ev.x) || !num(ev.y)) return null;
      const lim = v => Math.max(-2000, Math.min(2000, v));
      return { t: 'w', dx: lim(ev.dx), dy: lim(ev.dy), x: c01(ev.x), y: c01(ev.y) };
    }
    case 'kd': case 'ku':
      return typeof ev.c === 'string' && Object.prototype.hasOwnProperty.call(TECLAS, ev.c) ? { t: ev.t, c: ev.c } : null;
    default: return null;
  }
}

module.exports = function controleInput(deps) {
  const { ipcMain, dialog, screen, BrowserWindow, doSite, registrar, injetor, gancho, obterFonte, obterJanela } = deps;
  let sessao = null;        // { id, nome, sender, fonte, pausado, teclas:Set, botoes:Set }
  let autorizando = false;
  let aviso = null;         // janelinha "X está controlando" (fora da captura)
  let janelaCache = null, janelaCacheEm = 0, focoEm = 0;
  let janela1s = 0, contMove = 0, contTotal = 0;
  const modsAbertos = new Set();
  let ouvintesFeitos = false;

  // ---------- fonte compartilhada -> retângulo em pixels reais ----------
  const hwndDe = fonte => Number(String(fonte.id).split(':')[1]);
  const ehJanela = fonte => String(fonte.id).startsWith('window:');

  function limitesDaFonte(fonte) {
    if (ehJanela(fonte)) return injetor.limitesJanela(hwndDe(fonte));
    const d = screen.getAllDisplays().find(x => String(x.id) === String(fonte.display_id)) || screen.getPrimaryDisplay();
    let r;
    try { r = screen.dipToScreenRect(null, d.bounds); }
    catch { const f = d.scaleFactor || 1; r = { x: d.bounds.x * f, y: d.bounds.y * f, width: d.bounds.width * f, height: d.bounds.height * f }; }
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }
  function limites() {
    const agora = Date.now();
    if (!janelaCache || agora - janelaCacheEm > 200) { janelaCache = limitesDaFonte(sessao.fonte); janelaCacheEm = agora; }
    return janelaCache;
  }
  function garantirFoco() {
    if (!ehJanela(sessao.fonte)) return true;
    const h = hwndDe(sessao.fonte);
    if (injetor.emFoco(h)) return true;
    if (Date.now() - focoEm > 500) { focoEm = Date.now(); injetor.focar(h); }
    return injetor.emFoco(h);
  }

  // ---------- aplicar um evento já validado ----------
  function aplicar(v) {
    const lim = limites();
    if (!lim) return parar('fonte-indisponivel');
    const posicionar = () => injetor.mover(Math.round(lim.x + v.x * (lim.w - 1)), Math.round(lim.y + v.y * (lim.h - 1)));
    switch (v.t) {
      case 'm': posicionar(); break;
      case 'd':
        garantirFoco(); posicionar(); injetor.botao(v.b, true); sessao.botoes.add(v.b); break;
      case 'u':
        if (!sessao.botoes.has(v.b)) break;   // só solta o que ele mesmo apertou
        posicionar(); injetor.botao(v.b, false); sessao.botoes.delete(v.b); break;
      case 'w': posicionar(); injetor.roda(v.dx, v.dy); break;
      case 'kd': {
        if (BLOQUEADAS.has(v.c) || !garantirFoco()) break;
        const [scan, ext] = TECLAS[v.c];
        injetor.tecla(scan, ext, true); sessao.teclas.add(v.c); break;
      }
      case 'ku': {
        if (!sessao.teclas.has(v.c)) break;
        const [scan, ext] = TECLAS[v.c];
        injetor.tecla(scan, ext, false); sessao.teclas.delete(v.c); break;
      }
    }
  }

  function soltarTudo(s) {
    for (const c of [...s.teclas]) { try { const [scan, ext] = TECLAS[c]; injetor.tecla(scan, ext, false); } catch {} }
    for (const b of [...s.botoes]) { try { injetor.botao(b, false); } catch {} }
    s.teclas.clear(); s.botoes.clear();
  }

  // ---------- aviso visível para o dono (não aparece na transmissão) ----------
  function fecharAviso() { try { if (aviso && !aviso.isDestroyed()) aviso.close(); } catch {} aviso = null; }
  function abrirAviso(nome, pausado) {
    fecharAviso();
    if (!BrowserWindow) return;
    try {
      const d = screen.getPrimaryDisplay();
      const w = new BrowserWindow({
        width: 520, height: 44, x: Math.round(d.bounds.x + d.bounds.width / 2 - 260), y: d.bounds.y + 8,
        frame: false, transparent: true, resizable: false, focusable: false, skipTaskbar: true, hasShadow: false, show: false
      });
      w.setAlwaysOnTop(true, 'screen-saver');
      w.setIgnoreMouseEvents(true);
      w.setContentProtection(true);
      const html = '<body style="margin:0;display:grid;place-items:center;height:100vh;font:600 13px Segoe UI,sans-serif;color:#fff">' +
        '<div style="padding:10px 18px;border-radius:12px;background:' + (pausado ? '#3a3a40' : '#e50914') + ';border:1px solid #0008">' +
        esc(nome) + (pausado ? ' está em pausa' : ' está controlando seu PC') + ' · parar: ' + ATALHO + '</div>';
      w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
      w.once('ready-to-show', () => { try { w.showInactive(); } catch {} });
      aviso = w;
    } catch (e) { registrar('controle: aviso: ' + e.message); aviso = null; }
  }

  // ---------- atalho de emergência (físico, global) ----------
  function ligarAtalho() {
    if (!gancho.usar('controle')) return false;
    if (!ouvintesFeitos) {
      const K = gancho.UiohookKey;
      const ctrl = [K.Ctrl, K.CtrlRight], alt = [K.Alt, K.AltRight], shift = [K.Shift, K.ShiftRight];
      const tem = lista => lista.some(k => k !== undefined && modsAbertos.has(k));
      gancho.uio.on('keydown', e => {
        modsAbertos.add(e.keycode);
        if (sessao && e.keycode === K.C && tem(ctrl) && tem(alt) && tem(shift)) parar('atalho');
      });
      gancho.uio.on('keyup', e => { modsAbertos.delete(e.keycode); });
      ouvintesFeitos = true;
    }
    return true;
  }

  // ---------- ciclo de vida ----------
  function parar(motivo) {
    if (!sessao) return;
    const s = sessao; sessao = null;
    soltarTudo(s);
    fecharAviso();
    try { gancho.soltar('controle'); } catch {}
    modsAbertos.clear();
    try { if (s.sender && !s.sender.isDestroyed()) s.sender.send('nx:controle-fim', { motivo }); } catch {}
    registrar('controle: encerrado (' + motivo + ')');
  }

  async function autorizar(e, dados) {
    if (!doSite(e)) return { ok: false, motivo: 'origem' };
    const id = dados && typeof dados.id === 'string' ? dados.id.slice(0, 64) : '';
    const nome = dados && typeof dados.nome === 'string' ? dados.nome.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40) : '';
    if (!id || !nome) return { ok: false, motivo: 'invalido' };
    if (!injetor.disponivel() || !gancho.disponivel()) return { ok: false, motivo: 'indisponivel' };
    const fonte = obterFonte();
    if (!fonte) return { ok: false, motivo: 'sem-live' };
    if (sessao || autorizando) return { ok: false, motivo: 'ocupado' };
    autorizando = true;
    try {
      if (!limitesDaFonte(fonte)) return { ok: false, motivo: 'fonte-indisponivel' };
      const opcoes = {
        type: 'warning', title: 'NX+ — Controle interativo', noLink: true, defaultId: 1, cancelId: 1,
        buttons: ['Permitir controle', 'Recusar'],
        message: nome + ' quer controlar o mouse e o teclado do seu computador.',
        detail: 'Isso vale para ' + (ehJanela(fonte) ? 'a janela "' + fonte.name + '"' : 'a tela inteira') + ' que você está transmitindo.\n\n' +
          'Você retoma o controle quando quiser: botão Revogar no NX+ ou o atalho ' + ATALHO + '.'
      };
      const pai = obterJanela && obterJanela();
      // NX+ minimizado (ex.: jogando): a confirmação é filha da janela e ficaria escondida; traz tudo para a frente
      if (pai && !pai.isDestroyed()) { try { if (pai.isMinimized()) pai.restore(); pai.show(); pai.focus(); } catch {} }
      const r = await (pai && !pai.isDestroyed() ? dialog.showMessageBox(pai, opcoes) : dialog.showMessageBox(opcoes));
      if (r.response !== 0) return { ok: false, motivo: 'recusado' };
      if (obterFonte() !== fonte) return { ok: false, motivo: 'fonte-mudou' };   // a live mudou enquanto o dono decidia
      if (e.sender.isDestroyed()) return { ok: false, motivo: 'origem' };
      if (!ligarAtalho()) return { ok: false, motivo: 'sem-atalho' };            // sem o atalho de emergência, não libera
      sessao = { id, nome, sender: e.sender, fonte, pausado: false, teclas: new Set(), botoes: new Set() };
      janelaCache = null;
      abrirAviso(nome, false);
      registrar('controle: autorizado');
      return { ok: true, atalho: ATALHO };
    } finally { autorizando = false; }
  }

  function evento(e, id, ev) {
    if (!sessao || sessao.pausado || !doSite(e) || e.sender !== sessao.sender || id !== sessao.id) return;
    const v = validar(ev);
    if (!v) return;
    const agora = Date.now();
    if (agora - janela1s >= 1000) { janela1s = agora; contMove = 0; contTotal = 0; }
    if (++contTotal > LIMITE_TOTAL || (v.t === 'm' && ++contMove > LIMITE_MOVE)) return;
    try { aplicar(v); } catch (err) { registrar('controle: ' + err.message); parar('erro'); }
  }

  ipcMain.handle('nx:controle-disponivel', e => {
    if (!doSite(e)) return { ok: false, motivo: 'origem' };
    if (!injetor.disponivel() || !gancho.disponivel()) return { ok: false, motivo: 'indisponivel' };
    return obterFonte() ? { ok: true } : { ok: false, motivo: 'sem-live' };
  });
  ipcMain.handle('nx:controle-autorizar', (e, dados) => autorizar(e, dados));
  ipcMain.on('nx:controle-evento', (e, id, ev) => evento(e, id, ev));
  ipcMain.on('nx:controle-pausar', (e, pausar) => {
    if (!sessao || !doSite(e) || e.sender !== sessao.sender) return;
    sessao.pausado = !!pausar;
    if (sessao.pausado) soltarTudo(sessao);
    abrirAviso(sessao.nome, sessao.pausado);
  });
  ipcMain.on('nx:controle-revogar', e => { if (doSite(e) && sessao && e.sender === sessao.sender) parar('dono'); });

  return { parar, ativo: () => !!sessao };
};
module.exports.validar = validar;
