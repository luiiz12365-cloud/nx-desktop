// Apertar pra falar em QUALQUER lugar (mesmo com o NX+ minimizado ou com um jogo em primeiro plano).
// Usa um "gancho" global de teclado e mouse (uiohook-napi).
//
// Privacidade: o gancho só fica ligado enquanto o site pede uma tecla (ou está aprendendo uma),
// nenhuma tecla é registrada em log, e o site só recebe "apertou / soltou" da tecla escolhida,
// nunca o que a pessoa digita nos outros programas.
//
// Como o site conversa com este módulo (via window.nxDesktop, ver preload-site.js):
//   nxDesktop.pttTecla('F8')        define a tecla. Aceita teclado ('KeyV', 'F8', 'Space', 'NumpadAdd'...),
//                                   botão do mouse ('Mouse3' = meio, 'Mouse4', 'Mouse5'...) e combinações
//                                   ('ControlLeft+KeyV'). null/'' desliga. Retorna {ok, tecla, rotulo}.
//   nxDesktop.pttAprender()         a próxima tecla/botão apertado em qualquer lugar vira a tecla do PTT.
//                                   O resultado chega em nxDesktop.aoPttAprendida(fn) -> {ok, tecla, rotulo}.
//                                   nxDesktop.pttAprender(false) cancela.
//   nxDesktop.aoPtt(fn)             fn(true) quando aperta a tecla e fn(false) quando solta.
// Os nomes das teclas seguem o KeyboardEvent.code do navegador, então o que o site já usa no web serve igual.
const { ipcMain, app, BrowserWindow } = require('electron');

const gancho = require('./gancho');   // gancho compartilhado com o controle remoto (liga/desliga por contagem de usuários)
const { uio, UiohookKey } = gancho;

// ---------- nomes das teclas (código do uiohook -> KeyboardEvent.code) ----------
const RENOMEAR = {
  Ctrl: 'ControlLeft', CtrlRight: 'ControlRight', Alt: 'AltLeft', AltRight: 'AltRight',
  Shift: 'ShiftLeft', ShiftRight: 'ShiftRight', Meta: 'MetaLeft', MetaRight: 'MetaRight',
  // teclado numérico com NumLock desligado
  NumpadEnd: 'Numpad1', NumpadArrowDown: 'Numpad2', NumpadPageDown: 'Numpad3', NumpadArrowLeft: 'Numpad4',
  NumpadArrowRight: 'Numpad6', NumpadHome: 'Numpad7', NumpadArrowUp: 'Numpad8', NumpadPageUp: 'Numpad9',
  NumpadInsert: 'Numpad0', NumpadDelete: 'NumpadDecimal'
};
const NOME_POR_CODIGO = new Map();
for (const [nome, codigo] of Object.entries(UiohookKey)) {
  let dom = RENOMEAR[nome] || nome;
  if (/^[A-Z]$/.test(nome)) dom = 'Key' + nome;
  else if (/^[0-9]$/.test(nome)) dom = 'Digit' + nome;
  NOME_POR_CODIGO.set(codigo, dom);
}
// teclas que o navegador conhece mas a tabela do uiohook não traz. Os códigos são os do próprio uiohook no Windows
// (ele identifica pela tecla virtual: a \ do ABNT2 / "<>" do ISO, que o navegador chama de IntlBackslash, chega como 0x0E46).
const EXTRAS = [
  [0x0E46, 'IntlBackslash'], [0x007D, 'IntlYen'], [0x0E45, 'Pause'], [0x0E5D, 'ContextMenu'], [0x0E0D, 'NumpadEqual'],
  [0xE022, 'MediaPlayPause'], [0xE024, 'MediaStop'], [0xE010, 'MediaTrackPrevious'], [0xE019, 'MediaTrackNext'],
  [0xE020, 'AudioVolumeMute'], [0xE030, 'AudioVolumeUp'], [0xE02E, 'AudioVolumeDown'],
  [0xE06A, 'BrowserBack'], [0xE069, 'BrowserForward'], [0xE032, 'BrowserHome']
];
for (const [codigo, dom] of EXTRAS) if (!NOME_POR_CODIGO.has(codigo)) NOME_POR_CODIGO.set(codigo, dom);
const nomeDaTecla = codigo => NOME_POR_CODIGO.get(codigo) || 'Tecla' + codigo; // tecla fora da tabela ainda funciona

const CONHECIDAS = new Map(); // minúsculo -> nome certo
for (const n of NOME_POR_CODIGO.values()) CONHECIDAS.set(n.toLowerCase(), n);

const APELIDOS = {
  control: 'ControlLeft', ctrl: 'ControlLeft', alt: 'AltLeft', shift: 'ShiftLeft', meta: 'MetaLeft', win: 'MetaLeft',
  windows: 'MetaLeft', esc: 'Escape', ' ': 'Space', espaco: 'Space', 'espaço': 'Space'
};

