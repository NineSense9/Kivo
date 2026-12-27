const { contextBridge, ipcRenderer, webUtils } = require("electron");

function subscribe(channel, cb) {
  const handler = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld("kivoDesktop", {
  isDesktop: true,
  services: (action,value) => ipcRenderer.invoke("kivo:services",action,value),
  history: (action,args) => ipcRenderer.invoke("kivo:history",action,args),
  onUpdate: cb => subscribe("kivo:update-state",cb),
  updates: action => ipcRenderer.invoke("kivo:updates",action),
  platform: process.platform,
  petClick: () => ipcRenderer.send("kivo:pet-click"),
  petDrag: (dx, dy) => ipcRenderer.send("kivo:pet-drag", { dx, dy }),
  petMenu: () => ipcRenderer.send("kivo:pet-menu"),
  setClickThrough: (through) => ipcRenderer.send("kivo:click-through", Boolean(through)),
  getFilePath: (file) => {
    try {
      if (webUtils && typeof webUtils.getPathForFile === "function") {
        const resolved = webUtils.getPathForFile(file);
        if (resolved) return resolved;
      }
      return typeof file?.path === "string" ? file.path : "";
    } catch {
      return typeof file?.path === "string" ? file.path : "";
    }
  },
  statLocalFile: (filePath) => ipcRenderer.invoke("kivo:stat-local-file", filePath),
  onCuaHotkey: cb => subscribe("kivo:cua-hotkey-stop",cb),
  localStopReceipt: id => ipcRenderer.invoke("kivo:cua-hotkey-local",id),
  reportCuaStop: message=>ipcRenderer.send("kivo:cua-stop-feedback",message),
  cuaShortcut: ()=>ipcRenderer.invoke("kivo:cua-shortcut"),
  confirmCuaPaint: id => ipcRenderer.invoke("kivo:cua-paint", id),
  setCuaOverlayVisible: (visible, target) => ipcRenderer.invoke("kivo:cua-overlay-visible", Boolean(visible), target),
  openConsole: (route) => ipcRenderer.send("kivo:open-console", route || "/"),
  openCall: () => ipcRenderer.send("kivo:open-call"),
  openQuickDispatch: () => ipcRenderer.send("kivo:open-quick"),
  hidePopover: () => ipcRenderer.send("kivo:hide-popover"),
  notify: (payload) => ipcRenderer.send("kivo:notify", payload),
  pickDirectory: (defaultPath) => ipcRenderer.invoke("kivo:pick-directory", defaultPath),
  consumedKey: key => ipcRenderer.invoke("kivo:consumed-key",key),
  roots: (action,id) => ipcRenderer.invoke("kivo:roots",action,id),
  skills: (action,payload) => ipcRenderer.invoke("kivo:skills",action,payload),
  memory: (action,payload) => ipcRenderer.invoke("kivo:memory",action,payload),
  savedFile: (action,entry) => ipcRenderer.invoke("kivo:saved-file",action,entry),
  openSavedFolder: (taskId) => ipcRenderer.invoke("kivo:saved-folder",taskId),
  openPath: (targetPath) => ipcRenderer.invoke("kivo:open-path", targetPath),
  getDesktopPrefs: () => ipcRenderer.invoke("kivo:get-desktop-prefs"),
  setDesktopPrefs: (patch) => ipcRenderer.invoke("kivo:set-desktop-prefs", patch),
  windowControl: (action) => ipcRenderer.send("kivo:window", action),
  onCursor: (cb) => subscribe("kivo:cursor", cb),
  onNavigate: (cb) => subscribe("kivo:navigate", cb),
  onStartCall: (cb) => subscribe("kivo:start-call", cb),
  onQuickDispatch: (cb) => subscribe("kivo:quick-dispatch", cb),
  onPowerState: (cb) => subscribe("kivo:power-state", cb),
  onConfirmRequest: (cb) => {
    const off = subscribe("kivo:confirm-request", cb);
    ipcRenderer.send("kivo:confirm-ready", true);
    return () => {
      off();
      ipcRenderer.send("kivo:confirm-ready", false);
    };
  },
  replyConfirm: (id, confirmed) => ipcRenderer.invoke("kivo:confirm-reply", { id, confirmed: Boolean(confirmed) }),
});
