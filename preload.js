'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vmRemote', {
  getState: () => ipcRenderer.invoke('state:get'),
  onState: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('state', listener);
    return () => ipcRenderer.removeListener('state', listener);
  },
  copy: (text) => ipcRenderer.invoke('copy', text),
  regenerateToken: () => ipcRenderer.invoke('token:regenerate'),
  setOpenAtLogin: (value) => ipcRenderer.invoke('login:set', value),
  quit: () => ipcRenderer.invoke('app:quit'),
});
