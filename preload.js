const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  searchText:   (args)        => ipcRenderer.invoke('search:text', args),
  searchSimilar:(args)        => ipcRenderer.invoke('search:similar', args),
  searchCombo:  (args)        => ipcRenderer.invoke('search:combo', args),
  getCard:      (id)          => ipcRenderer.invoke('card:get', id),
  getImage:     (id, uri)     => ipcRenderer.invoke('image:get', id, uri),
});
