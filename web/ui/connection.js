// Keeps the events of one session flowing to the screen. CMA's stream carries only what
// happens after it opens, so the order is: open the stream, wait until the server says the
// upstream stream is open (`ready`), list the events so far, then hand on the frames that
// arrived meanwhile. A stream that ends or fails is opened again, and the list is read
// again each time; the reducer drops what it has seen, so every event shows once.

const FATAL = new Set(['not_found', 'unauthorized']); // trying again cannot help
const RESUME_AFTER_MS = 30_000; // a page hidden this long gets a new stream when it is back
const delayOf = (failures) => Math.min(1000 * 2 ** failures, 15_000); // 1 s, 2 s, 4 s, 8 s, then 15 s

// The browser's word on the network and on the page coming back to the front.
function browserSignals() {
  return {
    isOnline: () => globalThis.navigator?.onLine !== false,
    subscribe(listener) {
      let hiddenAt = null;
      const online = () => listener('online');
      const offline = () => listener('offline');
      const visibility = () => {
        if (document.hidden) hiddenAt = Date.now();
        else if (hiddenAt !== null && Date.now() - hiddenAt >= RESUME_AFTER_MS) listener('resume');
      };
      window.addEventListener('online', online);
      window.addEventListener('offline', offline);
      document.addEventListener('visibilitychange', visibility);
      return () => {
        window.removeEventListener('online', online);
        window.removeEventListener('offline', offline);
        document.removeEventListener('visibilitychange', visibility);
      };
    },
  };
}

// openStream(id, { onReady, onFrame, onEnd, onError }) -> { close() }; getEvents(id) ->
// Promise<event[]>. `onEvents` takes the list in one piece (default: each event goes to
// onFrame). `onStatus` hears `connected`, `reconnecting` and `offline`; `onFatal` hears the
// code when the session is gone or the user is signed out.
export function createConnection({
  sessionId,
  openStream,
  getEvents,
  onFrame,
  onEvents = (events) => events.forEach((event) => onFrame(event)),
  onStatus = () => {},
  onFatal = () => {},
  signals = browserSignals(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  now = Date.now,
  readyWaitMs = 3000, // without `ready` the events are listed after this long, so the screen is not left empty
  stableMs = 10_000, // a connection that held this long starts the delays over
}) {
  let running = false;
  let attempt = 0; // answers that belong to an earlier attempt are dropped
  let stream = null;
  let held = null; // frames that wait for the list; null once the list is applied
  let listing = false;
  let again = false; // list once more when the list on its way has answered
  let failures = 0;
  let connectedAt = null;
  let retryTimer = null;
  let readyTimer = null;
  let unsubscribe = null;

  function clearTimers() {
    clearTimer(retryTimer);
    clearTimer(readyTimer);
    retryTimer = null;
    readyTimer = null;
  }

  // Ends the current attempt: nothing it still answers is used.
  function close() {
    attempt += 1;
    stream?.close();
    stream = null;
    held = null;
    listing = false;
    again = false;
    clearTimers();
  }

  function list(mine) {
    if (mine !== attempt) return;
    if (listing) {
      again = true;
      return;
    }
    listing = true;
    held ??= [];
    getEvents(sessionId).then(
      (events) => {
        if (mine !== attempt) return;
        listing = false;
        onEvents(events);
        const waiting = held;
        held = null;
        for (const frame of waiting) onFrame(frame);
        if (connectedAt === null) {
          connectedAt = now();
          onStatus('connected');
        }
        if (again) {
          again = false;
          list(mine);
        }
      },
      (error) => {
        if (mine === attempt) drop({ code: error?.code });
      },
    );
  }

  function connect() {
    close();
    if (!signals.isOnline()) {
      onStatus('offline');
      return;
    }
    const mine = attempt;
    held = [];
    connectedAt = null;
    stream = openStream(sessionId, {
      onReady() {
        if (mine !== attempt) return;
        clearTimer(readyTimer);
        readyTimer = null;
        list(mine);
      },
      onFrame(frame) {
        if (mine !== attempt) return;
        if (held) held.push(frame);
        else onFrame(frame);
      },
      onEnd(data) {
        if (mine === attempt) drop({ code: data?.code, clean: data?.reason === 'done' });
      },
      onError() {
        if (mine === attempt) drop({});
      },
    });
    readyTimer = setTimer(() => list(mine), readyWaitMs);
  }

  // The stream is gone. It is opened again after a delay that grows while attempts keep
  // failing; without a network the `online` signal opens it.
  function drop({ code, clean = false, offline = false }) {
    const held = connectedAt !== null && now() - connectedAt >= stableMs;
    close();
    connectedAt = null;
    if (!running) return;
    if (FATAL.has(code)) {
      stop();
      onFatal(code);
      return;
    }
    if (held) failures = 0;
    if (offline || !signals.isOnline()) {
      onStatus('offline');
      return;
    }
    // CMA closes a quiet stream after ten minutes: that is no trouble worth a line
    if (!(clean && failures === 0)) onStatus('reconnecting');
    retryTimer = setTimer(connect, delayOf(failures));
    failures += 1;
  }

  function signal(kind) {
    if (!running) return;
    if (kind === 'offline') {
      if (stream) drop({ offline: true });
    } else if (kind === 'online') {
      if (!stream) connect();
    } else if (kind === 'resume' && stream) {
      connect(); // the stream may have died while the page slept: open a new one and list again
    }
  }

  function stop() {
    running = false;
    close();
    unsubscribe?.();
    unsubscribe = null;
  }

  return {
    start() {
      if (running) return;
      running = true;
      failures = 0;
      unsubscribe = signals.subscribe(signal);
      connect();
    },
    stop,
  };
}
