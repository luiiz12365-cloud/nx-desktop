const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('seletor', {
  dados: () => ipcRenderer.invoke('seletor:dados'),
  responder: r => ipcRenderer.send('seletor:resposta', r)
});
