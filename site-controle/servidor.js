// Backend do Controle Interativo: pedidos, fila, permissões individuais, um controlador por vez, revogação e relé de eventos.
// Independe de framework. O servidor Socket.IO do site liga isto assim (ver registrarSocket no fim):
//
//   const controle = criarServidorControle({
//     usuario: socket => ({ id, nome }) | null,              // quem é o usuário da conexão (sessão já autenticada)
//     donoDaLive: liveId => userId | null,                   // quem transmite aquela live
//     emitirParaUsuario: (userId, evento, dados) => void,    // ex.: io.to('usuario:' + userId).emit(evento, dados)
//     aindaOnline: userId => boolean,                        // há outra conexão aberta desse usuário?
//     notificar: async (userId, notificacao) => void,        // grava no sistema de notificações persistentes
//     armazenamento: { get(chave), set(chave, valor) }       // (opcional) guarda permissões individuais; padrão: memória
//   });
//   io.on('connection', socket => controle.registrar(socket));
//   // ao encerrar uma live no servidor: controle.encerrarLive(liveId)
import { NIVEIS, MAX_FILA, validarEvento } from './protocolo.js';

const memoria = () => { const m = new Map(); return { get: async k => m.get(k), set: async (k, v) => { m.set(k, v); } }; };

export function criarGerenciador({ emitir, notificar = async () => {}, armazenamento = memoria(), agora = Date.now, agendar = setTimeout, cancelarAgenda = clearTimeout, tempoConfirmacao = 120000 } = {}) {
  const lives = new Map();   // liveId -> { donoId, desktop, fila:[{id,nome}], pendente, ativo }
  const limites = new Map(); // userId -> { desde, n }
  const avisar = (userId, tipo, dados) => notificar(userId, { tipo, ...dados }).catch(() => {});

  const visao = l => ({
    desktop: l.desktop,
    ativo: l.ativo ? { id: l.ativo.id, nome: l.ativo.nome, pausado: l.ativo.pausado } : null,
    pendente: l.pendente ? { id: l.pendente.id, nome: l.pendente.nome } : null,
    fila: l.fila.map(f => ({ id: f.id, nome: f.nome }))
  });
  function difundir(liveId) {
    const l = lives.get(liveId); if (!l) return;
    emitir(l.donoId, 'controle:estado', { liveId, ...visao(l) });
    l.fila.forEach((f, i) => emitir(f.id, 'controle:fila', { liveId, posicao: i + 1, total: l.fila.length }));
  }
  function limparPendente(l) { if (l.pendente) { cancelarAgenda(l.pendente.timer); l.pendente = null; } }

  // encerra o que estiver ativo/pendente; o desktop do dono também é mandado parar
  function encerrarAtivo(liveId, motivo) {
    const l = lives.get(liveId); if (!l) return;
    if (l.ativo) { emitir(l.ativo.id, 'controle:revogado', { liveId, motivo }); l.ativo = null; }
    if (l.pendente) { emitir(l.pendente.id, 'controle:recusado', { liveId, motivo }); limparPendente(l); }
    emitir(l.donoId, 'controle:parar-local', { liveId, motivo });
  }

  const dono = (liveId, userId) => { const l = lives.get(liveId); return l && l.donoId === userId ? l : null; };
  const chavePerm = donoId => 'controle:perm:' + donoId;
  const nivelDe = async (donoId, userId) => ((await armazenamento.get(chavePerm(donoId))) || {})[userId] || 'pedir';

  return {
    // o dono (cliente desktop ou web) avisa que a live existe e se o app desktop está disponível para o controle
    anunciar(liveId, donoId, desktop) {
      let l = lives.get(liveId);
      if (l && l.donoId !== donoId) return { ok: false, motivo: 'nao-e-dono' };
      if (!l) { l = { donoId, desktop: false, fila: [], pendente: null, ativo: null }; lives.set(liveId, l); }
      l.desktop = !!desktop;
      if (!l.desktop) { encerrarAtivo(liveId, 'sem-desktop'); l.fila.forEach(f => emitir(f.id, 'controle:recusado', { liveId, motivo: 'sem-desktop' })); l.fila = []; }
      difundir(liveId);
      return { ok: true, ...visao(l) };
    },

    encerrarLive(liveId) {
      const l = lives.get(liveId); if (!l) return;
      encerrarAtivo(liveId, 'live-encerrada');
      l.fila.forEach(f => emitir(f.id, 'controle:recusado', { liveId, motivo: 'live-encerrada' }));
      lives.delete(liveId);
    },

    async pedir(liveId, usuario) {
      const l = lives.get(liveId);
      if (!l) return { ok: false, motivo: 'sem-live' };
      if (usuario.id === l.donoId) return { ok: false, motivo: 'e-o-dono' };
      if (!l.desktop) return { ok: false, motivo: 'sem-desktop' };
      const nivel = await nivelDe(l.donoId, usuario.id);
      if (nivel === 'bloqueado') return { ok: false, motivo: 'bloqueado' };       // o dono nem é incomodado
      if (lives.get(liveId) !== l) return { ok: false, motivo: 'sem-live' };
      if ((l.ativo && l.ativo.id === usuario.id) || (l.pendente && l.pendente.id === usuario.id) || l.fila.some(f => f.id === usuario.id)) return { ok: false, motivo: 'ja-pedido' };
      if (l.fila.length >= MAX_FILA) return { ok: false, motivo: 'fila-cheia' };
      l.fila.push({ id: usuario.id, nome: usuario.nome });
      emitir(l.donoId, 'controle:pedido', { liveId, id: usuario.id, nome: usuario.nome, confiavel: nivel === 'confiavel' });
      avisar(l.donoId, 'controle-pedido', { liveId, de: usuario.id, texto: usuario.nome + ' pediu para controlar sua tela.' });
      difundir(liveId);
      return { ok: true, posicao: l.fila.length };
    },

    cancelar(liveId, userId) {
      const l = lives.get(liveId); if (!l) return { ok: true };
      const i = l.fila.findIndex(f => f.id === userId);
      if (i >= 0) l.fila.splice(i, 1);
      if (l.pendente && l.pendente.id === userId) { limparPendente(l); emitir(l.donoId, 'controle:parar-local', { liveId, motivo: 'desistiu' }); }
      if (l.ativo && l.ativo.id === userId) encerrarAtivo(liveId, 'desistiu');
      difundir(liveId);
      return { ok: true };
    },

    // dono aceita ou recusa um pedido da fila. Aceitar NÃO libera nada ainda: o app desktop pede a confirmação nativa.
    responder(liveId, donoId, alvoId, aceitar) {
      const l = dono(liveId, donoId); if (!l) return { ok: false, motivo: 'nao-e-dono' };
      const i = l.fila.findIndex(f => f.id === alvoId);
      if (i < 0) return { ok: false, motivo: 'sem-pedido' };
      if (!aceitar) {
        const [f] = l.fila.splice(i, 1);
        emitir(f.id, 'controle:recusado', { liveId, motivo: 'recusado' });
        avisar(f.id, 'controle-resposta', { liveId, texto: 'Seu pedido de controle foi recusado.' });
        difundir(liveId); return { ok: true };
      }
      if (l.ativo || l.pendente) return { ok: false, motivo: 'ocupado' };          // um controlador por vez
      const [f] = l.fila.splice(i, 1);
      const timer = agendar(() => {
        if (l.pendente && l.pendente.id === f.id) {
          l.pendente = null;
          emitir(f.id, 'controle:recusado', { liveId, motivo: 'sem-resposta' });
          emitir(l.donoId, 'controle:parar-local', { liveId, motivo: 'sem-resposta' });
          difundir(liveId);
        }
      }, tempoConfirmacao);
      timer && timer.unref && timer.unref();
      l.pendente = { id: f.id, nome: f.nome, timer };
      emitir(l.donoId, 'controle:autorizar', { liveId, id: f.id, nome: f.nome });
      difundir(liveId);
      return { ok: true };
    },

    // o desktop do dono respondeu à confirmação nativa
    confirmar(liveId, donoId, alvoId, ok, motivo) {
      const l = dono(liveId, donoId); if (!l) return { ok: false, motivo: 'nao-e-dono' };
      if (!l.pendente || l.pendente.id !== alvoId) return { ok: false, motivo: 'sem-pendente' };
      const { id, nome } = l.pendente; limparPendente(l);
      if (!ok) {
        emitir(id, 'controle:recusado', { liveId, motivo: motivo || 'recusado' });
        avisar(id, 'controle-resposta', { liveId, texto: 'Seu pedido de controle não foi liberado.' });
        difundir(liveId); return { ok: true };
      }
      l.ativo = { id, nome, desde: agora(), pausado: false };
      emitir(id, 'controle:concedido', { liveId });
      avisar(id, 'controle-resposta', { liveId, texto: 'Você agora controla a tela.' });
      difundir(liveId);
      return { ok: true };
    },

    revogar(liveId, donoId, motivo = 'dono') {
      const l = dono(liveId, donoId); if (!l) return { ok: false, motivo: 'nao-e-dono' };
      encerrarAtivo(liveId, motivo);
      difundir(liveId); return { ok: true };
    },

    pausar(liveId, donoId, pausar) {
      const l = dono(liveId, donoId); if (!l) return { ok: false, motivo: 'nao-e-dono' };
      if (!l.ativo) return { ok: false, motivo: 'sem-ativo' };
      l.ativo.pausado = !!pausar;
      emitir(l.ativo.id, 'controle:pausado', { liveId, pausado: l.ativo.pausado });
      difundir(liveId); return { ok: true };
    },

    // relé dos eventos do controlador para o dono: só do controlador ativo, sem pausa, validado e com limite
    evento(liveId, userId, ev) {
      const l = lives.get(liveId);
      if (!l || !l.ativo || l.ativo.id !== userId || l.ativo.pausado) return false;
      const v = validarEvento(ev); if (!v) return false;
      const t = agora(); let c = limites.get(userId);
      if (!c || t - c.desde >= 1000) { c = { desde: t, n: 0 }; limites.set(userId, c); }
      if (++c.n > 1000) return false;
      emitir(l.donoId, 'controle:evento', { id: userId, ev: v });
      return true;
    },

    async definirPermissao(donoId, alvoId, nivel) {
      if (!NIVEIS.includes(nivel) || !alvoId || alvoId === donoId) return { ok: false, motivo: 'invalido' };
      const p = { ...((await armazenamento.get(chavePerm(donoId))) || {}) };
      if (nivel === 'pedir') delete p[alvoId]; else p[alvoId] = nivel;
      await armazenamento.set(chavePerm(donoId), p);
      if (nivel === 'bloqueado') {                                                  // bloquear tira da fila e revoga na hora
        for (const [liveId, l] of lives) {
          if (l.donoId !== donoId) continue;
          const i = l.fila.findIndex(f => f.id === alvoId);
          if (i >= 0) { l.fila.splice(i, 1); emitir(alvoId, 'controle:recusado', { liveId, motivo: 'bloqueado' }); }
          if ((l.ativo && l.ativo.id === alvoId) || (l.pendente && l.pendente.id === alvoId)) encerrarAtivo(liveId, 'bloqueado');
          difundir(liveId);
        }
      }
      return { ok: true };
    },
    async permissoes(donoId) { return { ok: true, permissoes: (await armazenamento.get(chavePerm(donoId))) || {} }; },
    estado(liveId, userId) { const l = lives.get(liveId); return l && l.donoId === userId ? { ok: true, liveId, ...visao(l) } : { ok: false }; },

    // a pessoa saiu de vez (última conexão caiu)
    usuarioSaiu(userId) {
      for (const [liveId, l] of [...lives]) {
        if (l.donoId === userId) this.encerrarLive(liveId); else this.cancelar(liveId, userId);
      }
    }
  };
}

