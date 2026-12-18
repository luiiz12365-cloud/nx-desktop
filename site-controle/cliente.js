// Lado do navegador do Controle Interativo.
//  - criarControleDono:  roda em quem transmite (precisa do app desktop: window.nxDesktop). Recebe pedidos, aceita/recusa,
//                        pede a confirmação nativa ao app, repassa os eventos ao app e revoga/pausa.
//  - criarControleEspectador: roda em quem assiste. Pede controle, entra na fila e, quando liberado, envia mouse/teclado.
// `socket` é o socket.io-client já autenticado do site. Eventos vão por DataChannel se `canal` estiver aberto; senão pelo socket.
import { mapearPonteiro } from './protocolo.js';

export function criarControleDono({ socket, liveId, desktop = globalThis.nxDesktop, aoMudar = () => {} }) {
  let estado = { desktop: false, ativo: null, pendente: null, fila: [] };
  const emitir = (evento, dados) => new Promise(r => socket.emit(evento, { liveId, ...dados }, r));
  const mudou = () => { try { aoMudar(estado); } catch {} };

  async function anunciar() {
    let ok = false;
    try { ok = !!(desktop && (await desktop.controleDisponivel()).ok); } catch {}
    const r = await emitir('controle:anunciar', { desktop: ok });
    if (r && r.ok) { estado = { ...estado, ...r }; mudou(); }
    return ok;
  }
  const aceitar = id => emitir('controle:responder', { id, aceitar: true });
  const recusar = id => emitir('controle:responder', { id, aceitar: false });
  const pararLocal = () => { try { desktop && desktop.controleRevogar(); } catch {} };

  socket.on('controle:estado', e => { if (e.liveId === liveId) { estado = { ...estado, ...e }; mudou(); } });
  // pedido novo: usuário "confiável" é aceito sozinho no site, mas o app SEMPRE pede a confirmação nativa do dono
  socket.on('controle:pedido', p => { if (p.liveId === liveId && p.confiavel && !estado.ativo && !estado.pendente) aceitar(p.id); });
  // o servidor aceitou o pedido: agora o app desktop abre a janela de confirmação nativa
  socket.on('controle:autorizar', async p => {
    if (p.liveId !== liveId) return;
    let r = { ok: false, motivo: 'indisponivel' };
    try { r = await desktop.controleAutorizar(p.id, p.nome); } catch {}
    emitir('controle:confirmar', { id: p.id, ok: !!(r && r.ok), motivo: r && r.motivo });
  });
  // eventos do controlador (já validados no servidor; o app valida de novo e confere o id)
  socket.on('controle:evento', m => { if (estado.ativo && m.id === estado.ativo.id) try { desktop.controleEvento(m.id, m.ev); } catch {} });
  // o servidor encerrou (controlador saiu, bloqueio, live acabou...): o app também para
  socket.on('controle:parar-local', p => { if (p.liveId === liveId) pararLocal(); });
  // o app encerrou (atalho Ctrl+Alt+Shift+C, janela fechou...): o servidor também
  if (desktop && desktop.aoControleFim) desktop.aoControleFim(r => emitir('controle:revogar', { motivo: r && r.motivo }));
  socket.on('connect', anunciar);

  return {
    anunciar, aceitar, recusar,
    estado: () => estado,
    revogar() { pararLocal(); return emitir('controle:revogar', {}); },            // primeiro o app (imediato), depois o servidor
    pausar(p) { try { desktop && desktop.controlePausar(p); } catch {} return emitir('controle:pausar', { pausar: !!p }); },
    permissao: (id, nivel) => emitir('controle:permissao', { id, nivel }),
    permissoes: () => emitir('controle:permissoes', {}),
    fimDaLive() { try { desktop && desktop.controleFimDaLive(); } catch {} },      // chame ao encerrar a transmissão
    // DataChannel opcional vindo do controlador (rota direta, mais rápida): só vale para o controlador ativo
    aceitarCanal(canal, userIdDoPeer) {
      canal.onmessage = m => {
        if (!estado.ativo || estado.ativo.id !== userIdDoPeer || estado.ativo.pausado) return;
        let ev; try { ev = JSON.parse(m.data); } catch { return; }
        try { desktop.controleEvento(userIdDoPeer, ev); } catch {}
      };
    }
  };
}

