// Discord Rich Presence do NX+ (só no app de PC).
//  - abriu o NX+:            "Usando o NX+"
//  - transmitindo:           "Transmitindo ao vivo no NX+" + título da live + espectadores + tempo no ar
//  - encerrou a live:        volta para "Usando o NX+"
//  - fechou o NX+:           a atividade some do Discord
// Fala com o Discord que já está aberto no PC (pipe local). Nada para instalar.
// Se o Discord estiver fechado, tenta de novo em silêncio de tempos em tempos; o NX+ nunca depende disso.
const CLIENT_ID = '1583388199378620448';
const IMAGEM = 'nx_logo';          // nome da imagem em Rich Presence > Art Assets, no Discord Developer Portal

const limpar = (s, max) => {
  s = String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
};

// monta a atividade que o Discord mostra no perfil
function montar(live, appDesde) {
  // type 3 = "Assistindo" (ícone de TV, em vez de "Jogando"); statusDisplayType 2 = a lista de membros mostra o texto de `details`
  const base = { largeImageKey: IMAGEM, largeImageText: 'NX+', instance: false, type: 3, statusDisplayType: 2 };
  if (!live) return { ...base, details: 'Usando o NX+', startTimestamp: new Date(appDesde) };
  const partes = [];
  const titulo = limpar(live.titulo, 60);
  if (titulo.length >= 2) partes.push(titulo);                     // o Discord exige 2+ caracteres
  if (Number.isInteger(live.espectadores)) partes.push(live.espectadores + (live.espectadores === 1 ? ' espectador' : ' espectadores'));
  const a = { ...base, details: 'Transmitindo ao vivo no NX+', startTimestamp: new Date(live.desde || appDesde) };
  if (partes.length) a.state = limpar(partes.join(' · '), 128);
  return a;
}

// o que o site manda: { aoVivo:true, titulo, espectadores, desde } ou qualquer outra coisa = sem live. Nunca confia no formato.
function validar(d, agora = Date.now()) {
  if (!d || typeof d !== 'object' || d.aoVivo !== true) return null;
  return {
    titulo: typeof d.titulo === 'string' ? d.titulo : '',
    espectadores: Number.isFinite(d.espectadores) && d.espectadores >= 0 ? Math.min(Math.floor(d.espectadores), 99999) : null,
    desde: Number.isFinite(d.desde) && d.desde > 0 && d.desde <= agora + 60000 ? d.desde : null
  };
}

const comTempo = (p, ms) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('tempo esgotado')), ms);
  if (t.unref) t.unref();
  p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
});

function criarPresenca({ registrar = () => {}, Client = null, clientId = CLIENT_ID, agora = Date.now, tentarMs = 15000, minEnvioMs = 5000, loginMs = 10000 } = {}) {
  let Cliente = Client;
  if (!Cliente) { try { Cliente = require('@xhayper/discord-rpc').Client; } catch (e) { registrar('discord: biblioteca indisponível'); } }

  const appDesde = agora();
  let cliente = null, pronto = false, conectando = false, parado = true;
  let live = null, ultimoJson = '', ultimoEnvio = 0, timerEnvio = null, timerTentar = null, ultimoErro = '';

  function agendarTentar() {
    if (parado || timerTentar) return;
    timerTentar = setTimeout(() => { timerTentar = null; conectar(); }, tentarMs);
    if (timerTentar.unref) timerTentar.unref();
  }

  async function conectar() {
    if (parado || conectando || pronto || !Cliente) return;
    conectando = true;
    let c = null;
    try {
      c = new Cliente({ clientId });
      c.on('disconnected', () => { if (cliente === c) { cliente = null; pronto = false; agendarTentar(); } });
      await comTempo(c.login(), loginMs);
      if (parado) { try { await c.destroy(); } catch {} return; }
      cliente = c; pronto = true; ultimoJson = ''; ultimoErro = '';
      registrar('discord: conectado');
      enviar();
    } catch (e) {
      const msg = String((e && e.message) || e).slice(0, 120);
      if (msg !== ultimoErro) { ultimoErro = msg; registrar('discord: sem conexão (' + msg + ')'); }   // Discord fechado é normal: registra uma vez só
      if (c) { try { await c.destroy(); } catch {} }
      agendarTentar();
    } finally { conectando = false; }
  }

  function enviar() {
    if (!pronto || !cliente || !cliente.user) return;
    const espera = minEnvioMs - (agora() - ultimoEnvio);       // o Discord limita a frequência das atualizações
    if (espera > 0) {
      if (!timerEnvio) { timerEnvio = setTimeout(() => { timerEnvio = null; enviar(); }, espera); if (timerEnvio.unref) timerEnvio.unref(); }
      return;
    }
    const atividade = montar(live, appDesde), json = JSON.stringify(atividade);
    if (json === ultimoJson) return;
    ultimoJson = json; ultimoEnvio = agora();
    Promise.resolve().then(() => cliente && cliente.user && cliente.user.setActivity(atividade))
      .catch(e => { ultimoJson = ''; registrar('discord: atividade: ' + String((e && e.message) || e).slice(0, 120)); });
  }

  return {
    iniciar() { if (!parado) return; parado = false; conectar(); },
    // dados do site (ver validar). Pode chegar a qualquer momento, até antes de conectar: fica guardado e vai quando o Discord estiver pronto
    atualizar(dados) { live = validar(dados, agora()); enviar(); },
    async parar() {
      parado = true;
      clearTimeout(timerEnvio); clearTimeout(timerTentar); timerEnvio = timerTentar = null;
      const c = cliente; cliente = null; pronto = false;
      if (!c) return;
      try { if (c.user) await comTempo(c.user.clearActivity(), 1000); } catch {}
      try { await c.destroy(); } catch {}
    }
  };
}

module.exports = { criarPresenca, montar, validar, CLIENT_ID, IMAGEM };
