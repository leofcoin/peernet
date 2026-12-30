const {contextBridge,ipcRenderer}=require('electron')
contextBridge.exposeInMainWorld('peernetBrowser',Object.freeze({
 navigate:address=>ipcRenderer.invoke('gateway:navigate',address),
 back:()=>ipcRenderer.invoke('gateway:back'),
 forward:()=>ipcRenderer.invoke('gateway:forward'),
 reload:()=>ipcRenderer.invoke('gateway:reload'),
 onState:callback=>{if(typeof callback!=='function')return;ipcRenderer.on('gateway:state',(_event,state)=>callback(state))}
}))
