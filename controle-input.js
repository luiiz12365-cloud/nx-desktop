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
const { acharRegiao } = require('./calibrar-quadro');
const path = require('path');

const ATALHO = 'Ctrl+Alt+Shift+C';
const BLOQUEADAS = new Set(['MetaLeft', 'MetaRight']); // tecla Windows: evita abrir Iniciar/Executar e sair da janela compartilhada
const LIMITE_MOVE = 240;   // movimentos de mouse por segundo
const LIMITE_TOTAL = 1000; // qualquer evento por segundo

const num = v => typeof v === 'number' && Number.isFinite(v);
const c01 = v => Math.min(1, Math.max(0, v));
// posição real do mouse na tela de quem controla [screenX, screenY, devicePixelRatio]
const posTela = p => Array.isArray(p) && p.length === 3 && p.every(num)
  ? [Math.max(-100000, Math.min(100000, p[0])), Math.max(-100000, Math.min(100000, p[1])), Math.min(10, Math.max(0.1, p[2]))] : null;

// ---------- quem controla está no MESMO PC que transmite? ----------
// Com um mouse só, o app move o cursor, o navegador acha que foi a pessoa e manda a posição de volta: o mouse "anda sozinho",
// e o jogo é puxado pra frente do navegador. Dois indícios (2 dentro de 2,5 s) encerram o controle com o motivo 'mesmo-pc':
//  (a) o cursor real mexeu por outro motivo (não foi o app) e está EXATAMENTE onde o controlador diz que o mouse dele está;
//  (b) o app jogou o cursor longe e o controlador passou a relatar o mouse dele justamente ali (eco).
// Em outro PC nenhum dos dois acontece (as posições não têm relação).
const TOL_PX = 24, LONGE_PX = 32, MEXEU_PX = 6, INDICIOS = 2, JANELA_MS = 2500;
function criarDetector(agora = Date.now) {
  let ultimo = null, anterior = null, cursorAnt = null, indicios = [];
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  return {
    injetou(fis, dip) { ultimo = { fis, dip }; },
    // cursor: { fis, dip } posição real agora; p: [screenX, screenY, dpr] do controlador. true = mesmo PC
    observar(cursor, p) {
      const t = agora();
      const v = { fis: { x: p[0] * p[2], y: p[1] * p[2] }, dip: { x: p[0], y: p[1] } };
      const perto = h => Math.min(dist(v.fis, h.fis), dist(v.dip, h.dip)) <= TOL_PX;
      let indicio = false;
      if (cursor && cursorAnt && perto(cursor) && dist(cursor.fis, cursorAnt.fis) > MEXEU_PX
          && (!ultimo || (dist(cursor.fis, ultimo.fis) > MEXEU_PX && dist(cursor.dip, ultimo.dip) > MEXEU_PX))) indicio = true;   // (a)
      if (!indicio && ultimo && anterior && perto(ultimo)
          && dist(anterior.fis, ultimo.fis) > LONGE_PX && dist(anterior.dip, ultimo.dip) > LONGE_PX) indicio = true;               // (b)
      anterior = v; cursorAnt = cursor;
      if (indicio) indicios.push(t);
      indicios = indicios.filter(x => t - x <= JANELA_MS);
      return indicios.length >= INDICIOS;
    }
  };
}
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// valida e normaliza um evento vindo do site (nunca confia no formato)
function validar(ev) {
  if (!ev || typeof ev !== 'object') return null;
  switch (ev.t) {
    case 'm': {
      if (!num(ev.x) || !num(ev.y)) return null;
      const o = { t: 'm', x: c01(ev.x), y: c01(ev.y) }, p = posTela(ev.p); if (p) o.p = p; return o;
    }
    case 'd': case 'u':
      {
        if (!(Number.isInteger(ev.b) && ev.b >= 0 && ev.b <= 4 && num(ev.x) && num(ev.y))) return null;
        const o = { t: ev.t, b: ev.b, x: c01(ev.x), y: c01(ev.y) }, p = ev.t === 'd' ? posTela(ev.p) : null; if (p) o.p = p; if (ev.r === true) o.r = true; return o;
      }
    case 'w': {
      if (!num(ev.dx) || !num(ev.dy) || !num(ev.x) || !num(ev.y)) return null;
      const lim = v => Math.max(-2000, Math.min(2000, v));
      return { t: 'w', dx: lim(ev.dx), dy: lim(ev.dy), x: c01(ev.x), y: c01(ev.y), ...(ev.r === true && { r: true }) };
    }
    case 'r': {
      if (!num(ev.dx) || !num(ev.dy)) return null;
      const lim = v => Math.max(-2000, Math.min(2000, v));
      return { t: 'r', dx: lim(ev.dx), dy: lim(ev.dy) };
    }
    case 'kd': case 'ku':
      return typeof ev.c === 'string' && Object.prototype.hasOwnProperty.call(TECLAS, ev.c) ? { t: ev.t, c: ev.c } : null;
    default: return null;
  }
}

