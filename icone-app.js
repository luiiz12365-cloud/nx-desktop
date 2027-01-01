// Ícone escolhido pelo usuário: troca na hora a barra de tarefas e os atalhos.
// O ícone perto do relógio (bandeja) não muda.
// O "classico" é o ícone original do app. O .exe e o instalador continuam sempre com ele.
const path = require('path');
const fs = require('fs');

const PADRAO = 'classico';

// avisa o Windows que ícones mudaram, para ele largar o cache (SHCNE_ASSOCCHANGED)
let shChangeNotify = null;
function avisarExplorer() {
  if (!shChangeNotify) shChangeNotify = require('koffi').load('shell32.dll').func('void __stdcall SHChangeNotify(long event, uint flags, void *a, void *b)');
  shChangeNotify(0x08000000, 0, null, null);
}

function criarIcones({ app, shell, janelas, registrar = () => {}, plataforma = process.platform, avisar = avisarExplorer }) {
  const pasta = app.isPackaged ? path.join(process.resourcesPath, 'icones') : path.join(__dirname, 'icones');
  const salvo = () => path.join(app.getPath('userData'), 'icone.json');
  let lista = [];
  try { lista = JSON.parse(fs.readFileSync(path.join(pasta, 'lista.json'), 'utf8')); } catch (e) { registrar('ícones: ' + e.message); }
  const existe = id => lista.some(i => i.id === id);

  let atual = PADRAO;
  try { const id = JSON.parse(fs.readFileSync(salvo(), 'utf8')).id; if (existe(id)) atual = id; } catch {}   // primeira vez: sem arquivo

  const daJanela = () => (atual === PADRAO ? path.join(__dirname, 'icon.png') : path.join(pasta, atual + '.ico'));

  // atalhos que o instalador criou e o fixado na barra de tarefas
  function atalhos(arquivo) {
    const dados = app.getPath('appData');
    for (const lnk of [
      path.join(app.getPath('desktop'), 'NX+.lnk'),
      path.join(dados, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'NX+.lnk'),
      path.join(dados, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar', 'NX+.lnk')
    ]) {
      try {
        if (!fs.existsSync(lnk)) continue;
        const a = shell.readShortcutLink(lnk);
        if (path.resolve(a.target).toLowerCase() !== path.resolve(process.execPath).toLowerCase()) continue;   // atalho de outra coisa: não mexe
        if (a.icon === arquivo) continue;
        shell.writeShortcutLink(lnk, 'update', { ...a, icon: arquivo, iconIndex: 0 });
      } catch (e) { registrar('atalho: ' + e.message); }
    }
  }

  // o Windows só relê o ícone quando o botão da barra de tarefas nasce de novo
  function recriarBotao(j) {
    if (!j || j.isDestroyed() || !j.isVisible()) return;
    j.setSkipTaskbar(true);
    setTimeout(() => { if (!j.isDestroyed()) j.setSkipTaskbar(false); }, 200);
  }

  function aplicar(trocou = false) {
    const windows = plataforma === 'win32' && app.isPackaged;
    const arquivo = atual === PADRAO ? process.execPath : path.join(pasta, atual + '.ico');
    for (const j of janelas()) {
      if (!j || j.isDestroyed()) continue;
      try {
        j.setIcon(daJanela());
        if (windows) j.setAppDetails({ appId: 'com.nx.plus', appIconPath: arquivo, appIconIndex: 0, relaunchCommand: '"' + process.execPath + '"', relaunchDisplayName: 'NX+' });
      } catch (e) { registrar('ícone da janela: ' + e.message); }
    }
    if (!windows) return;
    atalhos(arquivo);
    if (!trocou) return;
    try { avisar(); } catch (e) { registrar('cache de ícones: ' + e.message); }
    for (const j of janelas()) recriarBotao(j);
  }

  function escolher(id) {
    if (!existe(id)) return { ok: false };
    atual = id;
    try { fs.writeFileSync(salvo(), JSON.stringify({ id })); } catch (e) { registrar('salvar ícone: ' + e.message); }
    aplicar(true);
    return { ok: true, atual };
  }

  const listar = () => ({
    atual,
    lista: lista.map(i => ({ ...i, img: 'data:image/png;base64,' + fs.readFileSync(path.join(pasta, i.id + '.png')).toString('base64') }))
  });

  return { aplicar, escolher, listar };
}

module.exports = { criarIcones };
