const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  searchText:    (args)         => ipcRenderer.invoke('search:text', args),
  searchSimilar: (args)         => ipcRenderer.invoke('search:similar', args),
  searchCombo:   (args)         => ipcRenderer.invoke('search:combo', args),
  getCard:       (id)           => ipcRenderer.invoke('card:get', id),
  getPrintings:  (faceName)     => ipcRenderer.invoke('card:getPrintings', faceName),
  getImage:      (id, uri)      => ipcRenderer.invoke('image:get', id, uri),
  getSettings:   ()             => ipcRenderer.invoke('settings:get'),
  setSettings:   (settings)     => ipcRenderer.invoke('settings:set', settings),
  openDirectory: ()             => ipcRenderer.invoke('dialog:openDirectory'),
  openFile:      (opts)         => ipcRenderer.invoke('dialog:openFile', opts),
  openExternal:  (url)          => ipcRenderer.invoke('shell:openExternal', url),
});
