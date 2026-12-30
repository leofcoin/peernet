/** Optional local Electron shell. Electron is supplied by the operator, not
 * downloaded or bundled by Peernet. Remote content never shares the toolbar's
 * preload, Node context or persistent browser profile. */
import {app,BrowserWindow,WebContentsView,session,ipcMain} from 'electron'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {isAbsolute} from 'node:path'
import {lstatSync,realpathSync} from 'node:fs'

const port=Number(process.env.PEERNET_GATEWAY_PORT)
const profile=process.env.PEERNET_BROWSER_PROFILE
if(!Number.isInteger(port)||port<1||port>65535||!profile||!isAbsolute(profile)||
 realpathSync(profile)!==profile||!lstatSync(profile).isDirectory()||
 (lstatSync(profile).mode&0o077)!==0||lstatSync(profile).uid!==process.getuid?.())throw Error('Explicit private local Peernet browser profile and proxy required')
app.setName('Peernet Browser')
app.setPath('userData',profile)
app.commandLine.appendSwitch('disable-quic')
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('disable-sync')
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy','disable_non_proxied_udp')
app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND, EXCLUDE 127.0.0.1')
const preferences={nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,allowRunningInsecureContent:false,webviewTag:false}
const validUrl=input=>{
 if(typeof input!=='string'||input.length>2048)return null
 try{const u=new URL(input.includes('://')?input:'https://'+input);if(u.protocol!=='https:'||u.username||u.password||u.port&&u.port!=='443'||!u.hostname)return null;return u.href}catch{return null}
}
function restrictRequests(s){
 s.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false))
 s.setPermissionCheckHandler(()=>false)
 s.on('will-download',event=>event.preventDefault())
 if(typeof s.setDisplayMediaRequestHandler==='function')s.setDisplayMediaRequestHandler((_request,callback)=>callback({}))
}
app.on('certificate-error',(event,_contents,_url,_error,_certificate,callback)=>{event.preventDefault();callback(false)})
app.on('login',(event,_contents,_details,_authInfo,callback)=>{event.preventDefault();callback()})
app.on('window-all-closed',()=>app.quit())
await app.whenReady()
const remoteSession=session.fromPartition('peernet-gateway-'+randomUUID(),{cache:false})
restrictRequests(remoteSession)
remoteSession.webRequest.onBeforeRequest((details,callback)=>callback({cancel:!details.url.startsWith('https://')}))
await remoteSession.setProxy({mode:'fixed_servers',proxyRules:'http=127.0.0.1:'+port+';https=127.0.0.1:'+port,proxyBypassRules:'<-loopback>'})
await remoteSession.closeAllConnections()
restrictRequests(session.defaultSession)
const shell=new BrowserWindow({width:1240,height:840,minWidth:540,minHeight:380,show:false,backgroundColor:'#111827',
 webPreferences:{...preferences,preload:fileURLToPath(new URL('./preload.cjs',import.meta.url))}})
const remote=new WebContentsView({webPreferences:{...preferences,session:remoteSession}})
shell.setMenuBarVisibility(false)
shell.contentView.addChildView(remote)
const resize=()=>{const {width,height}=shell.getContentBounds();remote.setBounds({x:0,y:58,width,height:Math.max(0,height-58)})}
shell.on('resize',resize);resize()
const wc=remote.webContents,toolbar=shell.webContents
toolbar.setWindowOpenHandler(()=>({action:'deny'}));toolbar.on('will-navigate',e=>e.preventDefault());toolbar.on('will-redirect',e=>e.preventDefault())
wc.setWindowOpenHandler(()=>({action:'deny'}))
for(const event of ['will-navigate','will-redirect'])wc.on(event,(e,url)=>{if(!validUrl(e.url??url))e.preventDefault()})
wc.on('will-attach-webview',event=>event.preventDefault())
const update=(message='')=>{if(toolbar.isDestroyed()||wc.isDestroyed())return;toolbar.send('gateway:state',{address:validUrl(wc.getURL())??'',loading:wc.isLoading(),back:wc.navigationHistory.canGoBack(),forward:wc.navigationHistory.canGoForward(),message})}
const navigate=async input=>{const url=validUrl(input);if(!url){update('Enter an HTTPS address');return}try{await wc.loadURL(url)}catch{update('Page unavailable through the gateway. No direct fallback.')}}
function allowed(event){return event.sender===toolbar}
ipcMain.handle('gateway:navigate',(event,input)=>{if(!allowed(event))return;void navigate(input)})
ipcMain.handle('gateway:back',event=>{if(allowed(event)&&wc.navigationHistory.canGoBack())wc.navigationHistory.goBack()})
ipcMain.handle('gateway:forward',event=>{if(allowed(event)&&wc.navigationHistory.canGoForward())wc.navigationHistory.goForward()})
ipcMain.handle('gateway:reload',event=>{if(allowed(event))wc.reload()})
for(const event of ['did-navigate','did-navigate-in-page','did-start-loading','did-stop-loading'])wc.on(event,()=>update())
wc.on('did-fail-load',(_event,code,_description,_url,main)=>{if(main&&code!==-3)update('Page unavailable through the gateway. No direct fallback.')})
toolbar.on('did-finish-load',()=>{update();shell.show();void navigate(process.env.PEERNET_GATEWAY_URL||'https://example.com')})
shell.on('closed',()=>{try{wc.close()}catch{}app.quit()})
await shell.loadFile(fileURLToPath(new URL('./toolbar.html',import.meta.url)))
