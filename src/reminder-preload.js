// Bridge for the reminder pop-up: it can only receive its list and report button clicks.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('reminderHub', {
  ready: () => ipcRenderer.send('reminder:ready'),
  act: (key, action, minutes) => ipcRenderer.send('reminder:action', { key, action, minutes }),
  onList: (cb) => ipcRenderer.on('reminders', (_e, data) => cb(data)),
});