// aceita o que o site mandar e devolve a lista de teclas normalizadas (ou null se algo não existe)
function normalizar(entrada) {
  const partes = Array.isArray(entrada) ? entrada : String(entrada).split('+');
  if (!partes.length || partes.length > 4) return null;
  const lista = [];
  for (let t of partes) {
    t = String(t);
    let nome = t === ' ' ? 'Space' : null;
    const limpo = t.trim();
    if (!nome && limpo) {
      const baixo = limpo.toLowerCase();
      if (/^mouse[3-9]$/.test(baixo)) nome = 'Mouse' + baixo.slice(5);
      else if (/^tecla\d+$/.test(baixo)) nome = 'Tecla' + baixo.slice(5);
      else if (CONHECIDAS.has(baixo)) nome = CONHECIDAS.get(baixo);
      else if (APELIDOS[baixo]) nome = APELIDOS[baixo];
      else if (/^[a-z]$/.test(baixo)) nome = 'Key' + baixo.toUpperCase();
      else if (/^[0-9]$/.test(baixo)) nome = 'Digit' + baixo;
    }
    if (!nome) return null;
    if (!lista.includes(nome)) lista.push(nome);
  }
  return lista;
}

// texto bonito para mostrar na tela
const ROTULOS = {
  ControlLeft: 'Ctrl', ControlRight: 'Ctrl direito', AltLeft: 'Alt', AltRight: 'Alt direito (AltGr)',
  ShiftLeft: 'Shift', ShiftRight: 'Shift direito', MetaLeft: 'Windows', MetaRight: 'Windows direito',
  Space: 'Espaço', Escape: 'Esc', Enter: 'Enter', Backspace: 'Backspace', Tab: 'Tab', CapsLock: 'Caps Lock',
  ArrowUp: 'Seta ↑', ArrowDown: 'Seta ↓', ArrowLeft: 'Seta ←', ArrowRight: 'Seta →',
  PageUp: 'Page Up', PageDown: 'Page Down', PrintScreen: 'Print Screen', ScrollLock: 'Scroll Lock', NumLock: 'Num Lock',
  IntlBackslash: '\\', Backquote: '`', Minus: '-', Equal: '=', Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'",
  BracketLeft: '[', BracketRight: ']', Backslash: '\\',
  NumpadAdd: 'Num +', NumpadSubtract: 'Num -', NumpadMultiply: 'Num *', NumpadDivide: 'Num /',
  NumpadDecimal: 'Num ,', NumpadEnter: 'Num Enter', Mouse3: 'Botão do meio do mouse'
};
function rotuloUma(n) {
  if (ROTULOS[n]) return ROTULOS[n];
  if (/^Key[A-Z]$/.test(n)) return n.slice(3);
  if (/^Digit\d$/.test(n)) return n.slice(5);
  if (/^Numpad\d$/.test(n)) return 'Num ' + n.slice(6);
  if (/^Mouse\d$/.test(n)) return 'Botão ' + n.slice(5) + ' do mouse';
  return n;
}
const rotulo = lista => lista.map(rotuloUma).join(' + ');

