const { app, BrowserWindow, WebContentsView, session, desktopCapturer, ipcMain, dialog, screen, Tray, Menu, net, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { autoUpdater } = require('electron-updater');
const pttGlobal = require('./ptt-global');
const controleInput = require('./controle-input');
const { criarPresenca } = require('./discord-presence');
const { criarIcones } = require('./icone-app');

// Janela coberta por outra (ex.: o Chrome em cima do NX+) não pode "dormir": a voz e o apertar-pra-falar precisam responder sempre.
// Sem isso o Chromium trata a janela coberta como oculta e baixa a prioridade dela.
if (process.platform === 'win32') app.setAppUserModelId('com.nx.plus');   // mesmo id dos atalhos do instalador
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
// UseEcoQoSForBackgroundProcess: no Windows 11 o NX+ atrás de um jogo ia para o "modo de eficiência" e a voz atrasava
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,UseEcoQoSForBackgroundProcess');

// voz em dia mesmo com um jogo pesado na frente: os processos do NX+ ficam um pouco acima do normal (só no Windows)
function manterPrioridade() {
  if (process.platform !== 'win32') return;
  const os = require('os'), alta = os.constants.priority.PRIORITY_ABOVE_NORMAL;
  for (const p of app.getAppMetrics()) {
    try { if (os.getPriority(p.pid) > alta) os.setPriority(p.pid, alta); } catch {}   // processo que o Windows não deixa mudar: segue como está
  }
}
app.whenReady().then(() => { manterPrioridade(); setInterval(manterPrioridade, 5000); });   // o Chromium cria processos novos ao longo do uso

const SITE = 'https://nx-site-psi.vercel.app';
let janela;
let seletorAberto = false;
let tipoPedido = null;    // o site pede só telas ('screen') ou só janelas ('window'); sem pedido, mostra as duas abas

// ---------- som só da janela escolhida (Windows 11) ----------
// Os dois programinhas ficam na pasta "loopback", ao lado do app.asar (dentro de resources).
const PASTA_SOM = app.isPackaged ? path.join(process.resourcesPath, 'loopback') : path.join(__dirname, 'loopback');
let somPendente = null; // janela escolhida no seletor que ainda vai ter o som capturado
let somProc = null;
let tituloJanela = null; // título da janela compartilhada (o site usa para achar o ícone do jogo)
let fonteAtual = null;   // o que está sendo compartilhado agora { id, name, display_id } (base do controle interativo)

function pararSom() {
  if (somProc) {
    const p = somProc; somProc = null;
    try { p.stdin.end('\n'); } catch {}   // o ApplicationLoopback.exe para quando lê uma tecla do stdin
    setTimeout(() => { try { p.kill(); } catch {} }, 300);
  }
}

// janelas abertas: "pid;hwnd;título" por linha
function listarJanelas() {
  return new Promise(resolve => {
    let saida = '', fim = false;
    const acabar = v => { if (!fim) { fim = true; resolve(v); } };
    let p;
    try { p = spawn(path.join(PASTA_SOM, 'ProcessList.exe'), [], { windowsHide: true }); }
    catch (e) { registrar('lista de janelas: ' + e.message); return acabar([]); }
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', d => { saida += d; });
    p.on('error', e => { registrar('lista de janelas: ' + e.message); acabar([]); });
    p.on('close', () => acabar(saida.split(/\r?\n/).map(l => {
      const [pid, hwnd, ...t] = l.split(';');
      return pid && hwnd && /^\d+$/.test(pid.trim()) ? { pid: pid.trim(), hwnd: hwnd.trim(), titulo: t.join(';').trim() } : null;
    }).filter(Boolean)));
    setTimeout(() => { try { p.kill(); } catch {} acabar([]); }, 5000);
  });
}

// "window:HWND:0" -> id do processo dono da janela (o som dele e dos filhos dele é o que vai para a live)
async function acharPid(fonte) {
  const hwnd = Number(String(fonte.id).split(':')[1]);
  const lista = await listarJanelas();
  const w = lista.find(x => Number(x.hwnd) === hwnd)
    || lista.find(x => parseInt(x.hwnd, 16) === hwnd)
    || lista.find(x => x.titulo && x.titulo === fonte.name);
  registrar('som: janela "' + fonte.name + '" -> ' + (w ? 'pid ' + w.pid : 'não encontrada') + ' (de ' + lista.length + ' janelas)');
  return w ? w.pid : null;
}

function iniciarSom(pid, web) {
  pararSom();
  const proc = spawn(path.join(PASTA_SOM, 'ApplicationLoopback.exe'), [pid], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  // IMPORTANTE: o stdin precisa ficar ABERTO. O .exe fica esperando uma tecla (getchar) para parar;
  // com stdin 'ignore' ele recebe fim-de-arquivo na hora, para a captura e fecha.
  proc.stdin.on('error', () => {});
  somProc = proc;
  proc.stdout.on('data', d => { if (web.isDestroyed()) return pararSom(); try { web.send('nx:som', d); } catch {} });
  proc.stderr.on('data', d => registrar('som: ' + String(d).trim().slice(0, 200)));
  proc.on('error', e => registrar('som: ' + e.message));
  proc.on('exit', () => { if (somProc === proc) somProc = null; });
}

const doSite = e => { try { return !e.senderFrame || new URL(e.senderFrame.url).origin === SITE; } catch { return false; } };

ipcMain.handle('nx:som-janela', async e => {
  if (!doSite(e)) return { ok: false, motivo: 'origem' };
  const pend = somPendente; somPendente = null;
  if (!pend) return { ok: false, motivo: 'nenhuma' };
  if (process.platform !== 'win32') return { ok: false, motivo: 'sistema' };
  if (!fs.existsSync(path.join(PASTA_SOM, 'ApplicationLoopback.exe'))) { registrar('som: pasta loopback não encontrada em ' + PASTA_SOM); return { ok: false, motivo: 'sem-binario' }; }
  const pid = await (pend.pid || acharPid(pend.fonte));
  if (!pid) return { ok: false, motivo: 'sem-processo' };
  iniciarSom(pid, e.sender);
  return { ok: true, taxa: 48000, canais: 2 };
});
const ptt = pttGlobal({ doSite, registrar });
const controle = controleInput({
  ipcMain, dialog, screen, BrowserWindow, doSite, registrar,
  injetor: require('./controle-win'), gancho: require('./gancho'),
  obterFonte: () => fonteAtual, obterJanela: () => janela,
  // tamanho do quadro que realmente está sendo capturado da fonte (a miniatura vem do mesmo capturador da transmissão)
  medirFonte: async fonte => {
    const tipo = String(fonte.id).startsWith('window:') ? 'window' : 'screen';
    const lista = await desktopCapturer.getSources({ types: [tipo], thumbnailSize: { width: 2560, height: 2560 } });
    const f = lista.find(x => x.id === fonte.id);
    if (!f || !f.thumbnail || f.thumbnail.isEmpty()) return null;
    const t = f.thumbnail.getSize();
    return t.width > 0 && t.height > 0 ? { w: t.width, h: t.height } : null;
  },
  // imagens do monitor e da janela transmitida (BGRA) para o app descobrir onde o quadro da janela está na tela
  lerQuadros: async (fonte, pedido) => {
    const ler = (tipo, tam) => desktopCapturer.getSources({ types: [tipo], thumbnailSize: tam });
    const [telas, janelas] = await Promise.all([
      ler('screen', { width: pedido.tela.w, height: pedido.tela.h }),
      ler('window', { width: pedido.janela.w, height: pedido.janela.h })
    ]);
    const t = telas.find(x => String(x.display_id) === pedido.displayId) || (telas.length === 1 ? telas[0] : null);
    const j = janelas.find(x => x.id === fonte.id);
    const img = i => {
      if (!i || !i.thumbnail || i.thumbnail.isEmpty()) return null;
      const s = i.thumbnail.getSize();
      return { w: s.width, h: s.height, data: i.thumbnail.toBitmap() };
    };
    const tela = img(t), janela = img(j);
    return tela && janela ? { tela, janela } : null;
  }
});
// Discord Rich Presence: só mostra o que o site informa; se o Discord estiver fechado, não muda nada no NX+
const discord = criarPresenca({ registrar });
ipcMain.on('nx:discord', (e, dados) => { if (doSite(e)) discord.atualizar(dados); });
// a live acabou: o controle não pode sobreviver a ela
ipcMain.on('nx:controle-fim-live', e => { if (!doSite(e)) return; fonteAtual = null; controle.parar('live-encerrada'); });
ipcMain.handle('nx:titulo-janela', e => doSite(e) ? tituloJanela : null);
ipcMain.on('nx:tipo-fonte', (e, t) => { if (doSite(e)) tipoPedido = t === 'screen' || t === 'window' ? t : null; });
ipcMain.on('nx:som-parar', e => { if (doSite(e)) pararSom(); });

// vigia a janela que está sendo transmitida: se ela some da lista do Windows (fechou/travou), avisa o site para parar a transmissão
let vigia = null;
function vigiarJanela(fonte) {
  clearInterval(vigia); vigia = null;
  if (!fonte.id.startsWith('window:')) return;
  let faltas = 0;
  vigia = setInterval(async () => {
    if (!fonteAtual || fonteAtual.id !== fonte.id) { clearInterval(vigia); vigia = null; return; }
    try {
      const lista = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } });
      faltas = lista.some(f => f.id === fonte.id) ? 0 : faltas + 1;
      if (faltas >= 3) {   // sumiu por ~6 s seguidos
        clearInterval(vigia); vigia = null; fonteAtual = null; controle.parar('janela-transmitida-fechou');
        if (janela && !janela.isDestroyed()) janela.webContents.send('nx:fonte-fechada');
      }
    } catch {}
  }, 2000);
}

