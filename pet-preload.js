const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('petBridge', {
  getWinPos:  ()        => ipcRenderer.invoke('pet-get-pos'),
  setWinPos:  (x, y)    => ipcRenderer.send('pet-set-pos', { x, y }),
  savePos:    ()        => ipcRenderer.send('pet-save-pos'),
  showMenu:   ()        => ipcRenderer.send('pet-show-menu'),
  savePetType:(t)       => ipcRenderer.send('pet-save-type', { petType: t }),
  onMood:     cb        => ipcRenderer.on('pet-mood', (_, d) => cb(d)),
  onSay:      cb        => ipcRenderer.on('pet-say',  (_, d) => cb(d)),
  onType:     cb        => ipcRenderer.on('pet-type', (_, d) => cb(d)),
  onListening:cb        => ipcRenderer.on('pet-listening', (_, d) => cb(d)),
});
