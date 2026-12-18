// Interface do Controle Interativo em DOM puro, com as variáveis de cor do NX+ (--modal-bg, --text, --line, --mut) e o vermelho #e50914.
// Todo texto vem por textContent (nomes de usuário nunca viram HTML).
const CSS = `
.nxc{font-family:'Plus Jakarta Sans','Segoe UI',sans-serif;color:var(--text,#f4f4f5);background:var(--modal-bg,#111114);border:1px solid var(--line,#26262b);border-radius:14px;padding:14px;max-width:360px}
.nxc h3{margin:0 0 8px;font-size:14px}.nxc small{color:var(--mut,#9a9aa3);font-size:12px}
.nxc-lin{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 0;border-top:1px solid var(--line,#26262b)}
.nxc-lin:first-of-type{border-top:0}.nxc-acoes{display:flex;gap:6px;flex-wrap:wrap}
.nxc button{cursor:pointer;border-radius:9px;padding:7px 12px;font:600 12px inherit;font-family:inherit;border:1px solid var(--line,#26262b);background:transparent;color:inherit}
.nxc button.ok{background:#e50914;border-color:#e50914;color:#fff}.nxc button:hover{filter:brightness(1.15)}.nxc button:disabled{opacity:.6;cursor:default}
.nxc-ativo{border-color:#e50914}`;

const el = (tag, props, ...filhos) => { const n = Object.assign(document.createElement(tag), props); n.append(...filhos); return n; };
const btn = (texto, onclick, cls = '') => el('button', { textContent: texto, onclick, className: cls });
function estilo() { if (!document.getElementById('nxc-css')) document.head.append(el('style', { id: 'nxc-css', textContent: CSS })); }

// Painel de quem transmite: controlador atual (pausar/revogar), fila (aceitar/recusar/bloquear/confiar).
export function montarPainelDono(container, dono) {
  estilo();
  const raiz = el('div', { className: 'nxc' }); container.append(raiz);
  function desenhar(e) {
    raiz.replaceChildren();
    raiz.classList.toggle('nxc-ativo', !!e.ativo);
    raiz.append(el('h3', { textContent: 'Controle interativo' }));
    if (!e.desktop) { raiz.append(el('small', { textContent: 'Disponível só transmitindo pelo app do NX+ no PC.' })); return; }
    if (e.ativo) {
      raiz.append(el('div', { className: 'nxc-lin' }, el('span', { textContent: e.ativo.nome + (e.ativo.pausado ? ' (em pausa)' : ' está controlando') }),
        el('span', { className: 'nxc-acoes' },
          btn(e.ativo.pausado ? 'Devolver a ele' : 'Pausar', () => dono.pausar(!e.ativo.pausado)),
          btn('Revogar', () => dono.revogar(), 'ok'))));
      raiz.append(el('small', { textContent: 'Atalho de emergência no PC: Ctrl+Alt+Shift+C' }));
    }
    if (e.pendente) raiz.append(el('small', { textContent: 'Aguardando sua confirmação no app: ' + e.pendente.nome }));
    if (!e.fila.length && !e.ativo && !e.pendente) raiz.append(el('small', { textContent: 'Nenhum pedido no momento.' }));
    e.fila.forEach((f, i) => raiz.append(el('div', { className: 'nxc-lin' }, el('span', { textContent: (i + 1) + '. ' + f.nome }),
      el('span', { className: 'nxc-acoes' },
        btn('Aceitar', () => dono.aceitar(f.id), 'ok'), btn('Recusar', () => dono.recusar(f.id)),
        btn('Confiar', () => { dono.permissao(f.id, 'confiavel'); dono.recusar(f.id); }),
        btn('Bloquear', () => dono.permissao(f.id, 'bloqueado'))))));
  }
  desenhar(dono.estado());
  return { desenhar, remover: () => raiz.remove() };
}

// Botão de quem assiste: pedir, esperar na fila, sair do controle.
export function montarBotaoEspectador(container, esp) {
  estilo();
  const raiz = el('div', { className: 'nxc' }); container.append(raiz);
  const MOTIVOS = { bloqueado: 'O dono não aceita pedidos seus.', 'sem-desktop': 'Esta live não está no app do PC.', 'fila-cheia': 'A fila está cheia.',
    recusado: 'Pedido recusado.', revogado: 'O dono encerrou o controle.', 'live-encerrada': 'A live acabou.', desistiu: '', 'sem-resposta': 'O dono não respondeu.' };
  function desenhar({ situacao, posicao, motivo }) {
    raiz.replaceChildren(el('h3', { textContent: 'Controle interativo' }));
    raiz.classList.toggle('nxc-ativo', situacao === 'ativo');
    if (situacao === 'ocioso') raiz.append(btn('Pedir controle', () => esp.pedir(), 'ok'));
    if (situacao === 'na-fila') raiz.append(el('small', { textContent: 'Na fila (posição ' + posicao + ')  ' }), btn('Cancelar', () => esp.sair()));
    if (situacao === 'ativo') raiz.append(el('small', { textContent: 'Você controla a tela. Clique no vídeo para usar o teclado.  ' }), btn('Sair', () => esp.sair()));
    if (situacao === 'pausado') raiz.append(el('small', { textContent: 'O dono recuperou o controle por um momento.  ' }), btn('Sair', () => esp.sair()));
    if (motivo && MOTIVOS[motivo]) raiz.append(el('div', {}, el('small', { textContent: MOTIVOS[motivo] })));
  }
  desenhar({ situacao: esp.situacao(), posicao: 0, motivo: null });
  return { desenhar, remover: () => raiz.remove() };
}
