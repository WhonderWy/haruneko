declare var ipcRenderer: Pick<Electron.IpcRenderer, 'invoke' | 'send' | 'on'> & { supportsProxyConfig?: boolean };
