// Ponte entre o app e o site: só o que o site precisa para pegar o som de uma janela.
const { contextBridge, ipcRenderer } = require('electron');
let ouvinte = null, ouvintePtt = null, ouvinteAprendida = null, ouvinteControleFim = null, ouvinteFonteFechada = null;
ipcRenderer.on('nx:fonte-fechada', () => { if (ouvinteFonteFechada) ouvinteFonteFechada(); });
ipcRenderer.on('nx:ptt', (e, apertada) => { if (ouvintePtt) ouvintePtt(apertada); });
ipcRenderer.on('nx:ptt-aprendida', (e, r) => { if (ouvinteAprendida) ouvinteAprendida(r); });
ipcRenderer.on('nx:som', (e, dados) => { if (ouvinte) ouvinte(dados); });
ipcRenderer.on('nx:controle-fim', (e, r) => { if (ouvinteControleFim) ouvinteControleFim(r); });
contextBridge.exposeInMainWorld('nxDesktop', {
  tituloJanela: () => ipcRenderer.invoke('nx:titulo-janela'),
  tipoDeFonte: tipo => ipcRenderer.send('nx:tipo-fonte', tipo),   // 'screen' ou 'window': o seletor mostra só esse tipo
  somDaJanela: () => ipcRenderer.invoke('nx:som-janela'),
  aoReceberSom: fn => { ouvinte = fn; },
  pararSom: () => ipcRenderer.send('nx:som-parar'),
  // apertar pra falar fora do app
  pttTecla: nome => ipcRenderer.invoke('nx:ptt-tecla', nome),
  pttAprender: nome => ipcRenderer.send('nx:ptt-aprender', nome),   // pttAprender(false) cancela
  aoPtt: fn => { ouvintePtt = fn; },                                // fn(true) ao apertar, fn(false) ao soltar
  aoPttAprendida: fn => { ouvinteAprendida = fn; },                 // fn({ ok, tecla, rotulo }) depois de pttAprender()
  // controle interativo (mouse/teclado de quem transmite, só com confirmação do dono; ver controle-input.js)
  controleDisponivel: () => ipcRenderer.invoke('nx:controle-disponivel'),            // { ok, motivo? }
  controleAutorizar: (id, nome) => ipcRenderer.invoke('nx:controle-autorizar', { id, nome }), // abre a confirmação nativa
  controleEvento: (id, ev) => ipcRenderer.send('nx:controle-evento', id, ev),
  controlePausar: pausar => ipcRenderer.send('nx:controle-pausar', !!pausar),
  controleRevogar: () => ipcRenderer.send('nx:controle-revogar'),
  controleFimDaLive: () => ipcRenderer.send('nx:controle-fim-live'),
  aoFonteFechada: fn => { ouvinteFonteFechada = fn; },                               // a janela transmitida foi fechada
  aoControleFim: fn => { ouvinteControleFim = fn; },                                 // fn({ motivo })
  // Discord Rich Presence: { aoVivo:true, titulo, espectadores, desde } enquanto transmite; qualquer outra coisa = só "Usando o NX+"
  // quadrado vermelho no ícone perto do relógio: true liga, false desliga (também aceita a quantidade de não lidas)
  notificacao: tem => ipcRenderer.send('nx:notificacao', !!tem),
  discordAtualizar: dados => ipcRenderer.send('nx:discord', dados),
  // ícone do app
  icones: () => ipcRenderer.invoke('nx:icones'),                        // { atual, lista: [{ id, nome, img }] }
  iconeEscolher: id => ipcRenderer.invoke('nx:icone-escolher', id)      // troca na hora
});

// ---------- botão de atualização (só aparece quando há versão nova) ----------
const CSS = `
#nxu-btn{position:fixed;left:24px;bottom:24px;z-index:2147483000;width:52px;height:52px;border-radius:12px;display:grid;place-items:center;
  cursor:pointer;padding:0;color:#3ddc21;border:2px solid #3ddc21;background:var(--modal-bg,#0a0a0c)}
#nxu-btn:hover{filter:brightness(1.15)}
#nxu-fundo{position:fixed;inset:0;z-index:2147483001;display:grid;place-items:center;background:rgba(0,0,0,.6);padding:20px}
#nxu-card{width:100%;max-width:400px;border-radius:16px;padding:24px;background:var(--modal-bg,#111114);color:var(--text,#f4f4f5);
  border:1px solid var(--line,#26262b);font-family:'Plus Jakarta Sans','Segoe UI',sans-serif}
#nxu-card h2{margin:0 0 8px;font-size:18px}
#nxu-card p{margin:0;font-size:14px;color:var(--mut,#9a9aa3)}
#nxu-acoes{display:flex;justify-content:flex-end;gap:10px;margin-top:24px}
#nxu-acoes button{cursor:pointer;border-radius:10px;padding:10px 16px;font:600 13px inherit;font-family:inherit;border:1px solid var(--line,#26262b);background:transparent;color:inherit}
#nxu-acoes button.ok{background:#e50914;border-color:#e50914;color:#fff}
#nxu-acoes button:disabled{opacity:.6;cursor:default}`;

const el = (tag, props, ...filhos) => { const n = Object.assign(document.createElement(tag), props); n.append(...filhos); return n; };
let texto = null, atualizar = null;

function fecharCard() { document.getElementById('nxu-fundo')?.remove(); texto = atualizar = null; }