async function escolherTela(request, callback) {
  const tipo = tipoPedido; tipoPedido = null;   // vale só para este pedido
  // cancelou e clicou de novo: abre na hora (o site não repete o pedido sozinho no app)
  const negar = () => { try { callback({}); } catch {} };
  if (new URL(request.securityOrigin).origin !== SITE) return negar();

  if (seletorAberto) return negar();
  seletorAberto = true;
  try {
    // a janela abre na hora; as miniaturas chegam depois
    const buscar = () => desktopCapturer.getSources({ types: tipo ? [tipo] : ['screen', 'window'], thumbnailSize: { width: 240, height: 135 } });
    const ref = { lista: buscar() };   // o seletor atualiza essa lista sozinho (janelas abertas depois aparecem)
    ref.lista.catch(() => {});
    const escolha = await abrirSeletor(ref, buscar, request.audioRequested && process.platform === 'win32', tipo);
    const fonte = escolha && (await ref.lista).find(f => f.id === escolha.id);
    if (!fonte) return negar();
    const resposta = { video: fonte };
    somPendente = null;
    controle.parar('nova-transmissao');   // trocou o que transmite: o controle anterior não vale mais
    fonteAtual = { id: fonte.id, name: fonte.name, display_id: fonte.display_id };
    tituloJanela = fonte.id.startsWith('window:') ? fonte.name : null;
    vigiarJanela(fonte);
    if (escolha.som) {
      // janela: só o som dela (capturado à parte e entregue ao site); tela inteira: som do computador todo
      if (fonte.id.startsWith('window:') && process.platform === 'win32') somPendente = { fonte, pid: acharPid(fonte).catch(() => null) };   // já procura o programa da janela enquanto o site prepara a live
      else resposta.audio = 'loopback';
    }
    callback(resposta);
  } finally {
    seletorAberto = false;
  }
}

