import { contextBridge, ipcRenderer } from 'electron'

const api = {
  getSettings: (): Promise<Record<string, string>> => ipcRenderer.invoke('settings:get'),
  saveSettings: (s: Record<string, string>): Promise<boolean> =>
    ipcRenderer.invoke('settings:save', s),
  importCcswitch: (): Promise<Record<string,string>|null> => ipcRenderer.invoke('settings:import-ccswitch'),
  pickWorkspace: (): Promise<string> => ipcRenderer.invoke('workspace:pick'),
  sendChat: (sessionId: string, text: string, image?: string): Promise<boolean> =>
    ipcRenderer.invoke('chat:send', sessionId, text, image),
  stopChat: (): Promise<boolean> => ipcRenderer.invoke('chat:stop'),
  listFiles: (): Promise<string[]> => ipcRenderer.invoke('workspace:files'),
  readFile: (rel: string): Promise<string> => ipcRenderer.invoke('workspace:read', rel),
  runTerminal: (cmd: string): Promise<string> => ipcRenderer.invoke('terminal:run', cmd),
  gitPanel: (): Promise<string> => ipcRenderer.invoke('git:panel'),
  restoreCheckpoint: (): Promise<string> => ipcRenderer.invoke('checkpoint:restore'),
  testConnection: (): Promise<{ok:boolean;models?:string[];message?:string}> => ipcRenderer.invoke('settings:test'),
  resetChat: (sessionId: string): Promise<boolean> => ipcRenderer.invoke('chat:reset', sessionId),
  respondApproval: (id: string, ok: boolean): Promise<boolean> =>
    ipcRenderer.invoke('approval:respond', id, ok),
  onChatEvent: (cb: (event: unknown) => void): void => {
    ipcRenderer.on('chat:event', (_e, payload) => cb(payload))
  }
}

contextBridge.exposeInMainWorld('tuforge', api)

export type TuForgeApi = typeof api
