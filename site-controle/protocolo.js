// Protocolo do Controle Interativo (igual no navegador e no servidor).
// Eventos (x e y de 0 a 1, relativos ao conteúdo do vídeo):
//   {t:'m',x,y} mover · {t:'d'|'u',b,x,y} botão (0 esq, 1 meio, 2 dir, 3 voltar, 4 avançar) · {t:'w',dx,dy,x,y} roda
//   {t:'kd'|'ku',c} tecla (KeyboardEvent.code)
export const NIVEIS = ['pedir', 'confiavel', 'bloqueado'];   // permissão individual que o dono dá a cada usuário
export const MAX_FILA = 10;

const num = v => typeof v === 'number' && Number.isFinite(v);
const c01 = v => Math.min(1, Math.max(0, v));
const lim = (v, m) => Math.max(-m, Math.min(m, v));

export function validarEvento(ev) {
  if (!ev || typeof ev !== 'object') return null;
  switch (ev.t) {
    case 'm': return num(ev.x) && num(ev.y) ? { t: 'm', x: c01(ev.x), y: c01(ev.y) } : null;
    case 'd': case 'u':
      return Number.isInteger(ev.b) && ev.b >= 0 && ev.b <= 4 && num(ev.x) && num(ev.y) ? { t: ev.t, b: ev.b, x: c01(ev.x), y: c01(ev.y) } : null;
    case 'w': return num(ev.dx) && num(ev.dy) && num(ev.x) && num(ev.y) ? { t: 'w', dx: lim(ev.dx, 2000), dy: lim(ev.dy, 2000), x: c01(ev.x), y: c01(ev.y) } : null;
    case 'kd': case 'ku': return typeof ev.c === 'string' && /^[A-Za-z0-9]{1,20}$/.test(ev.c) ? { t: ev.t, c: ev.c } : null;
    default: return null;
  }
}

// posição do ponteiro -> coordenadas 0..1 do conteúdo do vídeo (considera as faixas pretas do object-fit: contain)
export function mapearPonteiro(clientX, clientY, rect, videoW, videoH) {
  if (!videoW || !videoH || !rect.width || !rect.height) return null;
  const escala = Math.min(rect.width / videoW, rect.height / videoH);
  const w = videoW * escala, h = videoH * escala;
  const x = (clientX - rect.left - (rect.width - w) / 2) / w;
  const y = (clientY - rect.top - (rect.height - h) / 2) / h;
  return { x: c01(x), y: c01(y), dentro: x >= 0 && x <= 1 && y >= 0 && y <= 1 };
}
