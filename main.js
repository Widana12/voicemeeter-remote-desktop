'use strict';

const { app, BrowserWindow, Menu, Tray, clipboard, dialog, ipcMain, nativeImage } = require('electron');
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const APP_VERSION = require('./package.json').version;
const DEFAULT_PORT = 8789;
const DISCOVERY_PORT = 8797;
const VIRTUAL_ADAPTER = /virtual|vethernet|vmware|virtualbox|hyper-v|wsl|tailscale|zerotier|bluetooth|npcap|loopback|mumu|docker/i;

let tray = null;
let mainWindow = null;
let agentProc = null;
let quitting = false;
let restartTimer = null;
let restartDelay = 1500;
let pollTimer = null;
let lastPushed = '';
let pendingRestart = false;
let startHidden = process.argv.includes('--hidden');

const agentLog = [];
const state = {
  agentRunning: false,
  agentVersion: '',
  lastClient: null,
};

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    if (!argv.includes('--hidden')) showWindow();
  });
  app.whenReady().then(() => {
    ensureConfig();
    startAgent();
    createTray();
    createWindow();
    pollTimer = setInterval(poll, 2000);
    poll();
  });
  app.on('window-all-closed', () => {});
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => {
    if (restartTimer) clearTimeout(restartTimer);
    if (pollTimer) clearInterval(pollTimer);
    stopAgent();
  });
}

function agentRoot() {
  return app.isPackaged ? path.join(process.resourcesPath, 'agent') : path.join(__dirname, '..', 'vm-agent');
}

function configPath() {
  if (process.env.VM_AGENT_CONFIG) return process.env.VM_AGENT_CONFIG;
  if (!app.isPackaged) return path.join(agentRoot(), 'config.json');
  return path.join(app.getPath('userData'), 'config.json');
}

function newToken() {
  return crypto.randomBytes(4).toString('hex');
}

function ensureConfig() {
  if (process.env.VM_AGENT_CONFIG || !app.isPackaged) return;
  const target = configPath();
  if (fs.existsSync(target)) return;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify({ port: DEFAULT_PORT, token: newToken() }, null, 2));
  } catch (error) {
    pushLog(`Could not create config: ${error.message}`);
  }
}

function regenerateToken() {
  const config = readConfig();
  try {
    fs.writeFileSync(configPath(), JSON.stringify({ port: config.port, token: newToken() }, null, 2));
  } catch (error) {
    return { ok: false, error: `Could not write config: ${error.message}` };
  }
  lastPushed = '';
  if (agentProc) {
    pendingRestart = true;
    stopAgent();
  } else {
    startAgent();
  }
  return { ok: true };
}

function readConfig() {
  try {
    const data = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    return { port: Number(data.port) || DEFAULT_PORT, token: String(data.token || '') };
  } catch {
    return { port: DEFAULT_PORT, token: '' };
  }
}

function networkAdapters() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item.family !== 'IPv4' || item.internal) continue;
      const mac = String(item.mac || '').toUpperCase();
      const usable = mac && mac !== '00:00:00:00:00:00' && mac !== 'FF:FF:FF:FF:FF:FF' ? mac : '';
      out.push({ name, address: item.address, mac: usable });
    }
  }
  const rank = (item) => {
    if (VIRTUAL_ADAPTER.test(item.name)) return 2;
    return /ethernet|eth|lan|wi-?fi|wlan/i.test(item.name) ? 0 : 1;
  };
  return out.sort((a, b) => rank(a) - rank(b));
}

function pushLog(line) {
  const text = String(line).trim();
  if (!text) return;
  agentLog.push(text);
  if (agentLog.length > 60) agentLog.shift();
  pushState();
}

function startAgent() {
  const server = path.join(agentRoot(), 'server.mjs');
  if (!fs.existsSync(server)) {
    pushLog(`Agent not found at ${server}`);
    return;
  }
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    VM_AGENT_CONFIG: configPath(),
    VM_DISCOVERY_PORT: String(DISCOVERY_PORT),
  };
  agentProc = spawn(process.execPath, [server], {
    cwd: agentRoot(),
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const onData = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (line.trim()) pushLog(line);
    }
  };
  agentProc.stdout.on('data', onData);
  agentProc.stderr.on('data', onData);
  agentProc.on('error', (error) => pushLog(`Agent error: ${error.message}`));
  agentProc.on('exit', (code) => {
    agentProc = null;
    state.agentRunning = false;
    if (pendingRestart) {
      pendingRestart = false;
      restartDelay = 1500;
      restartTimer = setTimeout(() => {
        restartTimer = null;
        startAgent();
      }, 250);
    } else if (!quitting) {
      restartTimer = setTimeout(() => {
        restartTimer = null;
        startAgent();
      }, restartDelay);
      restartDelay = Math.min(restartDelay * 2, 8000);
    }
    pushState();
  });
}

function stopAgent() {
  const proc = agentProc;
  agentProc = null;
  if (!proc || !proc.pid) return;
  const pid = String(proc.pid);
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', pid, '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else proc.kill();
  } catch {}
}

function agentRequest(pathname, method = 'GET', payload = null) {
  return new Promise((resolve) => {
    const { port, token } = readConfig();
    const body = payload ? JSON.stringify(payload) : '';
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: pathname,
      method,
      timeout: 2500,
      headers: {
        'x-vm-token': token,
        ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}),
      },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        try {
          const json = JSON.parse(text);
          resolve({ ok: res.statusCode === 200 && json.ok !== false, status: res.statusCode, json });
        } catch {
          resolve({ ok: false, status: res.statusCode, json: null });
        }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve({ ok: false, json: null }));
    req.end(body);
  });
}