export function criarControleEspectador({ socket, liveId, video, canal = null, aoMudar = () => {}, janela = globalThis.window }) {
  let situacao = 'ocioso';        // ocioso | na-fila | aguardando | ativo | pausado
  let posicao = 0, motivo = null;
  let desfazer = null;
  const teclas = new Set(), botoes = new Set();
  let versao = 0;                 // conta mudanças: uma resposta atrasada não pode desfazer um evento mais novo do servidor
  const mudar = (s, m = null) => { versao++; situacao = s; motivo = m; try { aoMudar({ situacao, posicao, motivo }); } catch {} };
  const emitir = (evento, dados) => new Promise(r => socket.emit(evento, { liveId, ...dados }, r));

  function enviar(ev) {
    if (canal && canal.readyState === 'open') { try { canal.send(JSON.stringify(ev)); return; } catch {} }
    socket.emit('controle:evento', { liveId, ev });
  }

  function anexar() {
    if (desfazer || !video) return;
    const mapa = e => mapearPonteiro(e.clientX, e.clientY, video.getBoundingClientRect(), video.videoWidth, video.videoHeight);
    let ultimo = null, quadro = 0;
    const mover = e => {
      ultimo = mapa(e);
      if (!quadro && ultimo) quadro = janela.requestAnimationFrame(() => { quadro = 0; if (ultimo) enviar({ t: 'm', x: ultimo.x, y: ultimo.y }); });
    };
    const baixo = e => {
      const p = mapa(e); if (!p || !p.dentro) return;
      video.focus && video.focus(); botoes.add(e.button);
      enviar({ t: 'd', b: e.button, x: p.x, y: p.y }); e.preventDefault();
    };
    const cima = e => {
      if (!botoes.has(e.button)) return;
      const p = mapa(e) || { x: 0, y: 0 }; botoes.delete(e.button);
      enviar({ t: 'u', b: e.button, x: p.x, y: p.y });
    };
    const roda = e => { const p = mapa(e); if (!p || !p.dentro) return; enviar({ t: 'w', dx: e.deltaX, dy: e.deltaY, x: p.x, y: p.y }); e.preventDefault(); };
    const tecla = baixoOuCima => e => {
      if (!video.matches || !video.matches(':focus')) return;     // só captura teclado com o vídeo em foco
      if (baixoOuCima) teclas.add(e.code); else teclas.delete(e.code);
      enviar({ t: baixoOuCima ? 'kd' : 'ku', c: e.code }); e.preventDefault();
    };
    const kd = tecla(true), ku = tecla(false), menu = e => e.preventDefault(), perdeu = () => liberar();
    video.addEventListener('pointermove', mover); video.addEventListener('pointerdown', baixo);
    janela.addEventListener('pointerup', cima); video.addEventListener('wheel', roda, { passive: false });
    video.addEventListener('keydown', kd); video.addEventListener('keyup', ku); video.addEventListener('contextmenu', menu);
    video.addEventListener('blur', perdeu); janela.addEventListener('blur', perdeu);
    video.tabIndex = 0;
    desfazer = () => {
      liberar();
      video.removeEventListener('pointermove', mover); video.removeEventListener('pointerdown', baixo);
      janela.removeEventListener('pointerup', cima); video.removeEventListener('wheel', roda);
      video.removeEventListener('keydown', kd); video.removeEventListener('keyup', ku); video.removeEventListener('contextmenu', menu);
      video.removeEventListener('blur', perdeu); janela.removeEventListener('blur', perdeu);
      if (quadro) janela.cancelAnimationFrame(quadro);
      desfazer = null;
    };
  }
  // solta tudo que ficou apertado (perdeu o foco, saiu, foi revogado)
  function liberar() {
    for (const c of [...teclas]) enviar({ t: 'ku', c });
    for (const b of [...botoes]) enviar({ t: 'u', b, x: 0, y: 0 });
    teclas.clear(); botoes.clear();
  }
  const encerrar = (s, m) => { if (desfazer) desfazer(); mudar(s, m); };

  socket.on('controle:fila', p => { if (p.liveId === liveId && situacao !== 'ativo' && situacao !== 'pausado') { posicao = p.posicao; mudar(situacao === 'aguardando' ? situacao : 'na-fila'); } });
  socket.on('controle:concedido', p => { if (p.liveId === liveId) { anexar(); mudar('ativo'); } });
  socket.on('controle:pausado', p => { if (p.liveId === liveId) { if (p.pausado) liberar(); mudar(p.pausado ? 'pausado' : 'ativo'); } });
  socket.on('controle:revogado', p => { if (p.liveId === liveId) encerrar('ocioso', p.motivo || 'revogado'); });
  socket.on('controle:recusado', p => { if (p.liveId === liveId) encerrar('ocioso', p.motivo || 'recusado'); });

  return {
    situacao: () => situacao,
    async pedir() {
      const v = versao;
      const r = await emitir('controle:pedir', {});
      if (r && r.ok) { posicao = r.posicao; if (versao === v) mudar('na-fila'); } else mudar('ocioso', (r && r.motivo) || 'erro');
      return r;
    },
    async sair() { if (desfazer) desfazer(); const r = await emitir('controle:cancelar', {}); mudar('ocioso'); return r; }
  };
}
