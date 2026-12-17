const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("kivoDesktop", {
  isFloatingShell: true,
  setExpanded: (expanded) => ipcRenderer.send("kivo:set-expanded", Boolean(expanded)),
});
