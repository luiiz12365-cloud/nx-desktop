// Apertar pra falar GLOBAL: funciona com o NX+ minimizado ou com outra janela/jogo em foco.
// O teclado só é escutado enquanto o site pede (microfone ligado no modo Push to Talk),
// e o site só fica sabendo se a tecla escolhida foi apertada ou solta: nenhuma outra tecla sai daqui.
const { app, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

module.exports = function pttGlobal({ doSite, registrar }) {
  let lib = null, ligado = false, web = null, tecla = null, alvo = null, segurando = false, ultima = null;

  // teclas que mudam de lugar conforme o teclado: o app aprende quando são apertadas dentro dele
  const arquivo = () => path.join(app.getPath('userData'), 'ptt-teclas.json');
  let aprendidas = null;
  const lerAprendidas = () => {
    if (!aprendidas) { try { aprendidas = JSON.parse(fs.readFileSync(arquivo(), 'utf8')); } catch { aprendidas = {}; } }
    return aprendidas;
  };

  // nome que o site usa (KeyboardEvent.code) -> código da biblioteca
  function codigo(nome) {
    const salvo = lerAprendidas()[nome];
    if (salvo) return salvo;
    const K = lib.UiohookKey;
    const especiais = {
      ControlLeft: K.Ctrl, ControlRight: K.CtrlRight, ShiftLeft: K.Shift, ShiftRight: K.ShiftRight,
      AltLeft: K.Alt, AltRight: K.AltRight, MetaLeft: K.Meta, MetaRight: K.MetaRight, IntlBackslash: 0x0E46
    };
    return especiais[nome] ?? K[nome.replace(/^Key|^Digit/, '')] ?? null;
  }

  const avisar = apertada => {
    if (segurando === apertada) return;   // tecla segurada repete sozinha: só avisa quando muda
    segurando = apertada;
    if (web && !web.isDestroyed()) web.send('nx:ptt', apertada);
  };

  function carregar() {
    if (lib) return;
    const m = require('uiohook-napi');
    m.uIOhook.on('keydown', e => { ultima = { cod: e.keycode, em: Date.now() }; if (e.keycode === alvo) avisar(true); });
    m.uIOhook.on('keyup', e => { if (e.keycode === alvo) avisar(false); });
    lib = m;
  }

  function parar() {
    avisar(false);
    tecla = alvo = ultima = null;
    if (!ligado) return;
    ligado = false;
    try { lib.uIOhook.stop(); } catch (e) { registrar('ptt: ' + e.message); }
  }

  // nome = tecla escolhida (ex.: "KeyV"); null = desligar
  ipcMain.handle('nx:ptt-tecla', (e, nome) => {
    if (!doSite(e)) return false;
    if (typeof nome !== 'string' || !nome) { parar(); return true; }
    try {
      carregar();
      avisar(false);
      web = e.sender; tecla = nome; alvo = codigo(nome);
      if (!alvo) registrar('ptt: tecla sem código: ' + nome);
      if (!ligado) { lib.uIOhook.start(); ligado = true; }
      return !!alvo;
    } catch (err) {
      registrar('ptt: ' + err.message);
      return false;
    }
  });

  ipcMain.on('nx:ptt-aprender', (e, nome) => {
    if (!doSite(e) || nome !== tecla || /^(Key|Digit)/.test(nome)) return;
    setTimeout(() => {
      if (nome !== tecla || !ultima || Date.now() - ultima.em > 600 || ultima.cod === alvo) return;
      alvo = ultima.cod;
      lerAprendidas()[nome] = alvo;
      try { fs.writeFileSync(arquivo(), JSON.stringify(aprendidas)); } catch (err) { registrar('ptt: ' + err.message); }
    }, 100);
  });

  app.on('will-quit', parar);
  return { parar };
};