// ---------- o módulo ----------
module.exports = function pttGlobal({ doSite, registrar }) {
  let teclas = [];            // teclas exigidas para "estar falando"
  let alvo = null;            // página do site que recebe os avisos
  let falando = false;        // último estado enviado ao site
  let ligado = false;         // gancho global ligado?
  let ouvintesFeitos = false;
  let aprendendo = null;      // { desde, acorde: [], timer }
  const abertas = new Set();  // teclas/botões apertados agora

  const enviar = (canal, dado) => {
    if (alvo && !alvo.isDestroyed()) { try { alvo.send(canal, dado); } catch {} }
  };

  function atualizar() {
    const agora = teclas.length > 0 && teclas.every(t => abertas.has(t));
    if (agora !== falando) { falando = agora; enviar('nx:ptt', agora); diagnostico(agora); }
  }

  // diagnóstico: registra só a tecla do PTT apertando/soltando e como estava a janela do NX+ (limitado, para não encher o log)
  let anotados = 0;
  function diagnostico(apertou) {
    if (anotados >= 200) return;
    anotados++;
    let estado = '?';
    try {
      const w = alvo && !alvo.isDestroyed() && BrowserWindow && BrowserWindow.fromWebContents(alvo);
      if (w) estado = 'foco=' + w.isFocused() + ' minimizada=' + w.isMinimized() + ' visivel=' + w.isVisible();
    } catch {}
    registrar('ptt: ' + (apertou ? 'apertou' : 'soltou') + ' (' + estado + ')');
  }

  function concluirAprendizado(acorde) {
    clearTimeout(aprendendo.timer);
    aprendendo = null;
    teclas = acorde.slice();
    falando = false;
    enviar('nx:ptt-aprendida', { ok: true, tecla: teclas.join('+'), rotulo: rotulo(teclas) });
  }

  function cancelarAprendizado() {
    if (!aprendendo) return;
    clearTimeout(aprendendo.timer);
    aprendendo = null;
    enviar('nx:ptt-aprendida', { ok: false, cancelado: true });
    religar();
  }

  function aoBaixo(nome) {
    if (gancho.veioDoControle(nome)) return;   // quem controla o PC não abre o microfone do dono
    abertas.add(nome);
    if (aprendendo) {
      // ignora o clique/tecla que abriu o "aprender" e os cliques normais do mouse (esquerdo/direito)
      if (Date.now() - aprendendo.desde < 300 || nome === 'Mouse1' || nome === 'Mouse2') return;
      if (!aprendendo.acorde.includes(nome) && aprendendo.acorde.length < 4) aprendendo.acorde.push(nome);
      return;
    }
    atualizar();
  }

  function aoCima(nome) {
    abertas.delete(nome);
    if (aprendendo) {
      // ao soltar, vale o que foi apertado junto (uma tecla só, ou uma combinação)
      if (aprendendo.acorde.length) concluirAprendizado(aprendendo.acorde);
      return;
    }
    atualizar();
  }

  function ligar() {
    if (!uio) return false;
    if (ligado) return true;
    try {
      if (!ouvintesFeitos) {
        uio.on('keydown', e => aoBaixo(nomeDaTecla(e.keycode)));
        uio.on('keyup', e => aoCima(nomeDaTecla(e.keycode)));
        uio.on('mousedown', e => aoBaixo('Mouse' + e.button));
        uio.on('mouseup', e => aoCima('Mouse' + e.button));
        ouvintesFeitos = true;
      }
      if (!gancho.usar('ptt')) throw new Error('gancho indisponível');
      ligado = true;
      registrar('ptt: atalho global ligado');
    } catch (e) {
      registrar('ptt: não consegui ligar o atalho global: ' + e.message);
      return false;
    }
    return true;
  }

  function desligar() {
    if (!ligado) return;
    ligado = false;
    abertas.clear();
    try { gancho.soltar('ptt'); } catch (e) { registrar('ptt: ' + e.message); }
    registrar('ptt: atalho global desligado');
  }

  // liga o gancho só enquanto ele é necessário
  function religar() { if (teclas.length || aprendendo) ligar(); else desligar(); }

  function definir(lista) {
    teclas = lista;
    if (falando) { falando = false; enviar('nx:ptt', false); }
    religar();
  }

  // volta ao zero: chamado quando o site recarrega ou a página cai
  function parar() {
    if (aprendendo) { clearTimeout(aprendendo.timer); aprendendo = null; }
    if (falando) { falando = false; enviar('nx:ptt', false); }
    teclas = [];
    alvo = null;
    desligar();
  }

  ipcMain.handle('nx:ptt-tecla', (e, nome) => {
    if (!doSite(e)) return { ok: false, motivo: 'origem' };
    alvo = e.sender;
    if (nome == null || nome === '') { definir([]); return { ok: true, tecla: null }; }
    if (!uio) return { ok: false, motivo: 'indisponivel' };
    const lista = normalizar(nome);
    if (!lista) return { ok: false, motivo: 'invalida' };
    if (aprendendo) cancelarAprendizado();
    definir(lista);
    registrar('ptt: tecla definida ' + lista.join('+'));   // só o nome da tecla escolhida, nunca o que é digitado
    if (!ligado) return { ok: false, motivo: 'indisponivel' };
    return { ok: true, tecla: lista.join('+'), rotulo: rotulo(lista) };
  });

  ipcMain.on('nx:ptt-aprender', (e, nome) => {
    if (!doSite(e)) return;
    alvo = e.sender;
    if (nome === false || nome === 'cancelar') return cancelarAprendizado();
    if (!uio || !ligar()) return enviar('nx:ptt-aprendida', { ok: false, motivo: 'indisponivel' });
    if (aprendendo) clearTimeout(aprendendo.timer);
    if (falando) { falando = false; enviar('nx:ptt', false); }
    aprendendo = { desde: Date.now(), acorde: [], timer: setTimeout(cancelarAprendizado, 15000) };
  });

  app.on('before-quit', parar);
  // dentro da janela do NX+: diz se este "apertar" é a tecla do PTT vinda do controle remoto
  return { parar, bloquearRemota: nome => teclas.includes(nome) && gancho.veioDoControle(nome) };
};
