// Injeção de mouse/teclado no Windows (SendInput) via koffi. Carrega só quando o controle é usado.
// Se o koffi não estiver instalado ou o sistema não for Windows, disponivel() devolve false e o controle fica desligado.
let API = null; // null = ainda não tentou, false = indisponível

function carregar() {
  if (API !== null) return API;
  API = false;
  if (process.platform !== 'win32') return API;
  try {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    let dwm = null; try { dwm = koffi.load('dwmapi.dll'); } catch {}
    const MOUSEINPUT = koffi.struct('MOUSEINPUT', { dx: 'long', dy: 'long', mouseData: 'uint32', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t' });
    const KEYBDINPUT = koffi.struct('KEYBDINPUT', { wVk: 'uint16', wScan: 'uint16', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t' });
    const INPUT_U = koffi.union('INPUT_U', { mi: MOUSEINPUT, ki: KEYBDINPUT });
    const INPUT = koffi.struct('INPUT', { type: 'uint32', u: INPUT_U });
    koffi.struct('POINT', { x: 'long', y: 'long' });
    koffi.struct('RECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' });
    API = {
      tam: koffi.sizeof(INPUT),
      SendInput: user32.func('uint32 SendInput(uint32 cInputs, INPUT *pInputs, int cbSize)'),
      GetSystemMetrics: user32.func('int GetSystemMetrics(int nIndex)'),
      GetCursorPos: user32.func('bool GetCursorPos(_Out_ POINT *lpPoint)'),
      GetWindowRect: user32.func('bool GetWindowRect(intptr_t hWnd, _Out_ RECT *lpRect)'),
      GetClientRect: user32.func('bool GetClientRect(intptr_t hWnd, _Out_ RECT *lpRect)'),
      ClientToScreen: user32.func('bool ClientToScreen(intptr_t hWnd, _Inout_ POINT *lpPoint)'),
      IsIconic: user32.func('bool IsIconic(intptr_t hWnd)'),
      DwmGetWindowAttribute: dwm ? dwm.func('int DwmGetWindowAttribute(intptr_t hwnd, uint32 dwAttribute, _Out_ RECT *pvAttribute, uint32 cbAttribute)') : null,
      IsWindow: user32.func('bool IsWindow(intptr_t hWnd)'),
      GetForegroundWindow: user32.func('intptr_t GetForegroundWindow()'),
      SetForegroundWindow: user32.func('bool SetForegroundWindow(intptr_t hWnd)'),
      ShowWindow: user32.func('bool ShowWindow(intptr_t hWnd, int nCmdShow)')
    };
  } catch { API = false; }
  return API;
}

const MOVE = 0x1, ABS = 0x8000, VIRTUALDESK = 0x4000, WHEEL = 0x800, HWHEEL = 0x1000;
const BOTOES = { // botão do DOM -> [baixo, cima, mouseData]
  0: [0x2, 0x4, 0], 2: [0x8, 0x10, 0], 1: [0x20, 0x40, 0], 3: [0x80, 0x100, 1], 4: [0x80, 0x100, 2]
};

function enviar(input) { const a = carregar(); if (a) a.SendInput(1, [input], a.tam); }
function mouse(flags, dx, dy, dados) {
  enviar({ type: 0, u: { mi: { dx, dy, mouseData: dados >>> 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } } });
}

let metricas = null, metricasEm = 0;
function virtual() {
  const a = carregar();
  if (!metricas || Date.now() - metricasEm > 1000) {
    metricas = { x: a.GetSystemMetrics(76), y: a.GetSystemMetrics(77), w: a.GetSystemMetrics(78), h: a.GetSystemMetrics(79) };
    metricasEm = Date.now();
  }
  return metricas;
}

module.exports = {
  disponivel: () => !!carregar(),
  // pixels reais da tela (todas as telas juntas)
  // O Windows converte 0..65535 em pixel por truncamento (pixel = norm * tamanho / 65536). Por isso o valor certo para cair
  // EXATAMENTE no pixel px é o arredondamento para cima de px * 65536 / tamanho (o antigo px * 65535 / (tamanho - 1) errava até 1 px).
  mover(px, py) {
    const v = virtual();
    const norm = (p, ini, tam) => Math.min(65535, Math.max(0, Math.ceil((p - ini) * 65536 / Math.max(1, tam))));
    mouse(MOVE | ABS | VIRTUALDESK, norm(px, v.x, v.w), norm(py, v.y, v.h), 0);
  },
  // onde o cursor está de verdade agora (pixels reais); null se o Windows não informar
  posicao() {
    const a = carregar(); if (!a) return null;
    const p = {};
    try { return a.GetCursorPos(p) ? { x: p.x, y: p.y } : null; } catch { return null; }
  },
  // movimento relativo (modo jogo): jogos 3D leem o deslocamento, não a posição
  moverRelativo(dx, dy) { mouse(MOVE, Math.round(dx), Math.round(dy), 0); },
  botao(b, baixo) { const d = BOTOES[b]; if (d) mouse(baixo ? d[0] : d[1], 0, 0, d[2]); },
  roda(dx, dy) { // dx/dy no padrão do navegador (dy > 0 = rolar para baixo); no Windows positivo = para cima
    if (dy) mouse(WHEEL, 0, 0, Math.round(-dy * 1.2));
    if (dx) mouse(HWHEEL, 0, 0, Math.round(dx * 1.2));
  },
  tecla(scan, estendida, baixo) {
    enviar({ type: 1, u: { ki: { wVk: 0, wScan: scan, dwFlags: 0x8 | (baixo ? 0 : 0x2) | (estendida ? 0x1 : 0), time: 0, dwExtraInfo: 0 } } });
  },
  // As áreas possíveis da janela: visivel (sem a sombra/bordas invisíveis), total (GetWindowRect) e cliente (só o conteúdo).
  // Qual delas é a que aparece na transmissão depende da versão do Windows/Chromium; o app confere pelo formato do quadro capturado.
  candidatosJanela(hwnd) {
    const a = carregar();
    if (!a || !a.IsWindow(hwnd) || a.IsIconic(hwnd)) return null;
    const rect = r => { const w = r.right - r.left, h = r.bottom - r.top; return w > 0 && h > 0 ? { x: r.left, y: r.top, w, h } : null; };
    let visivel = null, total = null;
    if (a.DwmGetWindowAttribute) { try { const r = {}; if (a.DwmGetWindowAttribute(hwnd, 9 /* DWMWA_EXTENDED_FRAME_BOUNDS */, r, 16) === 0) visivel = rect(r); } catch {} }
    try { const r = {}; if (a.GetWindowRect(hwnd, r)) total = rect(r); } catch {}
    // cliente: só a área de dentro da janela (sem barra de título nem bordas); alguns capturadores mostram só isso
    let cliente = null;
    try {
      const r = {}, p = { x: 0, y: 0 };
      if (a.GetClientRect(hwnd, r) && a.ClientToScreen(hwnd, p)) { const w = r.right - r.left, h = r.bottom - r.top; if (w > 0 && h > 0) cliente = { x: p.x, y: p.y, w, h }; }
    } catch {}
    return visivel || total ? { visivel, total, cliente } : null;
  },
  limitesJanela(hwnd) {
    const c = module.exports.candidatosJanela(hwnd);
    return c ? (c.visivel || c.total) : null;
  },
  emFoco(hwnd) { const a = carregar(); return !!a && a.GetForegroundWindow() === hwnd; },
  focar(hwnd) { const a = carregar(); if (!a) return; if (a.IsIconic(hwnd)) a.ShowWindow(hwnd, 9); a.SetForegroundWindow(hwnd); }
};