// O seletor é desenhado DENTRO da janela do NX+ (não é outra janela): assim a tela cheia (F11 ou do site)
// continua como está e a barra de tarefas do Windows não aparece.
function abrirSeletor(ref, buscar, temSom, tipo) {
  return new Promise(resolve => {
    const pai = janela;
    if (!pai || pai.isDestroyed()) return resolve(null);
    const view = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'preload.js') } });
    const web = view.webContents;
    view.setBackgroundColor('#00000000');
    const ajustar = () => { const b = pai.contentView.getBounds(); view.setBounds({ x: 0, y: 0, width: b.width, height: b.height }); };
    let acabou = false;
    const fechar = resultado => {
      if (acabou) return;
      acabou = true;
      ipcMain.removeListener('seletor:resposta', responder);
      ipcMain.removeHandler('seletor:dados');
      if (!pai.isDestroyed()) {
        pai.removeListener('resize', ajustar);
        pai.removeListener('closed', cancelar);
        pai.webContents.removeListener('did-navigate', cancelar);
        pai.webContents.removeListener('render-process-gone', cancelar);
        pai.contentView.removeChildView(view);
        pai.webContents.focus();
      }
      if (!web.isDestroyed()) web.close();
      resolve(resultado);
    };
    const cancelar = () => fechar(null);
    const responder = (e, r) => { if (e.sender === web) fechar(r); };
    ipcMain.on('seletor:resposta', responder);
    ipcMain.handle('seletor:dados', async (e, refrescar) => {
      if (refrescar) { const nova = buscar(); try { await nova; ref.lista = nova; } catch {} }   // se falhar, fica com a lista anterior
      return {
        temSom,
        tipo,
        fontes: (await ref.lista).map(f => ({
          id: f.id, nome: f.name, tela: f.id.startsWith('screen:'),
          miniatura: f.thumbnail.toDataURL()
        }))
      };
    });
    pai.on('resize', ajustar);
    pai.once('closed', cancelar);
    pai.webContents.once('did-navigate', cancelar);
    pai.webContents.once('render-process-gone', cancelar);
    web.once('render-process-gone', cancelar);
    ajustar();
    pai.contentView.addChildView(view);
    web.loadFile(path.join(__dirname, 'seletor.html')).then(() => { if (!acabou) web.focus(); }).catch(cancelar);
  });
}

