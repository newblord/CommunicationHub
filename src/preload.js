// The only bridge between the UI and the main process. Tokens never cross it.
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('hub', {
  auth: {
    state: () => invoke('auth:state'),
    signIn: (kind) => invoke('auth:signIn', kind),
    connect: (feature) => invoke('auth:connect', feature),
    cancel: () => invoke('auth:cancel'),
    signOut: (id) => invoke('auth:signOut', id),
    signOutAll: () => invoke('auth:signOutAll'),
    switchTo: (id) => invoke('auth:switch', id),
    importClient: () => invoke('auth:importClient'),
  },
  settings: {
    get: () => invoke('settings:get'),
    set: (patch) => invoke('settings:set', patch),
    startWithWindows: (on) => invoke('settings:startWithWindows', on),
    onChanged: (cb) => ipcRenderer.on('settings-changed', (_e, s) => cb(s)),
  },
  api: (req) => invoke('api', req),
  mail: {
    pickAttachments: (kind) => invoke('mail:pick', kind),
    send: (msg) => invoke('mail:send', msg),
    saveAttachment: (args) => invoke('mail:save', args),
  },
  chat: {
    upload: (args) => invoke('chat:upload', args),
    preview: (args) => invoke('chat:preview', args),
    save: (args) => invoke('chat:save', args),
  },
  gifs: {
    enabled: () => invoke('gifs:enabled'),
    search: (args) => invoke('gifs:search', args),
  },
  openExternal: (url) => invoke('shell:open', url),
  showItem: (p) => invoke('shell:showItem', p),
  setBadges: (b) => ipcRenderer.send('badges', b),
  focus: () => ipcRenderer.send('focus'),
  notify: (n) => invoke('notify', n),
  showReminder: (r) => invoke('reminder:show', r),
  onReminderOpen: (cb) => ipcRenderer.on('reminder-open', (_e, key) => cb(key)),
  onNotificationClick: (cb) => ipcRenderer.on('notification-click', (_e, id) => cb(id)),
  onAuthChanged: (cb) => ipcRenderer.on('auth-changed', (_e, data) => cb(data)),
  onDrawCount: (cb) => ipcRenderer.on('draw-count', (_e, n) => cb(n)),
  countDrawn: (n, url) => ipcRenderer.send('count-drawn', n, url),
  onZoom: (cb) => ipcRenderer.on('zoom', (_e, direction) => cb(direction)),
  onNavigate: (cb) => ipcRenderer.on('navigate', (_e, id) => cb(id)),
  otherUnread: () => invoke('accounts:unread'),
  onOtherUnread: (cb) => ipcRenderer.on('accounts-unread', (_e, map) => cb(map)),
  onOpenThread: (cb) => ipcRenderer.on('open-thread', (_e, id) => cb(id)),
});
