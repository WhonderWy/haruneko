import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('ipcRenderer', {
    supportsProxyConfig: true,
    pathForFile: (file: File) => webUtils.getPathForFile(file),
    invoke: ipcRenderer.invoke.bind(ipcRenderer),
    on: ipcRenderer.on.bind(ipcRenderer),
});
