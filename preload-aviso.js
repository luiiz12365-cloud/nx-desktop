// Preload da janelinha "X está controlando seu PC": só deixa a barrinha ser arrastada.
// O resto do aviso deixa o mouse passar direto (o controlador remoto continua clicando no que está embaixo).
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('nxAviso', {
  interativo: v => ipcRenderer.send('nx:aviso-interativo', v === true),   // true só enquanto o mouse está na barrinha de arrastar
  parar: () => ipcRenderer.send('nx:aviso-parar'),
  mover: (x, y) => ipcRenderer.send('nx:aviso-mover', Number(x), Number(y))
});