const aviso = texto => 'data:text/html;charset=utf-8,' + encodeURIComponent(
  '<body style="background:#0a0a0c;color:#f4f4f5;font:15px Segoe UI;display:grid;place-items:center;height:95vh;text-align:center"><div>' + texto + '</div>');

function registrar(texto) {
  try {
    require('fs').appendFileSync(app.getPath('userData') + '/nx-log.txt', new Date().toISOString() + ' ' + texto + '\n');
  } catch {}
}

// ---------- atualização do programa (GitHub Releases) ----------
let temAtualizacao = false, baixando = false, baixada = false;
autoUpdater.autoDownload = true;          // baixa sozinho, em segundo plano
autoUpdater.autoInstallOnAppQuit = true;  // instala sozinho quando o app é fechado (não derruba live)

const avisarSite = (canal, dado) => { if (janela && !janela.isDestroyed()) janela.webContents.send(canal, dado); };
autoUpdater.on('update-available', () => { temAtualizacao = true; avisarSite('nx:atualizacao'); });
autoUpdater.on('download-progress', p => avisarSite('nx:atualizacao-progresso', Math.round(p.percent)));
autoUpdater.on('update-downloaded', () => { baixada = true; if (baixando) autoUpdater.quitAndInstall(true, true); });
autoUpdater.on('error', e => {
  registrar('atualização: ' + e.message);
  if (baixando) { baixando = false; avisarSite('nx:atualizacao-erro'); }
});
ipcMain.handle('nx:tem-atualizacao', () => temAtualizacao);
ipcMain.on('nx:atualizar', e => {
  if (!doSite(e) || !temAtualizacao || baixando) return;
  baixando = true;
  if (baixada) autoUpdater.quitAndInstall(true, true);
  else autoUpdater.downloadUpdate().catch(() => {});
});
let procurouEm = 0;
function procurarAtualizacao() {
  if (!app.isPackaged || baixando || Date.now() - procurouEm < 60 * 1000) return;   // no máximo 1 vez por minuto
  procurouEm = Date.now();
  autoUpdater.checkForUpdates().catch(() => {});
}

