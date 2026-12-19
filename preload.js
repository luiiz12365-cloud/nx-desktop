const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('seletor', {
  dados: refrescar => ipcRenderer.invoke('seletor:dados', !!refrescar),
  responder: r => ipcRenderer.send('seletor:resposta', r)
});
