// Preload da janela de confirmação do controle: só expõe "responder". O app só aceita a resposta vinda desta janela.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('confirmarControle', {
  responder: ok => ipcRenderer.send('nx:confirmar-controle-resposta', ok === true)
});
