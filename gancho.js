// Gancho global de teclado/mouse (uiohook-napi) compartilhado entre módulos.
// Cada módulo "usa" o gancho com um nome; ele só liga quando alguém usa e desliga quando ninguém mais usa.
let uio = null, UiohookKey = {};
try { ({ uIOhook: uio, UiohookKey } = require('uiohook-napi')); } catch { uio = null; }

const usuarios = new Set();
let ligado = false;

module.exports = {
  uio, UiohookKey,
  disponivel: () => !!uio,
  usar(nome) {
    if (!uio) return false;
    usuarios.add(nome);
    if (!ligado) {
      try { uio.start(); ligado = true; } catch { usuarios.delete(nome); return false; }
    }
    return true;
  },
  soltar(nome) {
    usuarios.delete(nome);
    if (ligado && usuarios.size === 0) { ligado = false; try { uio.stop(); } catch {} }
  }
};
