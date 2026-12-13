// Calls to the web server's API. Every change carries the app's header, which a cross-site
// form cannot set. A 401 tells the screen that the login is gone.

export class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

let unauthorized = null;

// What to do when the server answers 401 (the screen switches to its signed-out state).
export function setUnauthorizedHandler(handler) {
  unauthorized = handler;
}

// `raw` is the content type of a body that is sent as it is; without it the body is JSON.
async function request(method, path, body, raw) {
  const headers = {};
  if (method !== 'GET') headers['X-CMA-Desk'] = '1';
  if (body !== undefined) headers['Content-Type'] = raw ?? 'application/json';
  let response;
  try {
    response = await fetch(path, { method, headers, body: body === undefined || raw ? body : JSON.stringify(body), credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'network');
  }
  if (response.status === 401) {
    unauthorized?.();
    throw new ApiError(401, 'unauthorized');
  }
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, typeof data?.error === 'string' ? data.error : 'upstream_error');
  return data;
}

const session = (id, rest = '') => `/api/sessions/${encodeURIComponent(id)}${rest}`;

export const getConfig = () => request('GET', '/api/config');
export const getMe = () => request('GET', '/api/me');
export const listSessions = () => request('GET', '/api/sessions');
export const createSession = ({ model, mode }) => request('POST', '/api/sessions', { model, mode });
export const getSession = (id) => request('GET', session(id));
export const getEvents = (id) => request('GET', session(id, '/events'));
// `images` are `{ mediaType, data }` with base64 data; other fields of an item stay here.
export const sendMessage = (id, text, images = []) =>
  request('POST', session(id, '/messages'), images.length > 0 ? { text, images: images.map(({ mediaType, data }) => ({ mediaType, data })) } : { text });
// The answer to a call of a custom tool (custom.js writes the body). An approved plan
// answers with the mode the session is in from then on.
export const custom = (id, body) => request('POST', session(id, '/custom'), body);
export const rename = (id, title) => request('POST', session(id, '/title'), { title });
// Saves a file where the agent reads it. `file` is a File or a Blob, sent as it is.
export const uploadFile = (id, name, file) => request('PUT', session(id, `/uploads/${encodeURIComponent(name)}`), file, 'application/octet-stream');
export const confirm = (id, body) => request('POST', session(id, '/confirm'), body);
export const interrupt = (id) => request('POST', session(id, '/interrupt'), {});
export const setMode = (id, mode) => request('POST', session(id, '/mode'), { mode });
export const deleteSession = (id) => request('DELETE', session(id));
export const listFiles = (id) => request('GET', session(id, '/files'));
// The address of one output file. `name` is its path under /mnt/outputs; each part is
// encoded once, which is what the server decodes.
export const fileUrl = (id, name) => session(id, `/files/${String(name).split('/').map(encodeURIComponent).join('/')}`);
export const listSkills = () => request('GET', '/api/skills');
// What the agent remembers for this user across sessions (web/memory.js). The store is the
// server's business: these calls name a memory by its id and nothing else.
const memory = (id) => (id === undefined ? '/api/memory' : `/api/memory/${encodeURIComponent(id)}`);
export const listMemories = () => request('GET', memory());
export const getMemory = (id) => request('GET', memory(id));
export const createMemory = ({ path, content }) => request('POST', memory(), { path, content });
// `sha` is the hash of the text this edit started from; 409 `conflict` when it has changed since.
export const updateMemory = (id, { content, sha }) => request('POST', memory(id), { content, sha });
export const deleteMemory = (id) => request('DELETE', memory(id));
export const clearMemory = () => request('DELETE', memory());
export const logout = () => request('POST', '/auth/logout', {});

const streamUrl = (id) => session(id, '/stream');

// The live events of a session. `onReady` when the server's stream to CMA is open, `onFrame`
// per frame, `onEnd(data)` when the server ends the stream, `onError` when the connection
// fails. The browser's own reconnection is not used: after an end or an error the stream is
// closed, and the caller opens a new one and lists the events it missed.
export function openStream(id, { onReady, onFrame, onEnd, onError }) {
  const source = new EventSource(streamUrl(id));
  let open = true;
  const close = () => {
    open = false;
    source.close();
  };
  const parse = (text) => {
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  };
  source.addEventListener('ready', () => {
    if (open) onReady?.();
  });
  source.addEventListener('message', (message) => {
    const frame = parse(message.data);
    if (open && frame !== undefined) onFrame(frame);
  });
  source.addEventListener('end', (message) => {
    if (!open) return;
    close();
    onEnd?.(parse(message.data) ?? {});
  });
  source.onerror = () => {
    if (!open) return;
    close();
    onError?.();
  };
  return { close };
}