async function poll() {
  const res = await agentRequest('/api/status');
  const running = Boolean(res.ok && res.json && res.json.ok);
  state.agentRunning = running;
  if (running) {
    restartDelay = 1500;
    state.agentVersion = String(res.json.version || '');
    state.lastClient = res.json.lastClient || null;
  }
  pushState();
}

function loginPath() {
  return process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
}

function loginArgs() {
  const args = app.isPackaged ? [] : [path.resolve(__dirname)];
  if (process.platform === 'win32') args.push('--hidden');
  return args;
}

function loginEnabled() {
  try {
    return app.getLoginItemSettings({ path: loginPath(), args: loginArgs() }).openAtLogin;
  } catch {
    return false;
  }
}

function setLogin(enabled) {
  try {
    app.setLoginItemSettings({ openAtLogin: Boolean(enabled), path: loginPath(), args: loginArgs() });
  } catch {}
  return loginEnabled();
}

function viewModel() {
  const config = readConfig();
  const adapters = networkAdapters();
  const primary = adapters.find((item) => item.mac) || adapters[0] || { name: '', address: '', mac: '' };
  return {
    pcName: os.hostname(),
    user: os.userInfo().username,
    port: config.port,
    token: config.token,
    primaryAddress: primary.address,
    mac: primary.mac,
    addresses: adapters,
    url: primary.address ? `http://${primary.address}:${config.port}` : '',
    discoveryPort: DISCOVERY_PORT,
    agentRunning: state.agentRunning,
    agentVersion: state.agentVersion,
    lastClient: state.lastClient,
    openAtLogin: loginEnabled(),
    version: APP_VERSION,
    logs: agentLog.slice(-40),
  };
}

function pushState() {
  const info = viewModel();
  const key = JSON.stringify(info);
  if (key === lastPushed) return;
  lastPushed = key;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('state', info);
  if (tray) buildTrayMenu(info);
}

function showWindow() {
  startHidden = false;
  if (!mainWindow) {
    createWindow();
    return;
  }
  mainWindow.setSkipTaskbar(false);
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createTray() {
  const iconPath = path.join(__dirname, 'build', 'tray.png');
  const fallback = path.join(__dirname, 'build', 'icon.png');
  let image = nativeImage.createFromPath(fs.existsSync(iconPath) ? iconPath : fallback);
  if (!image.isEmpty()) image = image.resize({ width: 32, height: 32 });
  tray = new Tray(image);
  tray.on('click', () => showWindow());
  tray.on('double-click', () => showWindow());
  buildTrayMenu(viewModel());
}

function buildTrayMenu(info) {
  if (!tray) return;
  const template = [
    { label: `VM Remote · ${info.pcName}`, enabled: false },
    { label: info.agentRunning ? `Running on ${info.url || `port ${info.port}`}` : 'Agent starting…', enabled: false },
    { label: `Auto search: UDP ${info.discoveryPort}`, enabled: false },
    { type: 'separator' },
    { label: 'Open VM Remote', click: () => showWindow() },
    { label: 'Copy pairing code', enabled: Boolean(info.token), click: () => clipboard.writeText(info.token) },
    { label: 'Copy address', enabled: Boolean(info.url), click: () => clipboard.writeText(info.url) },
    { type: 'separator' },
    {
      label: 'Open at login',
      type: 'checkbox',
      checked: info.openAtLogin,
      click: (item) => {
        setLogin(item.checked);
        pushState();
      },
    },
    { type: 'separator' },
    { label: 'Quit VM Remote', click: () => quitApp() },
  ];
  tray.setContextMenu(Menu.buildFromTemplate(template));
  tray.setToolTip(info.agentRunning ? `VM Remote — ${info.url || info.pcName}` : 'VM Remote — starting…');
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 492,
    height: 720,
    minWidth: 420,
    minHeight: 560,
    title: 'VM Remote',
    backgroundColor: '#0b0f14',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => {
    if (!startHidden) {
      mainWindow.setSkipTaskbar(false);
      mainWindow.show();
    }
    pushState();
  });
  mainWindow.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      mainWindow.hide();
      mainWindow.setSkipTaskbar(true);
    }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

function quitApp() {
  quitting = true;
  app.quit();
}

ipcMain.handle('state:get', () => viewModel());

ipcMain.handle('copy', (_event, text) => {
  const value = String(text || '');
  if (value && value.length <= 200) clipboard.writeText(value);
  return true;
});

ipcMain.handle('login:set', (_event, value) => setLogin(value));

ipcMain.handle('token:regenerate', (event) => {
  const parent = BrowserWindow.fromWebContents(event.sender) || mainWindow;
  const options = {
    type: 'question',
    buttons: ['New code', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    title: 'VM Remote — New pairing code',
    message: 'Generate a new pairing code?',
    detail: 'Your phone will need the new code to connect again.',
  };
  const answer = parent ? dialog.showMessageBoxSync(parent, options) : dialog.showMessageBoxSync(options);
  if (answer !== 0) return { ok: false, cancelled: true };
  return regenerateToken();
});

ipcMain.handle('app:quit', () => {
  quitApp();
  return true;
});