// ---------- ligação com o Socket.IO ----------
export function criarServidorControle(ctx) {
  const g = criarGerenciador({ emitir: ctx.emitirParaUsuario, notificar: ctx.notificar, armazenamento: ctx.armazenamento });
  const idOk = v => typeof v === 'string' && v.length > 0 && v.length <= 64;

  function registrar(socket) {
    const quem = () => { const u = ctx.usuario(socket); return u && idOk(u.id) ? u : null; };
    // handler com ack, autenticação e proteção contra erro/payload ruim
    const rota = (nome, fn) => socket.on(nome, async (dados, ack) => {
      const responder = typeof ack === 'function' ? ack : () => {};
      try {
        const u = quem();
        if (!u || !dados || typeof dados !== 'object' || !idOk(dados.liveId)) return responder({ ok: false, motivo: 'invalido' });
        responder(await fn(u, dados));
      } catch { responder({ ok: false, motivo: 'erro' }); }
    });

    rota('controle:anunciar', (u, d) => ctx.donoDaLive(d.liveId) === u.id ? g.anunciar(d.liveId, u.id, d.desktop === true) : { ok: false, motivo: 'nao-e-dono' });
    rota('controle:pedir', (u, d) => (!ctx.podePedir || ctx.podePedir(d.liveId, u.id)) ? g.pedir(d.liveId, u) : { ok: false, motivo: 'fora-da-live' });
    rota('controle:cancelar', (u, d) => g.cancelar(d.liveId, u.id));
    rota('controle:responder', (u, d) => idOk(d.id) ? g.responder(d.liveId, u.id, d.id, d.aceitar === true) : { ok: false, motivo: 'invalido' });
    rota('controle:confirmar', (u, d) => idOk(d.id) ? g.confirmar(d.liveId, u.id, d.id, d.ok === true, typeof d.motivo === 'string' ? d.motivo.slice(0, 40) : undefined) : { ok: false, motivo: 'invalido' });
    rota('controle:revogar', (u, d) => g.revogar(d.liveId, u.id, typeof d.motivo === 'string' ? d.motivo.slice(0, 40) : 'dono'));
    rota('controle:pausar', (u, d) => g.pausar(d.liveId, u.id, d.pausar === true));
    rota('controle:permissao', (u, d) => g.definirPermissao(u.id, d.id, d.nivel));
    rota('controle:permissoes', u => g.permissoes(u.id));
    rota('controle:estado', (u, d) => g.estado(d.liveId, u.id));
    // eventos de mouse/teclado: sem ack, sem resposta de erro (alta frequência)
    socket.on('controle:evento', d => {
      const u = quem();
      if (u && d && typeof d === 'object' && idOk(d.liveId)) g.evento(d.liveId, u.id, d.ev);
    });
    socket.on('disconnect', () => { const u = quem(); if (u && !(ctx.aindaOnline && ctx.aindaOnline(u.id))) g.usuarioSaiu(u.id); });
  }
  return { gerenciador: g, registrar, encerrarLive: liveId => g.encerrarLive(liveId) };
}
