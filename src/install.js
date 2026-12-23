// "Install app": shown when the browser offers installation (Chrome, Edge).
export function setupInstall(button, toast) {
  // not in development, and not inside claude.ai, which has its own way to install pages, nor in the desktop app
  if (!import.meta.env.PROD || window.claude || location.protocol === 'studio:' || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('Offline support is off:', err));
  let offer = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); offer = e; button.hidden = false; });
  window.addEventListener('appinstalled', () => { offer = null; button.hidden = true; toast('Installed. Open 3D Studio from its icon.'); });
  button.addEventListener('click', async () => {
    if (!offer) return;
    const o = offer; offer = null; // an offer can be used once
    button.hidden = true;
    await o.prompt();
  });
}