// botões da barra de título (minimizar, maximizar, fechar)
const estadoJanela = () => ({ max: janela.isMaximized(), cheia: janela.isFullScreen() });
const daJanela = e => janela && !janela.isDestroyed() && e.sender === janela.webContents;
ipcMain.handle('nx:janela-estado', e => (daJanela(e) ? estadoJanela() : null));
ipcMain.on('nx:janela', (e, acao) => {
  if (!daJanela(e)) return;
  if (acao === 'minimizar') janela.minimize();
  else if (acao === 'maximizar' && janela.isFullScreen()) janela.setFullScreen(false);   // sai do F11
  else if (acao === 'maximizar') janela.isMaximized() ? janela.unmaximize() : janela.maximize();
  else if (acao === 'fechar') janela.close();
});

// ---------- ícone do NX+ perto do relógio (bandeja do Windows) ----------
let bandeja = null, temAviso = false;
let icones = null;   // ícone escolhido pelo usuário (ver icone-app.js)
const imagemBandeja = () => (icones ? icones.daBandeja() : path.join(__dirname, temAviso ? 'bandeja-aviso.png' : 'bandeja.png'));

function trazerJanela() {
  if (!janela || janela.isDestroyed()) return;
  if (carregando) return carregando.focus();   // ainda abrindo
  if (janela.isMinimized()) janela.restore();
  janela.show();
  janela.focus();
}

function criarBandeja() {
  bandeja = new Tray(imagemBandeja());
  bandeja.setToolTip('NX+');
  bandeja.setContextMenu(Menu.buildFromTemplate([
    { label: 'Abrir NX+', click: trazerJanela },
    { type: 'separator' },
    { label: 'Sair', click: () => app.quit() }
  ]));
  bandeja.on('click', trazerJanela);
}

// liga/desliga o quadrado vermelho
function avisoNaBandeja(tem) {
  if (temAviso === !!tem) return;
  temAviso = !!tem;
  if (bandeja) bandeja.setImage(imagemBandeja());
}
ipcMain.on('nx:notificacao', (e, tem) => { if (doSite(e)) avisoNaBandeja(tem); });
ipcMain.handle('nx:icones', e => (doSite(e) && icones ? icones.listar() : null));
ipcMain.handle('nx:icone-escolher', (e, id) => (doSite(e) && icones ? icones.escolher(id) : { ok: false }));

// ---------- janelinha de carregamento (aparece sozinha enquanto o site abre escondido) ----------
let carregando = null;
const TEMPO_SEM_INTERNET = 5000;   // sem internet por esse tempo: mostra o aviso
const TEMPO_SEM_RESPOSTA = 10000;  // o teste nem respondeu nem falhou (rede muito lenta): espera até aqui
const TEMPO_LIMITE = 45000;        // com internet, abre o app mesmo que o site não diga que está pronto
const TEMPO_TRANSICAO = 600;       // duração do app aparecendo
let carregandoDesde = 0;
const tempoNaTela = () => Date.now() - carregandoDesde;
let rodada = 0;                    // cada "Tentar de novo" começa uma rodada nova
let temInternet = false, internetFalhou = false, paginaOk = false, paginaFalhou = false;

function abrirCarregamento() {
  carregandoDesde = Date.now();
  carregando = new BrowserWindow({
    width: 248, height: 308, frame: false, transparent: true, resizable: false,
    maximizable: false, fullscreenable: false, center: true, show: false, icon: __dirname + '/icon.png'
  });
  carregando.once('ready-to-show', () => {
    if (!carregando) return;
    carregandoDesde = Date.now();   // os 5 s contam a partir de quando ela aparece
    carregando.show();
  });
  // fechou a janelinha antes de o app abrir (Alt+F4): sai do programa
  carregando.on('closed', () => { carregando = null; if (!mostrada) app.quit(); });
  carregando.webContents.on('did-navigate-in-page', (e, url) => { if (url.endsWith('#tentar')) tentar(); });
  carregando.loadFile(path.join(__dirname, 'carregamento.html')).catch(e => registrar('carregamento: ' + e.message));
}

