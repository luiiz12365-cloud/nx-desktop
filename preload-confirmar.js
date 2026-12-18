// Preload da janela de confirmação do controle: só expõe "dados" e "responder", presos ao token desta janela.
const { contextBridge, ipcRenderer } = require('electron');
const token = new URLSearchParams(location.search).get('t') || '';
contextBridge.exposeInMainWorld('confirmarControle', {
  dados: () => ipcRenderer.invoke('nx:confirmar-controle-dados', token),
  responder: ok => ipcRenderer.send('nx:confirmar-controle-resposta', token, ok === true)
});
