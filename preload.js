const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('oai', {
  platform: process.platform,
  minimize:()=>ipcRenderer.send('window-minimize'),
  maximize:()=>ipcRenderer.send('window-maximize'),
  close:   ()=>ipcRenderer.send('window-close'),
  // Auth
  register:       o=>ipcRenderer.invoke('auth-register',o),
  login:          o=>ipcRenderer.invoke('auth-login',o),
  logout:         ()=>ipcRenderer.invoke('auth-logout'),
  getSession:     ()=>ipcRenderer.invoke('auth-session'),
  getTokens:      o=>ipcRenderer.invoke('auth-tokens',o),
  deductTokens:   o=>ipcRenderer.invoke('auth-deduct',o),
  restoreSession: e=>ipcRenderer.invoke('restore-session',e),
  saveSession:    e=>ipcRenderer.invoke('save-session',e),
  clearSession:   ()=>ipcRenderer.invoke('clear-session'),
  getSavedSession:()=>ipcRenderer.invoke('get-saved-session'),
  // Store
  readStore:  ()=>ipcRenderer.invoke('store-read'),
  writeStore: d=>ipcRenderer.invoke('store-write',d),
  getSystemInfo:()=>ipcRenderer.invoke('get-system-info'),
  // Web
  fetchUrl:    o=>ipcRenderer.invoke('fetch-url',o),
  webSearch:   (query,maxPages)=>ipcRenderer.invoke('web-search',{query,maxPages}),
  deepAnalyse: o=>ipcRenderer.invoke('deep-analyse',o),
  openUrl:     u=>ipcRenderer.invoke('open-url',u),
  sendEmail:   o=>ipcRenderer.invoke('send-email',o),
  verifySmtp:  ()=>ipcRenderer.invoke('verify-smtp'),
  generateTextImage: o=>ipcRenderer.invoke('generate-text-image',o),
  // Offline speech (Whisper)
  transcribeAudio: o=>ipcRenderer.invoke('transcribe-audio',o),
  whisperStatus:   ()=>ipcRenderer.invoke('whisper-status'),
  whisperPreload:  ()=>ipcRenderer.invoke('whisper-preload'),
  // Kokoro neural TTS (offline)
  kokoroSpeak:     (text,voice,speed)=>ipcRenderer.invoke('tts-kokoro',{text,voice,speed}),
  kokoroStatus:    ()=>ipcRenderer.invoke('kokoro-status'),
  kokoroPreload:   ()=>ipcRenderer.invoke('kokoro-preload'),
  // Commands
  runCommand:  t=>ipcRenderer.invoke('run-command',t),
  // PC Scanner
  startPcScan: ()=>ipcRenderer.invoke('start-pc-scan'),
  getScanData: ()=>ipcRenderer.invoke('get-scan-data'),
  findApp:     o=>ipcRenderer.invoke('find-app',o),
  launchApp:   o=>ipcRenderer.invoke('launch-app',o),
  launchDirect:(app)=>ipcRenderer.invoke('launch-direct',{app}),
  // Activity
  getActivity:      o=>ipcRenderer.invoke('get-activity',o),
  getFavorites:     o=>ipcRenderer.invoke('get-favorites',o),
  getActivityCtx:   ()=>ipcRenderer.invoke('get-activity-context'),
  getBrowserHistory:()=>ipcRenderer.invoke('get-browser-history'),
  trackActivity:    o=>ipcRenderer.invoke('track-activity',o),
  // Image gen
  checkImgGen:    ()=>ipcRenderer.invoke('check-imggen'),
  generateImage:  o=>ipcRenderer.invoke('generate-image',o),
  // AI
  chat:               o=>ipcRenderer.invoke('chat',o),
  // Streaming chat: same result as chat(), but answer tokens arrive live on 'chat-token' (local
  // AND cloud brains) and any chain-of-thought on 'chat-reasoning' — kept separate so the voice
  // pipeline, which only hears chat-token, can never speak a model's private reasoning.
  chatStream:         o=>ipcRenderer.invoke('chat-stream',o),
  onChatToken:        cb=>{ const h=(_,d)=>{ try{ cb(d); }catch(_){} }; ipcRenderer.on('chat-token',h); return ()=>ipcRenderer.removeListener('chat-token',h); },
  onChatReasoning:    cb=>{ const h=(_,d)=>{ try{ cb(d); }catch(_){} }; ipcRenderer.on('chat-reasoning',h); return ()=>ipcRenderer.removeListener('chat-reasoning',h); },
  // Which brain is answering (cloud/remote/local/none + model label, tier, highEnd) — and a push
  // whenever that changes (key saved, model loaded, network toggled).
  brainStatus:        ()=>ipcRenderer.invoke('brain-status'),
  onBrainChanged:     cb=>{ const h=(_,d)=>{ try{ cb(d); }catch(_){} }; ipcRenderer.on('brain-changed',h); return ()=>ipcRenderer.removeListener('brain-changed',h); },
  // Remote compute (offload to another PC/VPS the user controls)
  remoteGet:          ()=>ipcRenderer.invoke('remote-get'),
  remoteSet:          o=>ipcRenderer.invoke('remote-set',o),
  remoteTest:         o=>ipcRenderer.invoke('remote-test',o||{}),
  // Note: Studio training compute is O-AI's own backend, not user-configurable — no
  // remote-training-* IPC exposed here on purpose (see main.js remoteTrainingConfig()).
  // Cloud AI providers (bring your own API key — Claude/GPT/Gemini/…)
  providersGet:       ()=>ipcRenderer.invoke('providers-get'),
  providersSet:       o=>ipcRenderer.invoke('providers-set',o),
  providersTest:      o=>ipcRenderer.invoke('providers-test',o||{}),
  providersModels:    o=>ipcRenderer.invoke('providers-models',o||{}),   // real model ids this key can use
  bridgeStatus:       ()=>ipcRenderer.invoke('bridge-status'), // admin self-test: extension link
  pcControlStatus:    ()=>ipcRenderer.invoke('pc-control-status'),   // true gate state (as the input gate sees it)
  pcControlSet:       on=>ipcRenderer.invoke('pc-control-set',{on}), // set consent directly (one-click enable)
  networkStatus:      ()=>ipcRenderer.invoke('network-status'),      // master web-access gate state
  networkSet:         on=>ipcRenderer.invoke('network-set',{on}),    // toggle all outbound web access
  analyzeWebsite:     o=>ipcRenderer.invoke('analyze-website',o||{}),// classify a site (portfolio/product/…)
  gscConfigSet:       o=>ipcRenderer.invoke('gsc-config-set',o||{}), // save Google OAuth client id/secret
  gscConfigGet:       ()=>ipcRenderer.invoke('gsc-config-get'),      // read saved config (no secret)
  gscAuthStart:       ()=>ipcRenderer.invoke('gsc-auth-start'),      // open Google consent, capture token
  gscSites:           ()=>ipcRenderer.invoke('gsc-sites'),           // list verified Search Console sites
  gscQuery:           o=>ipcRenderer.invoke('gsc-query',o||{}),      // pull clicks/impressions/queries
  fbConfigSet:        o=>ipcRenderer.invoke('firebase-config-set',o||{}), // save Firebase Web API key + project id
  fbConfigGet:        ()=>ipcRenderer.invoke('firebase-config-get'),      // config/sign-in/phone-link status
  fbLogin:            o=>ipcRenderer.invoke('firebase-login',o||{}),      // sign in (or sign up) the O-AI account
  fbLogout:           ()=>ipcRenderer.invoke('firebase-logout'),          // sign out + mark this device offline
  fbDevices:          ()=>ipcRenderer.invoke('firebase-devices'),         // list devices on the account
  fbLinkSet:          on=>ipcRenderer.invoke('firebase-link-set',{on}),   // allow phone to reach this PC's O-AI
  fbRules:            ()=>ipcRenderer.invoke('firebase-rules'),           // the Firestore security rules to paste
  getSyncedUserData:  ()=>ipcRenderer.invoke('get-synced-user-data'),     // name/memories as last written by cross-device sync
  engineStatus:       ()=>ipcRenderer.invoke('engine-status'),
  getModelStatus:     ()=>ipcRenderer.invoke('get-model-status'),
  getInstalledModels: ()=>ipcRenderer.invoke('get-installed-models'),
  downloadModel:  o=>ipcRenderer.invoke('download-model',o),
  cancelDownload: o=>ipcRenderer.invoke('cancel-download',o),
  loadModel:      o=>ipcRenderer.invoke('load-model',o),
  unloadModel:    ()=>ipcRenderer.invoke('unload-model'),
  // Shadow Run (speculative-decoding draft model — accelerates target generation)
  shadowLoadDraft:   o=>ipcRenderer.invoke('shadow-load-draft', o),
  shadowUnloadDraft: ()=>ipcRenderer.invoke('shadow-unload-draft'),
  shadowStatus:      ()=>ipcRenderer.invoke('shadow-status'),
  // Full-PC agent border overlay (Claude-style "I'm in control")
  agentBorderShow:   ()=>ipcRenderer.invoke('agent-border-show'),
  agentBorderHide:   ()=>ipcRenderer.invoke('agent-border-hide'),
  deleteModel:    o=>ipcRenderer.invoke('delete-model',o),
  browseGguf:     ()=>ipcRenderer.invoke('browse-gguf'),
  removeExternalModel: o=>ipcRenderer.invoke('remove-external-model',o),
  // Training
  installEngine:  ()=>ipcRenderer.invoke('install-engine'),
  checkEngine:    ()=>ipcRenderer.invoke('check-engine'),
  onEngineInstall:cb=>ipcRenderer.on('engine-install-progress',(_,d)=>cb(d)),
  startTraining:  o=>ipcRenderer.invoke('start-training',o),
  readTrainFile:  p=>ipcRenderer.invoke('read-train-file',p),
  cancelTraining: o=>ipcRenderer.invoke('cancel-training',o),
  // Files
  readFileBase64:  p=>ipcRenderer.invoke('read-file-base64',p),
  openFileDialog:  ()=>ipcRenderer.invoke('open-file-dialog'),
  exportBackup:()=>ipcRenderer.invoke('export-backup'),
  importBackup:()=>ipcRenderer.invoke('import-backup'),
  exportChat:  o=>ipcRenderer.invoke('export-chat',o),
  importModule:()=>ipcRenderer.invoke('import-module'),
  exportModule:m=>ipcRenderer.invoke('export-module',m),
  // Events
  onResourceUpdate:   cb=>ipcRenderer.on('resource-update',   (_,d)=>cb(d)),
  onEngineStatus:     cb=>ipcRenderer.on('engine-status',     (_,d)=>cb(d)),
  onModelLoading:     cb=>ipcRenderer.on('model-loading',     (_,d)=>cb(d)),
  onDownloadProgress: cb=>ipcRenderer.on('download-progress', (_,d)=>cb(d)),
  onTrainingProgress: cb=>ipcRenderer.on('training-progress', (_,d)=>cb(d)),
  onStudioTrainingProgress: cb=>ipcRenderer.on('studio-training-progress', (_,d)=>cb(d)),
  onScanProgress:     cb=>ipcRenderer.on('scan-progress',     (_,d)=>cb(d)),
  onWebAnalysis:      cb=>ipcRenderer.on('web-analysis-progress',(_,d)=>cb(d)),
  onExternalAgentTask:cb=>ipcRenderer.on('external-agent-task',(_,d)=>cb(d)), // extension → desktop app handoff
  onRelayGmailCompose:cb=>ipcRenderer.on('relay-gmail-compose',(_,d)=>cb(d)), // phone email with no SMTP → open signed-in Gmail
  onBrainDegraded:    cb=>ipcRenderer.on('brain-degraded',    (_,d)=>cb(d)), // cloud brain failed, answered with a weaker fallback
  // Misc
  setTrayStatus:    s   =>ipcRenderer.send('tray-status',s),
  // Computer control
  shell:        (cmd,cwd)=>ipcRenderer.invoke('shell-exec',{command:cmd,cwd}),
  readExif:     p=>ipcRenderer.invoke('read-exif',p),
  fsRead:       p=>ipcRenderer.invoke('fs-read',p),
  fsWrite:      (p,c)=>ipcRenderer.invoke('fs-write',{p,content:c}),
  fsAppend:     (p,c)=>ipcRenderer.invoke('fs-append',{p,content:c}),
  fsDelete:     p=>ipcRenderer.invoke('fs-delete',p),
  fsMkdir:      p=>ipcRenderer.invoke('fs-mkdir',p),
  fsList:       p=>ipcRenderer.invoke('fs-list',p),
  fsExists:     p=>ipcRenderer.invoke('fs-exists',p),
  fsMove:       (s,d)=>ipcRenderer.invoke('fs-move',{src:s,dst:d}),
  fsCopy:       (s,d)=>ipcRenderer.invoke('fs-copy',{src:s,dst:d}),
  pathJoin:     (...p)=>ipcRenderer.invoke('path-join',p),
  pathInfo:     ()=>ipcRenderer.invoke('path-info'),
  getDataDir:   ()=>ipcRenderer.invoke('get-data-dir'),
  openFolder:   p=>ipcRenderer.invoke('open-folder',p),
  chooseFolder: ()=>ipcRenderer.invoke('choose-folder'),
  // Desktop Agent controls
  screenshot:    (opts)=>ipcRenderer.invoke('desktop-screenshot', opts||{}),
  mouseMove:     (x,y)=>ipcRenderer.invoke('desktop-move',{x,y}),
  smoothMove:    (x,y,steps)=>ipcRenderer.invoke('desktop-smoothmove',{x,y,steps}), // fluid, "live" cursor
  mouseClick:    (x,y,btn)=>ipcRenderer.invoke('desktop-click',{x,y,button:btn||'left'}),
  typeText:      (text)=>ipcRenderer.invoke('desktop-type',{text}),
  hotkey:        (keys)=>ipcRenderer.invoke('desktop-hotkey',{keys}),
  pressKey:      (key,action,holdMs)=>ipcRenderer.invoke('desktop-key',{key,action:action||'tap',holdMs:holdMs||0}), // down/up/hold/tap via VK — games need this
  clickByName:   (name)=>ipcRenderer.invoke('ui-click-by-name',{name}),
  getWindows:    ()=>ipcRenderer.invoke('get-windows'),
  getProcesses:  ()=>ipcRenderer.invoke('get-processes'),
  manageProcess: (action,target)=>ipcRenderer.invoke('manage-process',{action,target}),
  focusWindow:   (name)=>ipcRenderer.invoke('desktop-focus',{processName:name}),
  screenContext:    (opts)=>ipcRenderer.invoke('screen-context', opts||{}),
  screenWindow:     ()=>ipcRenderer.invoke('screen-window'), // lightweight: active-window title only (no screenshot)
  readScreenText:   (opts)=>ipcRenderer.invoke('read-screen-text', opts||{}), // OCR: real on-screen TEXT + window
  readClipboard:    ()=>ipcRenderer.invoke('read-clipboard'),
  writeClipboard:   (text)=>ipcRenderer.invoke('write-clipboard',{text}),
  getChromeProfiles:()=>ipcRenderer.invoke('get-chrome-profiles'),
  openChromeProfile:(folder,url)=>ipcRenderer.invoke('open-chrome-profile',{folder,url}),
  openUrl:       (url)=>ipcRenderer.invoke('open-url',url),
  searchAndClick:(o)  =>ipcRenderer.invoke('search-and-click',o),
  aiTeachCall:   (o)  =>ipcRenderer.invoke('ai-teach-call',o),
  aiTeachTest:   (o)  =>ipcRenderer.invoke('ai-teach-test',o),
  showNotification:(t,b)=>ipcRenderer.send('show-notification',{title:t,body:b}),
  openExternal:     url =>ipcRenderer.send('open-external',url),
  // Tool Ecosystem (M22)
  toolhubSearch:     (query, opts) => ipcRenderer.invoke('toolhub-search', { query, opts }),
  toolhubCategories: ()            => ipcRenderer.invoke('toolhub-categories'),
  toolhubInstalled:  ()            => ipcRenderer.invoke('toolhub-installed'),
  toolhubImport:     (source)      => ipcRenderer.invoke('toolhub-import', { source }),
  toolhubInstall:    (imported, opts) => ipcRenderer.invoke('toolhub-install', { imported, opts }),
  toolhubExecute:    (tool, invocation, ctx) => ipcRenderer.invoke('toolhub-execute', { tool, invocation, ctx }),
  toolhubRun:        (name, args, ctx) => ipcRenderer.invoke('toolhub-run', { name, args, ctx }),
  toolhubUninstall:  (id)         => ipcRenderer.invoke('toolhub-uninstall', { id }),
  toolhubFavorite:   (id, on)     => ipcRenderer.invoke('toolhub-favorite', { id, on }),
  toolhubUpdate:     (id, opts)   => ipcRenderer.invoke('toolhub-update', { id, opts }),
  toolhubLists:      ()           => ipcRenderer.invoke('toolhub-lists'),
  // Co-Work
  coworkStart:     (goal, opts) => ipcRenderer.invoke('cowork-start', { goal, opts }),
  coworkStep:      (id)         => ipcRenderer.invoke('cowork-step', { id }),
  coworkStatus:    (id)         => ipcRenderer.invoke('cowork-status', { id }),
  coworkInterrupt: (id)         => ipcRenderer.invoke('cowork-interrupt', { id }),
  // Virtual Machine
  vmDetect:  ()       => ipcRenderer.invoke('vm-detect'),
  vmList:    ()       => ipcRenderer.invoke('vm-list'),
  vmStart:   (name)   => ipcRenderer.invoke('vm-start', { name }),
  vmStop:    (name)   => ipcRenderer.invoke('vm-stop', { name }),
  vmStatus:  (name)   => ipcRenderer.invoke('vm-status', { name }),
  vmExec:    (name, command, args) => ipcRenderer.invoke('vm-exec', { name, command, args }),
  vmCreds:   (username, password)  => ipcRenderer.invoke('vm-creds', { username, password }),
  // MCP
  mcpList:    ()          => ipcRenderer.invoke('mcp-list'),
  mcpImport:  (config)    => ipcRenderer.invoke('mcp-import', { config }),
  mcpEnable:  (name)      => ipcRenderer.invoke('mcp-enable', { name }),
  mcpDisable: (name)      => ipcRenderer.invoke('mcp-disable', { name }),
  mcpDelete:  (name)      => ipcRenderer.invoke('mcp-delete', { name }),
  // Global memory
  gmemGet:   (ns, key)        => ipcRenderer.invoke('gmem-get', { ns, key }),
  gmemSet:   (ns, key, value) => ipcRenderer.invoke('gmem-set', { ns, key, value }),
  gmemStats: ()               => ipcRenderer.invoke('gmem-stats'),
  // Agent cursor overlay (opt-in)
  setAgentCursor: (on) => ipcRenderer.invoke('agent-cursor-toggle', { on }),
  // O-AI Studio (AI creation platform)
  studioBlueprint: (description, opts) => ipcRenderer.invoke('studio-blueprint', { description, opts }),
  studioCreate:    (description, opts) => ipcRenderer.invoke('studio-create', { description, opts }),
  studioBuild:     (blueprint, opts)   => ipcRenderer.invoke('studio-build', { blueprint, opts }),
  studioList:      (filter)            => ipcRenderer.invoke('studio-list', { filter }),
  studioGet:       (id)                => ipcRenderer.invoke('studio-get', { id }),
  studioTemplates: ()                  => ipcRenderer.invoke('studio-templates'),
  studioRemove:    (id)                => ipcRenderer.invoke('studio-remove', { id }),
  studioFavorite:  (id, on)            => ipcRenderer.invoke('studio-favorite', { id, on }),
  ragQuery:        (query, opts)       => ipcRenderer.invoke('rag-query', { query, opts }),
  // O-AI Cursor — a click-through overlay that follows the OS pointer. The
  // main window drives it via these outbound channels:
  //  • cursorBubble(text, ms) — show a bubble next to the pointer for ms
  //    milliseconds (text:'' hides). Superseded by the next bubble.
  //  • cursorState(state)     — set the orb state: 'idle' | 'thinking' |
  //    'pointing' | 'acting' | 'success' | 'error'. Drives colour + pulse.
  //  • cursorToggle(on)       — enable/disable + persist. Called by Settings.
  //  • cursorStatus()         — { enabled, running }.
  cursorBubble: (text, ms) => ipcRenderer.send('cursor-bubble', { text: String(text || ''), ms: (ms == null ? 4000 : (ms|0)) }),
  cursorState:  (state)    => ipcRenderer.send('cursor-state',  { state: String(state || 'idle') }),
  cursorToggle: (on)       => ipcRenderer.invoke('cursor-toggle', { on }),
  cursorStatus: ()         => ipcRenderer.invoke('cursor-status'),
  // Reminders (main-process scheduler — fires even when the window is hidden).
  scheduleAdd:    o  => ipcRenderer.invoke('schedule-add', o || {}),
  scheduleParse:  t  => ipcRenderer.invoke('schedule-parse', { text: String(t || '') }),
  scheduleList:   () => ipcRenderer.invoke('schedule-list'),
  scheduleCancel: id => ipcRenderer.invoke('schedule-cancel', { id }),
  scheduleSnooze: (id, ms) => ipcRenderer.invoke('schedule-snooze', { id, ms }),
  onScheduleChanged: cb => { const h=(_,d)=>{ try{ cb(d); }catch(_){} }; ipcRenderer.on('schedule-changed', h); return () => ipcRenderer.removeListener('schedule-changed', h); },
  onReminderFired:   cb => { const h=(_,d)=>{ try{ cb(d); }catch(_){} }; ipcRenderer.on('reminder-fired', h); return () => ipcRenderer.removeListener('reminder-fired', h); },
  // Reach me: O-AI phones the owner via a linked spare Instagram (frontier models only).
  reachGet:      () => ipcRenderer.invoke('reach-get'),
  reachSet:      o  => ipcRenderer.invoke('reach-set', o || {}),
  reachLink:     () => ipcRenderer.invoke('reach-link'),
  reachUnlink:   () => ipcRenderer.invoke('reach-unlink'),
  reachTest:     () => ipcRenderer.invoke('reach-test'),
  reachEscalate: o  => ipcRenderer.invoke('reach-escalate', o || {}),
  savePdf:       o  => ipcRenderer.invoke('save-pdf', o || {}),            // write a PDF to the Desktop
  reachCallNow:  o  => ipcRenderer.invoke('reach-call-now', o || {}),      // "call me now"
  reachInbox:    () => ipcRenderer.invoke('reach-inbox'),                   // what's in the spare account
  reachDm:       o  => ipcRenderer.invoke('reach-dm', o || {}),             // your own thread: read / reply
  onCallTurn:    cb => { const h=(_,d)=>{ try{ cb(d); }catch(_){} }; ipcRenderer.on('call-turn', h); return () => ipcRenderer.removeListener('call-turn', h); },
  onReachProgress: cb => { const h=(_,d)=>{ try{ cb(d); }catch(_){} }; ipcRenderer.on('reach-progress', h); return () => ipcRenderer.removeListener('reach-progress', h); },
  onReachResult: cb => { const h=(_,d)=>{ try{ cb(d); }catch(_){} }; ipcRenderer.on('reach-call-result', h); return () => ipcRenderer.removeListener('reach-call-result', h); },
  presenceStatus: () => ipcRenderer.invoke('presence-status'),
  // The owner is on a call with O-AI: run the action tags it asked for, report back.
  onCallActions:  cb => { const h=(_,d)=>{ try{ cb(d); }catch(_){} }; ipcRenderer.on('call-actions', h); return () => ipcRenderer.removeListener('call-actions', h); },
  callActionsDone: o => ipcRenderer.send('call-actions-done', o || {}),
  onQuickAsk:     cb => { const h=(_,d)=>{ try{ cb(d); }catch(_){} }; ipcRenderer.on('quick-ask', h); return () => ipcRenderer.removeListener('quick-ask', h); },
});