function abrirCard() {
  if (document.getElementById('nxu-fundo')) return;
  texto = el('p', { textContent: 'Há uma nova versão do aplicativo.' });
  atualizar = el('button', { className: 'ok', textContent: 'Atualizar agora', onclick: () => {
    // atualizar fecha o app: não deixa derrubar a própria live sem querer
    if (document.querySelector('.btn-red.live-on')) { texto.textContent = 'Encerre sua live antes de atualizar.'; return; }
    atualizar.disabled = true; texto.textContent = 'Baixando a atualização…';
    ipcRenderer.send('nx:atualizar');
  } });
  document.body.append(el('div', { id: 'nxu-fundo' }, el('div', { id: 'nxu-card' },
    el('h2', { textContent: 'Atualização do aplicativo' }), texto,
    el('div', { id: 'nxu-acoes' }, el('button', { textContent: 'Mais tarde', onclick: fecharCard }), atualizar))));
}

function mostrarBotao() {
  if (document.getElementById('nxu-btn') || !document.body) return;
  document.documentElement.append(el('style', { textContent: CSS }));
  const btn = el('button', { id: 'nxu-btn', title: 'Atualização disponível', onclick: abrirCard });
  btn.innerHTML = '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>';
  document.documentElement.append(btn);
  encaixarAtualizar();
}

// o botão de atualizar fica ao lado do minimizar: não cobre nada da página
function encaixarAtualizar() {
  const btn = document.getElementById('nxu-btn'), min = document.getElementById('nx-min');
  if (!btn || !min) return;
  btn.style.cssText = 'position:static;width:46px;height:32px;border:0;border-radius:0;color:#3ddc21;background:none';
  btn.firstElementChild.setAttribute('width', '18');
  btn.firstElementChild.setAttribute('height', '18');
  min.before(btn);
}

ipcRenderer.on('nx:atualizacao-progresso', (e, n) => { if (texto) texto.textContent = 'Baixando a atualização… ' + n + '%'; });
ipcRenderer.on('nx:atualizacao-erro', () => {
  if (!texto) return;
  texto.textContent = 'Não consegui baixar. Confira a internet e tente de novo.'; atualizar.disabled = false;
});
ipcRenderer.on('nx:atualizacao', mostrarBotao);
window.addEventListener('DOMContentLoaded', async () => { if (await ipcRenderer.invoke('nx:tem-atualizacao')) mostrarBotao(); });

// ---------- botões da janela na mesma linha do menu do site (sem barra extra) ----------
const BARRA_CSS = `
#nx-barra{position:fixed;top:0;right:0;height:32px;z-index:2147483600;display:flex;gap:2px;color:#b5b5bd;-webkit-app-region:no-drag}
#nx-barra button{width:46px;height:32px;border:0;border-radius:0;padding:0;margin:0;background:none;color:inherit;display:grid;place-items:center;cursor:pointer}
#nx-barra button:hover{background:#ffffff18;color:#fff}
#nx-barra button.x:hover{background:#e50914}
#nx-barra #nxu-btn{color:#3ddc21}
/* o topo do site serve para arrastar a janela e guarda um espaço à direita para os botões */
.hdr{-webkit-app-region:drag;padding-right:180px!important}
.hdr a,.hdr button,.hdr input,.hdr [role=button],.hdr .av,.hdr .clk,.hdr .pop,.hdr .pop *,.mdl,.set,.rs-menu{-webkit-app-region:no-drag}
#nx-arrasto{display:none;position:fixed;top:0;left:0;right:180px;height:24px;z-index:2147483599;-webkit-app-region:drag}
body:not(:has(.hdr)) #nx-arrasto{display:block}
.set-x{top:72px!important}
.nx-cheia #nx-barra,.nx-cheia #nx-arrasto{display:none!important}
.nx-cheia .hdr{padding-right:0!important}`;

const traco = d => `<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor"><path d="${d}"/></svg>`;
let janelaCheia = false, janelaMax = false;
function pintarBarra() {
  document.documentElement.classList.toggle('nx-cheia', !!document.fullscreenElement);   // no F11 os botões continuam; só somem no vídeo em tela cheia
  const b = document.getElementById('nx-max');
  if (b) { const max = janelaMax || janelaCheia; b.innerHTML = traco(max ? 'M.5 2.5h7v7h-7zM2.5 2.5v-2h7v7h-2' : 'M.5 .5h9v9h-9z'); b.title = max ? 'Restaurar' : 'Maximizar'; }
}
ipcRenderer.on('nx:janela-estado', (e, s) => { janelaCheia = s.cheia; janelaMax = s.max; pintarBarra(); });
window.addEventListener('DOMContentLoaded', async () => {
  const botao = (id, titulo, desenho, acao) => {
    const b = el('button', { id, title: titulo, onclick: () => ipcRenderer.send('nx:janela', acao) });
    b.innerHTML = traco(desenho);
    return b;
  };
  const fechar = botao('nx-fechar', 'Fechar', 'M.5 .5l9 9M9.5 .5l-9 9', 'fechar');
  fechar.className = 'x';
  document.documentElement.append(el('style', { textContent: BARRA_CSS }),
    el('div', { id: 'nx-arrasto' }),
    el('div', { id: 'nx-barra' }, botao('nx-min', 'Minimizar', 'M0 5.5h10', 'minimizar'), botao('nx-max', 'Maximizar', 'M.5 .5h9v9h-9z', 'maximizar'), fechar));
  encaixarAtualizar();
  document.addEventListener('fullscreenchange', pintarBarra);
  const s = await ipcRenderer.invoke('nx:janela-estado');
  if (s) { janelaCheia = s.cheia; janelaMax = s.max; }
  pintarBarra();
});
