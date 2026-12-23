// Desktop window around the web app. The app's files are inside the program; nothing is served to the network.
const { app, BrowserWindow, Menu, protocol, session, shell } = require('electron');
const { readFile } = require('node:fs/promises');
const path = require('node:path');

const ROOT = path.join(__dirname, 'app'), HOME = 'studio://app/';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' };

// a proper secure origin, so workers, WebAssembly, WebGPU and the model cache behave as on the website
protocol.registerSchemesAsPrivileged([{ scheme: 'studio', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } }]);
if (!app.requestSingleInstanceLock()) app.quit();

async function serve(req) {
  const url = new URL(req.url), file = path.join(ROOT, path.normalize(decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)));
  if (url.host !== 'app' || !file.startsWith(ROOT + path.sep)) return new Response('Not found', { status: 404 });
  try {
    return new Response(await readFile(file), { headers: {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      // lets the AI models use every processor core
      'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
    } });
  } catch { return new Response('Not found', { status: 404 }); }
}

let win;
function open() {
  win = new BrowserWindow({ width: 1440, height: 900, minWidth: 900, minHeight: 600, backgroundColor: '#17181c', autoHideMenuBar: true, title: '3D Studio', webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } });
  // links open in the normal browser, except the licence texts that come with the app
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(HOME)) return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, width: 900, height: 700 } };
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => { if (!e.url.startsWith(HOME)) e.preventDefault(); });
  win.on('closed', () => { win = null; });
  win.loadURL(HOME);
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
app.whenReady().then(() => {
  protocol.handle('studio', serve);
  session.defaultSession.setPermissionRequestHandler((_, permission, answer) => answer(['fullscreen', 'persistent-storage', 'clipboard-sanitized-write'].includes(permission)));
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'File', submenu: [{ role: 'quit' }] }, { role: 'editMenu' }, { label: 'View', submenu: [{ role: 'reload' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] }]));
  open();
});
