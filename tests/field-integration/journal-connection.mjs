import { setTimeout as delay } from 'node:timers/promises';

/** Bound each handshake and discard the socket if the WebView restarts during attachment. */
async function openSocket(url) {
  const socket = new WebSocket(url);
  let timer;
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(reject, 3000);
      socket.onopen = resolve;
      socket.onerror = socket.onclose = reject;
    });
    return socket;
  } catch (error) {
    socket.close();
    throw error;
  } finally {
    clearTimeout(timer);
    socket.onopen = socket.onerror = socket.onclose = null;
  }
}

/** Only retry discovery of the installed journal, never a login or a journal action. */
export async function connectJournal(pkg, adb, { request = fetch, open = openSocket, pause = delay, attempts = 90 } = {}) {
  const deadline = Date.now() + 40000;
  let port, attachedPid, phase;
  function release() {
    if (port) {
      try { adb('forward', '--remove', 'tcp:' + port); } catch { /* A restart can remove the forward. */ }
    }
    port = attachedPid = undefined;
  }
  for (let attempt = 0; attempt < attempts && Date.now() < deadline; attempt++) {
    try {
      phase = 'Android process';
      const pid = adb('shell', 'pidof', pkg);
      if (!/^\d+$/.test(pid)) throw Error();
      if (pid !== attachedPid) {
        release();
        phase = 'ADB forward';
        port = adb('forward', 'tcp:0', 'localabstract:webview_devtools_remote_' + pid);
        attachedPid = pid;
      }
      phase = 'WebView discovery';
      const response = await request('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(3000) });
      if (!response.ok) throw Error();
      const targets = await response.json();
      phase = 'journal document';
      const target = targets.find(t => t.url === 'https://journal.invalid/index.html');
      if (target) {
        phase = 'WebView handshake';
        return { port, socket: await open(target.webSocketDebuggerUrl) };
      }
    } catch {
      // A stale forward may fail even while the original app process is still alive.
      // Keep failures private. A target URL or response can contain account data.
      release();
    }
    if (attempt + 1 < attempts) await pause(400);
  }
  release();
  throw Error('Could not attach to ' + pkg + ' after native sign-in. Last stage: ' + phase);
}