let mostrada = false;
function mostrarJanela() {
  if (mostrada || !janela || janela.isDestroyed()) return;
  mostrada = true;
  janela.setOpacity(0);
  janela.show();
  janela.focus();
  if (carregando) carregando.destroy();
  aparecerSuave();
}

// o app surge aos poucos e desacelera no final
function aparecerSuave() {
  const inicio = Date.now();
  const passo = () => {
    if (!janela || janela.isDestroyed()) return;
    const p = Math.min((Date.now() - inicio) / TEMPO_TRANSICAO, 1);
    janela.setOpacity(p * (2 - p));
    if (p < 1) setTimeout(passo, 16);
  };
  passo();
}

const estadoCarregamento = semInternet => {
  if (carregando) carregando.webContents.executeJavaScript(`estado(${semInternet})`).catch(() => {});
};

// testa a internet de verdade (um Wi-Fi sem internet também conta como "sem internet")
async function testarInternet(minha) {
  if (minha !== rodada || mostrada) return;
  try {
    if (!net.isOnline()) throw new Error('offline');
    const r = await net.fetch(SITE + '/manifest.webmanifest', { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(12000) });
    if (r.status >= 500) throw new Error('servidor ' + r.status);
    if (minha === rodada) temInternet = true;
  } catch {
    if (minha !== rodada) return;
    internetFalhou = true;
    setTimeout(() => testarInternet(minha), 1000);
  }
}

function carregarSite() {
  paginaOk = paginaFalhou = false;
  janela.loadURL(SITE + '/?semAbertura').catch(() => {});   // o site não repete a tela de carregamento
}

// troca a janelinha pelo app assim que o site estiver pronto
async function esperarSite(minha) {
  if (minha !== rodada || mostrada || !janela || janela.isDestroyed()) return;
  if (temInternet && (internetFalhou || paginaFalhou)) {   // a conexão voltou: carrega o site de novo, inteiro
    internetFalhou = false;
    carregarSite();
  }
  const pronto = paginaOk && !paginaFalhou && await janela.webContents.executeJavaScript(
    "(() => { const app = document.getElementById('app'); return !!(app && app.firstElementChild && !app.querySelector(':scope > .skeleton')); })()"
  ).catch(() => false);
  if (minha !== rodada) return;
  const passou = tempoNaTela();
  if (temInternet && (pronto || passou >= TEMPO_LIMITE)) return mostrarJanela();
  if (!temInternet && passou >= TEMPO_SEM_INTERNET && (internetFalhou || passou >= TEMPO_SEM_RESPOSTA)) {
    rodada++;   // para os testes até a pessoa clicar em "Tentar de novo"
    janela.webContents.stop();
    return estadoCarregamento(true);
  }
  setTimeout(() => esperarSite(minha), 150);
}

function comecarRodada() {
  const minha = ++rodada;
  carregandoDesde = Date.now();
  temInternet = internetFalhou = false;
  testarInternet(minha);
  return minha;
}

function tentar() {
  if (mostrada || !janela || janela.isDestroyed()) return;
  estadoCarregamento(false);
  const minha = comecarRodada();
  carregarSite();
  esperarSite(minha);
}