module.exports = function controleInput(deps) {
  const { ipcMain, dialog, screen, BrowserWindow, doSite, registrar, injetor, gancho, obterFonte, obterJanela, medirFonte, lerQuadros } = deps;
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

  // Qual área da janela é a que aparece no vídeo? Compara o formato (proporção) do quadro realmente capturado com cada candidata.
  function escolherRegiao(c, quadro) {
    const lista = [c.visivel, c.total].filter(Boolean);
    if (!lista.length) return null;
    if (!quadro || lista.length === 1) return lista[0];
    const asp = quadro.w / quadro.h;
    let melhor = lista[0], dif = Infinity;
    for (const r of lista) { const d = Math.abs(r.w / r.h - asp) / asp; if (d < dif - 1e-4) { melhor = r; dif = d; } }   // empate: fica com a área visível
    return melhor;
  }
  function telaDaFonte(fonte) {
    const todas = screen.getAllDisplays();
    let d = todas.find(x => fonte.display_id !== undefined && fonte.display_id !== '' && String(x.id) === String(fonte.display_id));
    if (!d) { const n = Number(String(fonte.id).split(':')[1]); d = Number.isInteger(n) && todas[n] ? todas[n] : screen.getPrimaryDisplay(); }   // sem display_id: usa a ordem da tela
    return d;
  }
  function limitesDaFonte(fonte) {
    if (ehJanela(fonte)) {
      const h = hwndDe(fonte);
      if (injetor.candidatosJanela) {
        const c = injetor.candidatosJanela(h);
        if (!c) return null;
        const ref = c.visivel || c.total, chave = ref.w + 'x' + ref.h;
        const aj = sessao && sessao.ajuste;
        // posição medida pela imagem (a mais confiável): vale enquanto a janela não mudar de tamanho; se mover, acompanha
        if (aj && aj.chave === chave) return { x: ref.x + aj.dx, y: ref.y + aj.dy, w: aj.w, h: aj.h };
        if (sessao) calibrarSePrecisar(fonte, c, chave);
        const r = escolherRegiao(c, sessao && sessao.quadro);
        if (sessao && r) medirSePrecisar(fonte, r);
        return r;
      }
      return injetor.limitesJanela(h);
    }
    const d = telaDaFonte(fonte);
    let r;
    try { r = screen.dipToScreenRect(null, d.bounds); }
    catch { const f = d.scaleFactor || 1; r = { x: d.bounds.x * f, y: d.bounds.y * f, width: d.bounds.width * f, height: d.bounds.height * f }; }
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }
  // calibração por imagem: compara a janela capturada com o monitor para achar o canto exato do quadro (em segundo plano)
  function calibrarSePrecisar(fonte, c, chave) {
    if (!lerQuadros || !sessao) return;
    const s = sessao, espera = (s.falhasCal || 0) < 3 ? 2500 : 15000;   // não fica capturando sem parar se a imagem não ajudar
    if (s.calibrando || Date.now() - (s.calibradoEm || 0) < espera) return;
    s.calibrando = true; s.calibradoEm = Date.now();
    calibrar(s, fonte, c, chave).catch(err => { s.falhasCal = (s.falhasCal || 0) + 1; registrar('controle: calibração: ' + err.message); }).finally(() => { s.calibrando = false; });
  }
  async function calibrar(s, fonte, c, chave) {
    const ref = c.visivel || c.total;
    const cx = Math.round(ref.x + ref.w / 2), cy = Math.round(ref.y + ref.h / 2);
    let dip = { x: cx, y: cy };
    try { if (screen.screenToDipPoint) dip = screen.screenToDipPoint({ x: cx, y: cy }); } catch {}
    const d = screen.getDisplayNearestPoint ? screen.getDisplayNearestPoint(dip) : screen.getPrimaryDisplay();
    let tr;
    try { tr = screen.dipToScreenRect(null, d.bounds); }
    catch { const f = d.scaleFactor || 1; tr = { x: d.bounds.x * f, y: d.bounds.y * f, width: d.bounds.width * f, height: d.bounds.height * f }; }
    const rs = [c.visivel, c.total, c.cliente].filter(Boolean);
    const q = await lerQuadros(fonte, {
      displayId: String(d.id), tela: { w: Math.round(tr.width), h: Math.round(tr.height) },
      janela: { w: Math.max(...rs.map(r => r.w)) + 64, h: Math.max(...rs.map(r => r.h)) + 64 }
    });
    if (sessao !== s) return;
    if (!q) { s.falhasCal = (s.falhasCal || 0) + 1; return; }
    const cands = [['visivel', c.visivel], ['total', c.total], ['cliente', c.cliente]].filter(x => x[1]).map(([nome, r]) => ({ nome, ...r, raio: 24 }));
    cands.push({ nome: 'quadro', x: ref.x, y: ref.y, w: q.janela.w, h: q.janela.h, raio: 40 });   // tamanho exato do quadro lido
    const r = acharRegiao({ tela: { ...q.tela, origemX: tr.x, origemY: tr.y, fisW: tr.width, fisH: tr.height }, janela: q.janela, candidatos: cands });
    if (!r) { s.falhasCal = (s.falhasCal || 0) + 1; registrar('controle: calibração por imagem inconclusiva (janela escondida ou sem detalhes)'); return; }
    s.falhasCal = 0; s.ajuste = { chave, dx: r.x - ref.x, dy: r.y - ref.y, w: r.w, h: r.h, nome: r.nome }; janelaCache = null;
    registrar('controle: quadro localizado pela imagem · ' + r.nome + ' ' + r.w + 'x' + r.h + ' · deslocamento ' + s.ajuste.dx + ',' + s.ajuste.dy + ' · confiança ' + r.score.toFixed(2));
  }
  // mede o quadro capturado (uma vez, e de novo se a janela mudar de tamanho); roda em segundo plano, sem travar o mouse
  function medirSePrecisar(fonte, r) {
    if (!medirFonte || !sessao) return;
    const s = sessao, chave = r.w + 'x' + r.h;
    if (s.medindo || s.quadroChave === chave || Date.now() - (s.medidoEm || 0) < 1500) return;
    s.medindo = true; s.medidoEm = Date.now();
    Promise.resolve().then(() => medirFonte(fonte)).then(q => {
      if (sessao !== s || !q) return;
      s.quadro = q; s.quadroChave = chave; janelaCache = null;
      registrar('controle: quadro capturado ' + q.w + 'x' + q.h + ' · área usada ' + chave);
    }).catch(() => {}).finally(() => { s.medindo = false; });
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
    // modo jogo (sem posição): só com a tela inteira; numa janela o clique poderia cair fora dela
    const solto = !ehJanela(sessao.fonte) && !!injetor.moverRelativo;
    const posicionar = () => {
      if (v.r && (solto || v.t === 'u')) return;   // clica/solta onde o cursor já está
      // ponto do pixel sob o ponteiro: o vídeo tem lim.w pixels de largura, então 0..1 vira 0..(w-1) pelo pixel que contém o ponto
      const px = lim.x + Math.min(lim.w - 1, Math.floor(v.x * lim.w)), py = lim.y + Math.min(lim.h - 1, Math.floor(v.y * lim.h));
      if (sessao.detector) {
        let dip = { x: px, y: py };
        try { if (screen.screenToDipPoint) dip = screen.screenToDipPoint({ x: px, y: py }); } catch {}
        sessao.detector.injetou({ x: px, y: py }, dip);
      }
      // Auto-ajuste: depois de mover, confere onde o cursor realmente parou. Diferença grande (2 a 60 px) vira correção fixa (escala do
      // Windows etc.); diferença de 1 px (arredondamento) é corrigida só nesse movimento, para a seta cair exatamente no ponto.
      // Diferenças maiores que 60 px são ignoradas: aí o problema é outro e corrigir pioraria.
      const cal = sessao.cal || (sessao.cal = { x: 0, y: 0 });
      injetor.mover(px - cal.x, py - cal.y);
      const real = injetor.posicao && injetor.posicao();
      if (real) {
        const ex = real.x - px, ey = real.y - py;
        if (Math.abs(ex) <= 60 && Math.abs(ey) <= 60 && (ex || ey)) {
          if (Math.abs(ex) > 1 || Math.abs(ey) > 1) { cal.x = Math.max(-60, Math.min(60, cal.x + ex)); cal.y = Math.max(-60, Math.min(60, cal.y + ey)); injetor.mover(px - cal.x, py - cal.y); }
          else injetor.mover(px - cal.x - ex, py - cal.y - ey);
        }
      }
    };
    switch (v.t) {
      case 'm': posicionar(); break;
      case 'r': {
        if (!solto) break;
        injetor.moverRelativo(v.dx, v.dy);
        const c = injetor.posicao && injetor.posicao();   // não deixa sair da tela que está sendo compartilhada
        if (c) {
          const x = Math.min(lim.x + lim.w - 1, Math.max(lim.x, c.x)), y = Math.min(lim.y + lim.h - 1, Math.max(lim.y, c.y));
          if (x !== c.x || y !== c.y) injetor.mover(x, y);
        }
        break;
      }
      case 'd':
        garantirFoco(); posicionar(); gancho.marcarRemota?.(['Mouse1', 'Mouse3', 'Mouse2', 'Mouse4', 'Mouse5'][v.b]); injetor.botao(v.b, true); sessao.botoes.add(v.b); break;
      case 'u':
        if (!sessao.botoes.has(v.b)) break;   // só solta o que ele mesmo apertou
        posicionar(); injetor.botao(v.b, false); sessao.botoes.delete(v.b); break;
      case 'w': posicionar(); injetor.roda(v.dx, v.dy); break;
      case 'kd': {
        if (BLOQUEADAS.has(v.c) || !garantirFoco()) break;
        const [scan, ext] = TECLAS[v.c];
        gancho.marcarRemota?.(v.c);
        injetor.tecla(scan, ext, true); sessao.teclas.add(v.c); break;
      }
      case 'ku': {
        if (!sessao.teclas.has(v.c)) break;
        const [scan, ext] = TECLAS[v.c];
        injetor.tecla(scan, ext, false); sessao.teclas.delete(v.c); break;
      }
    }
  }

  // posição real do cursor agora (pixels reais e DIP); null se o sistema não informa
  function cursorReal() {
    if (!screen.getCursorScreenPoint) return null;
    try {
      const dip = screen.getCursorScreenPoint();
      let fis = dip;
      try { if (screen.dipToScreenPoint) fis = screen.dipToScreenPoint(dip); } catch {}
      return { fis, dip };
    } catch { return null; }
  }

  function soltarTudo(s) {
    for (const c of [...s.teclas]) { try { const [scan, ext] = TECLAS[c]; injetor.tecla(scan, ext, false); } catch {} }
    for (const b of [...s.botoes]) { try { injetor.botao(b, false); } catch {} }
    s.teclas.clear(); s.botoes.clear();
  }

  // ---------- aviso visível para o dono (não aparece na transmissão) ----------
  function fecharAviso() {
    try { if (aviso && !aviso.isDestroyed()) aviso.close(); } catch {}
    try { if (borda && !borda.isDestroyed()) borda.close(); } catch {}
    aviso = null; borda = null;
  }
  let posAviso = null;      // onde o dono deixou o aviso (vale até fechar o app)
  let borda = null;         // moldura fina em volta da tela enquanto alguém controla
  const pagina = html => 'data:text/html;charset=utf-8,' + encodeURIComponent('<!doctype html><meta charset="utf-8">' + html);

  // só quando a tela inteira está sendo compartilhada; o mouse atravessa tudo e não aparece na transmissão
  function abrirBorda(pausado) {
    const fonte = sessao && sessao.fonte;
    if (!fonte || ehJanela(fonte)) return;
    try {
      const tela = (screen.getAllDisplays ? screen.getAllDisplays() : []).find(t => String(t.id) === String(fonte.display_id)) || screen.getPrimaryDisplay();
      const w = new BrowserWindow({ ...tela.bounds, frame: false, transparent: true, resizable: false, movable: false, focusable: false, skipTaskbar: true, hasShadow: false, show: false,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, devTools: false } });
      w.setAlwaysOnTop(true, 'screen-saver'); w.setIgnoreMouseEvents(true); w.setContentProtection(true);
      borda = w;
      w.once('ready-to-show', () => { if (!w.isDestroyed() && borda === w) w.showInactive(); });
      const cor = pausado ? '113,113,122' : '229,9,20';
      w.loadURL(pagina('<style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}div{position:fixed;inset:0;border:2px solid rgb(' + cor + ');box-shadow:inset 0 0 14px rgba(' + cor + ',.55)}</style><div></div>'));
    } catch (e) { registrar('controle: borda: ' + e.message); borda = null; }
  }

  // cápsula: aberta nos primeiros segundos, depois recolhe (inicial + tempo); abre ao passar o mouse
  function abrirAviso(nome, pausado) {
    fecharAviso();
    if (!BrowserWindow) return;
    abrirBorda(pausado);
    try {
      const d = screen.getPrimaryDisplay(), largura = 520, altura = 48;
      const w = new BrowserWindow({
        width: largura, height: altura, useContentSize: true,
        frame: false, transparent: true, resizable: false, focusable: false, skipTaskbar: true, hasShadow: false, show: false,
        webPreferences: { preload: path.join(__dirname, 'preload-aviso.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, devTools: false }
      });
      w.setAlwaysOnTop(true, 'screen-saver');
      w.setIgnoreMouseEvents(true, { forward: true });    // o mouse atravessa; só a cápsula recebe clique
      w.setContentProtection(true);
      const desde = (sessao && sessao.desde) || Date.now();
      const html = '<style>' +
        'html,body{margin:0;height:100%;overflow:hidden;background:transparent;user-select:none}body{display:flex;justify-content:center;align-items:flex-start}' +
        '#b{display:flex;align-items:center;gap:8px;height:38px;margin-top:2px;padding:0 5px;border-radius:19px;background:#141013;border:1px solid ' + (pausado ? '#52525b' : '#7a1d24') + ';color:#f4f4f5;font:600 12px "Segoe UI",sans-serif;white-space:nowrap;cursor:grab}' +
        '#av{position:relative;width:28px;height:28px;border-radius:50%;display:grid;place-items:center;background:' + (pausado ? '#3f3f46' : '#e50914') + '}' +
        '#av::after{content:"";position:absolute;right:-1px;bottom:-1px;width:8px;height:8px;border-radius:50%;border:2px solid #141013;background:' + (pausado ? '#a1a1aa' : '#ff4b55') + ';animation:p 1.4s infinite}@keyframes p{50%{opacity:.35}}' +
        '#t{color:#a1a1aa;font-variant-numeric:tabular-nums;margin-right:4px}' +
        '.m{display:flex;align-items:center;gap:8px;overflow:hidden;max-width:360px;transition:max-width .3s,opacity .2s}' +
        '#p{font:600 11px "Segoe UI",sans-serif;color:#a1a1aa}' +
        '#s{border:0;border-radius:14px;height:28px;padding:0 13px;background:#e50914;color:#fff;font:700 12px "Segoe UI",sans-serif;cursor:pointer}' +
        '#b.min .m{max-width:0;opacity:0;margin-left:-8px}</style>' +
        '<div id="b" title="Atalho para parar: ' + ATALHO + '"><span id="av">' + esc(Array.from(nome)[0].toUpperCase()) + '</span>' +
        '<span class="m">' + esc(nome) + (pausado ? ' está em pausa' : ' está no controle') + '</span><span id="t"></span>' +
        '<span class="m"><span id="p">' + ATALHO + '</span><button id="s">■ Parar</button></span></div>' +
        '<script>(function(){var b=document.getElementById("b"),s=document.getElementById("s"),t=document.getElementById("t"),dentro=false,vai=false,ox=0,oy=0,recolher;' +
        'function tempo(){var n=Math.floor((Date.now()-' + desde + ')/1000);t.textContent=String(Math.floor(n/60)).padStart(2,"0")+":"+String(n%60).padStart(2,"0");}tempo();setInterval(tempo,1000);' +
        'function depois(){clearTimeout(recolher);recolher=setTimeout(function(){b.classList.add("min");},4000);}depois();' +
        'function set(v){if(v!==dentro){dentro=v;nxAviso.interativo(v);}}' +
        'b.addEventListener("mouseenter",function(){clearTimeout(recolher);b.classList.remove("min");set(true);});' +
        'b.addEventListener("mouseleave",function(){if(!vai){set(false);depois();}});' +
        's.addEventListener("click",function(e){if(e.isTrusted)nxAviso.parar();});' +
        'b.addEventListener("pointerdown",function(e){if(e.button!==0||e.target===s)return;vai=true;ox=e.screenX-window.screenX;oy=e.screenY-window.screenY;b.setPointerCapture(e.pointerId);e.preventDefault();});' +
        'b.addEventListener("pointermove",function(e){if(vai)nxAviso.mover(e.screenX-ox,e.screenY-oy);});' +
        'function fim(){if(!vai)return;vai=false;if(!b.matches(":hover")){set(false);depois();}}' +
        'b.addEventListener("pointerup",fim);b.addEventListener("pointercancel",fim);})();</script>';
      aviso = w;
      w.webContents.once('did-finish-load', () => {
        if (w.isDestroyed() || aviso !== w) return;
        const x = posAviso ? posAviso.x : Math.round(d.bounds.x + d.bounds.width / 2 - largura / 2), y = posAviso ? posAviso.y : d.bounds.y + 8;
        w.setBounds({ x, y, width: largura, height: altura });
        w.showInactive();
      });
      w.loadURL(pagina(html));
    } catch (e) { registrar('controle: aviso: ' + e.message); aviso = null; }
  }
  // arrastar o aviso: só vale se vier da própria janelinha do aviso
  const doAviso = e => aviso && !aviso.isDestroyed() && e.sender === aviso.webContents && e.senderFrame === aviso.webContents.mainFrame;
  ipcMain.on('nx:aviso-interativo', (e, v) => { if (doAviso(e)) try { aviso.setIgnoreMouseEvents(v !== true, { forward: true }); } catch {} });
  ipcMain.on('nx:aviso-parar', e => { if (doAviso(e)) parar('atalho'); });   // botão Parar = mesmo efeito do atalho
  ipcMain.on('nx:aviso-mover', (e, x, y) => {
    if (!doAviso(e) || !num(x) || !num(y)) return;
    try {
      const [lw, lh] = aviso.getSize(), area = screen.getDisplayNearestPoint({ x: Math.round(x), y: Math.round(y) }).workArea;
      const nx = Math.round(Math.min(area.x + area.width - lw, Math.max(area.x, x))), ny = Math.round(Math.min(area.y + area.height - lh, Math.max(area.y, y)));
      aviso.setPosition(nx, ny); posAviso = { x: nx, y: ny };
    } catch {}
  });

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

  // Janela de confirmação do NX+ (processo principal, conteúdo local, sem acesso do site).
  // A resposta só vale se vier DESTA janela (sender e frame conferidos); fechar a janela = recusar.
  // Se não der para abrir a janela, cai na confirmação nativa do Windows (nunca libera sem confirmar).
  function perguntar(pai, nome, info, opcoesNativas) {
    const nativa = () => (pai && !pai.isDestroyed() ? dialog.showMessageBox(pai, opcoesNativas) : dialog.showMessageBox(opcoesNativas)).then(r => r.response === 0);
    if (!BrowserWindow) return nativa();
    return new Promise(resolve => {
      let w, feito = false;
      const fim = ok => {
        if (feito) return; feito = true;
        ipcMain.removeListener('nx:confirmar-controle-resposta', aoResponder);
        try { w && !w.isDestroyed() && w.destroy(); } catch {}
        resolve(ok);
      };
      const daJanela = e => w && !w.isDestroyed() && e.sender === w.webContents && e.senderFrame === w.webContents.mainFrame;
      const aoResponder = (e, ok) => { if (daJanela(e)) fim(ok === true); };
      try {
        w = new BrowserWindow({
          width: 440, height: 520, useContentSize: true, frame: false, parent: pai && !pai.isDestroyed() ? pai : undefined, modal: !!(pai && !pai.isDestroyed()),
          resizable: false, minimizable: false, maximizable: false, fullscreenable: false, title: 'NX+ — Controle interativo',
          backgroundColor: '#00000000', transparent: true, show: false, thickFrame: false,
          webPreferences: { preload: path.join(__dirname, 'preload-confirmar.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, devTools: false }
        });
        w.setMenu(null);
        w.setAlwaysOnTop(true, 'screen-saver');
        w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        w.webContents.on('will-navigate', ev => ev.preventDefault());
        ipcMain.on('nx:confirmar-controle-resposta', aoResponder);
        w.on('closed', () => fim(false));
        w.setMinimumSize(440, 520); w.setMaximumSize(440, 520);
        w.webContents.once('did-finish-load', async () => {           // os textos entram direto pelo app (sem URL), depois a janela aparece
          try {
            await w.webContents.executeJavaScript('window.__nxDados(' + JSON.stringify({ nome, alvo: info.alvo, atalho: info.atalho }) + ')');
            if (w.isDestroyed()) return;
            w.setContentSize(440, 520); w.center(); w.show(); w.focus();
          } catch (err) { registrar('controle: confirmação: ' + err.message); fim(false); }
        });
        w.loadFile(path.join(__dirname, 'confirmar-controle.html')).catch(() => { if (!feito) { fim(false); } });
      } catch (err) {
        registrar('controle: janela de confirmação: ' + err.message);
        feito = true; try { w && !w.isDestroyed() && w.destroy(); } catch {}
        nativa().then(resolve, () => resolve(false));
      }
    });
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
      const permitiu = await perguntar(pai, nome, { alvo: ehJanela(fonte) ? 'a janela "' + fonte.name + '"' : 'a tela inteira', atalho: ATALHO }, opcoes);
      if (!permitiu) return { ok: false, motivo: 'recusado' };
      if (obterFonte() !== fonte) return { ok: false, motivo: 'fonte-mudou' };   // a live mudou enquanto o dono decidia
      if (e.sender.isDestroyed()) return { ok: false, motivo: 'origem' };
      if (!ligarAtalho()) return { ok: false, motivo: 'sem-atalho' };            // sem o atalho de emergência, não libera
      sessao = { desde: Date.now(), id, nome, sender: e.sender, fonte, pausado: false, teclas: new Set(), botoes: new Set(), detector: criarDetector() };
      janelaCache = null;
      if (medirFonte && ehJanela(fonte)) {   // mede o quadro já na autorização (no máximo 1,5 s) para o primeiro movimento já cair no ponto certo
        const s = sessao;
        try {
          const c = injetor.candidatosJanela && injetor.candidatosJanela(hwndDe(fonte));
          const q = await Promise.race([Promise.resolve().then(() => medirFonte(fonte)), new Promise(r => setTimeout(() => r(null), 1500))]);
          if (q && sessao === s && c) { const r = escolherRegiao(c, q); s.quadro = q; s.quadroChave = r.w + 'x' + r.h; registrar('controle: quadro capturado ' + q.w + 'x' + q.h + ' · área usada ' + s.quadroChave); }
        } catch {}
      }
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
    if (++contTotal > LIMITE_TOTAL || (v.t === 'm' && ++contMove > LIMITE_MOVE)) {
      // movimento descartado pelo limite: guarda o ÚLTIMO e aplica logo depois, para o mouse não parar longe de onde o controlador parou
      if (v.t === 'm' && sessao) {
        const alvo = sessao;
        alvo.moveFinal = v;
        if (!alvo.timerMove) alvo.timerMove = setTimeout(() => {
          alvo.timerMove = null;
          const f = alvo.moveFinal; alvo.moveFinal = null;
          if (f && sessao === alvo && !alvo.pausado) { try { aplicar(f); } catch {} }
        }, 60);
      }
      return;
    }
    if (v.t === 'm' && sessao.moveFinal) sessao.moveFinal = null;   // este movimento é mais novo que o guardado
    // controlador no mesmo PC: encerra antes de mexer no cursor ou puxar o jogo pra frente (o site avisa a pessoa)
    if (v.p && (v.t === 'm' || v.t === 'd') && sessao.detector) {
      const c = cursorReal();
      if (c && sessao.detector.observar(c, v.p)) return parar('mesmo-pc');
    }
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
module.exports.criarDetector = criarDetector;