async function iniciar() {
  session.defaultSession.setDisplayMediaRequestHandler((req, cb) => {
    escolherTela(req, cb).catch(e => { registrar('tela: ' + e.message); try { cb({}); } catch {} });
  });
  criarBandeja();
  abrirCarregamento();
  janela = new BrowserWindow({
    show: false,
    width: 1280, height: 720, autoHideMenuBar: false, frame: false,
    backgroundColor: '#0a0a0c', icon: __dirname + '/icon.png',
    // sem "economia" em segundo plano: a voz precisa responder na hora com o NX+ minimizado
    webPreferences: { preload: path.join(__dirname, 'preload-site.js'), backgroundThrottling: false }
  });
  icones = criarIcones({ app, shell, janelas: () => [janela, carregando], bandeja: () => bandeja, temAviso: () => temAviso, registrar });
  icones.aplicar();   // volta com o ícone escolhido da última vez
  janela.setMenuBarVisibility(false);   // sem a barra File/Edit/View/Window (nem com Alt); F11, Ctrl+R e zoom continuam
  // barra de título própria: avisa a página quando maximiza ou entra em tela cheia
  for (const ev of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen', 'enter-html-full-screen', 'leave-html-full-screen'])
    janela.on(ev, () => { if (!janela.isDestroyed()) janela.webContents.send('nx:janela-estado', estadoJanela()); });
  janela.webContents.on('did-navigate', pararSom);
  janela.webContents.on('did-navigate', () => avisoNaBandeja(false));
  janela.webContents.on('before-input-event', (ev, i) => { if (i.type === 'keyDown' && ptt.bloquearRemota(i.code)) ev.preventDefault(); });
  janela.webContents.on('did-navigate', ptt.parar);
  janela.webContents.on('did-navigate', () => { fonteAtual = null; controle.parar('site-recarregou'); discord.atualizar(null); });
  janela.webContents.on('render-process-gone', ptt.parar);
  janela.webContents.on('render-process-gone', () => { fonteAtual = null; controle.parar('site-caiu'); discord.atualizar(null); });
  // a página do site travou/caiu (tela preta): registra o motivo e recarrega sozinha (no máximo 3 vezes por minuto)
  const quedas = [];
  janela.webContents.on('render-process-gone', (e, d) => {
    registrar('página caiu: ' + (d && d.reason) + ' (código ' + (d && d.exitCode) + ')');
    const agora = Date.now(); while (quedas.length && agora - quedas[0] > 60000) quedas.shift();
    quedas.push(agora);
    if (!janela || janela.isDestroyed()) return;
    if (quedas.length > 3) return void janela.loadURL(aviso('O NX+ travou várias vezes.<br><br><a style="color:#e50914" href="' + SITE + '">Tentar de novo</a>')).catch(() => {});
    setTimeout(() => { if (janela && !janela.isDestroyed()) janela.loadURL(SITE).catch(() => {}); }, 500);
  });
  janela.webContents.on('unresponsive', () => registrar('página não respondeu'));
  app.on('child-process-gone', (e, d) => registrar('processo caiu: ' + d.type + ' / ' + d.reason));
  janela.on('closed', pararSom);
  janela.on('closed', () => controle.parar('janela-fechada'));
  discord.iniciar();
  janela.webContents.on('console-message', (e, nivel, msg) => { if (nivel >= 3) registrar('site: ' + msg); });
  janela.webContents.on('did-finish-load', () => { paginaOk = true; });
  janela.webContents.on('did-fail-load', (e, codigo, motivo, url, principal) => {
    if (!principal || codigo === -3) return;
    registrar('falha ao carregar: ' + motivo);
    paginaFalhou = true;
    if (!mostrada) return;   // ainda abrindo: quem cuida é a janelinha de carregamento
    janela.loadURL(aviso('Não consegui abrir o NX+.<br>Confira a internet.<br><br><a style="color:#e50914" href="' + SITE + '">Tentar de novo</a>')).catch(() => {});
  });
  const minha = comecarRodada();
  // apaga só o site guardado (o login continua salvo), sem travar a abertura
  await Promise.race([
    Promise.all([
      session.defaultSession.clearCache(),
      session.defaultSession.clearStorageData({ origin: SITE, storages: ['serviceworkers', 'cachestorage'] })
    ]),
    new Promise(r => setTimeout(r, 3000))
  ]).catch(e => registrar('cache: ' + e.message));
  if (minha === rodada) { carregarSite(); esperarSite(minha); }
  procurarAtualizacao();
  setInterval(procurarAtualizacao, 5 * 60 * 1000);
  app.on('browser-window-focus', procurarAtualizacao);   // voltou pro NX+: confere na hora
}

// uma janela só: abrir de novo traz a que já existe para a frente
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    trazerJanela();
  });
  app.whenReady().then(iniciar).catch(e => registrar('abrir: ' + e.message));
}

app.on('before-quit', pararSom);
app.on('before-quit', () => controle.parar('app-fechando'));
app.on('before-quit', () => { discord.parar().catch(() => {}); });
app.on('window-all-closed', () => app.quit());
