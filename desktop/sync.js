'use strict';

/* Локальная связка с телефоном: HTTP на порту 47821 в домашней сети.
   ПИН из 6 цифр показывается на компьютере, телефон меняет его на токен.
   Без зависимостей — только node:http. */

const http = require('node:http');
const crypto = require('node:crypto');
const os = require('node:os');
const dgram = require('node:dgram');

const PORT = 47821;
const DISCOVERY_PORT = 47822;
// Резервный транспорт: некоторые роутеры (мобильные MiFi) не пропускают TCP между
// клиентами, а UDP-broadcast проходит. Пакеты те же данные, но мелкими порциями с подтверждением.
const UDP_PORT = 47823;
const UDP_CHUNK = 600;
const DISCOVERY_PROBE = 'DOCXAUTOR/1';
const MAX_BODY = 96 * 1024 * 1024;
const MAX_FAILS = 5;

const newPin = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
const sameText = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  }
  return out;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('Слишком большой запрос'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function createSyncServer(options) {
  const getDoc = options.getDoc;
  const putDoc = options.putDoc;
  const onPair = options.onPair || (() => {});
  const onActivity = options.onActivity || (() => {});
  const state = { pin: newPin(), tokens: new Set(), fails: 0 };

  // Страница редактора живёт на file:// или app://, поэтому нужен CORS для fetch с телефона
  const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'x-sync-token, x-doc-name, content-type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    // Без этого страница на телефоне не увидит имя файла в ответе
    'Access-Control-Expose-Headers': 'X-Doc-Name',
    // Chromium (в том числе WebView) блокирует запросы из file:// к локальной сети,
    // если сервер не подтверждает это отдельно
    'Access-Control-Allow-Private-Network': 'true'
  };

  const json = (res, code, data) => {
    const body = Buffer.from(JSON.stringify(data));
    res.writeHead(code, { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length });
    res.end(body);
  };

  const auth = (req, url) => {
    const token = req.headers['x-sync-token'] || url.searchParams.get('token') || '';
    if (!token) return false;
    for (const t of state.tokens) if (sameText(t, token)) return true;
    return false;
  };

  /* ── UDP-транспорт ───────────────────────────────────────────────────────────
     По одному пакету за раз: телефон шлёт порцию, компьютер подтверждает.
     Смысл — работать там, где TCP между клиентами роутер не пропускает вовсе. */
  const incoming = new Map();
  const outgoing = new Map();
  const UDP_TTL = 5 * 60 * 1000;
  let udp = null;

  const sweep = () => {
    const now = Date.now();
    for (const [k, v] of incoming) if (now - v.at > UDP_TTL) incoming.delete(k);
    for (const [k, v] of outgoing) if (now - v.at > UDP_TTL) outgoing.delete(k);
  };

  const udpTokenOk = (token) => {
    for (const t of state.tokens) if (sameText(t, token)) return true;
    return false;
  };

  const onUdp = async (msg, rinfo) => {
    if (!udp) return;
    const reply = (o) => {
      try {
        udp.send(Buffer.from(JSON.stringify(o), 'utf8'), rinfo.port, rinfo.address);
      } catch {
        /* пакет потерялся — клиент повторит */
      }
    };
    let m = null;
    try {
      m = JSON.parse(msg.toString('utf8'));
    } catch {
      return reply({ ok: false, e: 'Непонятный пакет' });
    }
    if (!m || typeof m !== 'object') return reply({ ok: false, e: 'Непонятный пакет' });
    const token = String(m.token || '');
    late: {
      try {
        sweep();
        if (m.t === 'hello') {
          if (!sameText(String(m.pin || ''), state.pin)) {
            state.fails += 1;
            if (state.fails >= MAX_FAILS) {
              state.pin = newPin();
              state.fails = 0;
              return reply({ ok: false, e: 'Слишком много попыток, ПИН обновлён' });
            }
            return reply({ ok: false, e: 'Неверный ПИН' });
          }
          state.fails = 0;
          const fresh = crypto.randomBytes(24).toString('hex');
          state.tokens.add(fresh);
          onPair(fresh);
          return reply({ ok: true, token: fresh, name: os.hostname() });
        }
        if (!udpTokenOk(token)) return reply({ ok: false, e: 'Нужен ПИН: устройство не сопряжено' });

        if (m.t === 'push') {
          const id = crypto.randomBytes(6).toString('hex');
          const count = Math.max(1, Number(m.count) || 1);
          incoming.set(id, {
            name: String(m.name || 'document.docx').replace(/[\\/:*?"<>|]/g, '_'),
            size: Number(m.size) || 0,
            count,
            parts: new Array(count),
            got: 0,
            at: Date.now()
          });
          onActivity();
          return reply({ ok: true, id });
        }

        if (m.t === 'part') {
          const s = incoming.get(String(m.id || ''));
          if (!s) return reply({ ok: false, e: 'Передача прервана' });
          const seq = Number(m.seq) || 0;
          if (seq >= 0 && seq < s.count && s.parts[seq] === undefined) {
            s.parts[seq] = String(m.data || '');
            s.got += 1;
            s.at = Date.now();
          }
          return reply({ ok: true, seq });
        }

        if (m.t === 'done') {
          const id = String(m.id || '');
          const s = incoming.get(id);
          if (!s) return reply({ ok: false, e: 'Передача прервана' });
          if (s.got < s.count) return reply({ ok: false, e: `Принято ${s.got} из ${s.count} частей` });
          incoming.delete(id);
          const buf = Buffer.concat(s.parts.map((p) => Buffer.from(String(p || ''), 'base64')));
          if (!buf.length) return reply({ ok: false, e: 'Пустой файл' });
          await putDoc(s.name, buf.toString('base64'));
          return reply({ ok: true, name: s.name, bytes: buf.length });
        }

        if (m.t === 'get') {
          const doc = await getDoc();
          if (!doc || !doc.b64) return reply({ ok: false, e: 'На компьютере не открыт документ' });
          const buf = Buffer.from(doc.b64, 'base64');
          const id = crypto.randomBytes(6).toString('hex');
          const name = doc.name || 'document.docx';
          const count = Math.max(1, Math.ceil(buf.length / UDP_CHUNK));
          outgoing.set(id, { name, buf, count, at: Date.now() });
          onActivity();
          return reply({ ok: true, id, name, size: buf.length, count });
        }

        if (m.t === 'want') {
          const s = outgoing.get(String(m.id || ''));
          if (!s) return reply({ ok: false, e: 'Передача прервана' });
          const seq = Number(m.seq) || 0;
          if (seq < 0 || seq >= s.count) return reply({ ok: false, e: 'Нет такой части' });
          s.at = Date.now();
          return reply({ ok: true, seq, data: s.buf.subarray(seq * UDP_CHUNK, (seq + 1) * UDP_CHUNK).toString('base64') });
        }

        if (m.t === 'bye') {
          incoming.delete(String(m.id || ''));
          outgoing.delete(String(m.id || ''));
          return reply({ ok: true });
        }
        return reply({ ok: false, e: 'Неизвестный пакет' });
      } catch (err) {
        return reply({ ok: false, e: String((err && err.message) || err) });
      }
    }
  };

  const startUdp = () =>
    new Promise((resolve) => {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sock.on('error', () => {
        try {
          sock.close();
        } catch {
          /* уже закрыт */
        }
        resolve(0);
      });
      sock.on('message', (msg, rinfo) => {
        onUdp(msg, rinfo);
      });
      sock.bind(UDP_PORT, '0.0.0.0', () => {
        udp = sock;
        resolve(UDP_PORT);
      });
    });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, CORS);
        return res.end();
      }
      if (req.method === 'GET' && url.pathname === '/ping') {
        return json(res, 200, { app: 'docx-editor', proto: 1, name: os.hostname(), paired: state.tokens.size > 0 });
      }

      if (req.method === 'POST' && url.pathname === '/pair') {
        const body = await readBody(req, 4096);
        let pin = '';
        try {
          pin = JSON.parse(body.toString('utf8') || '{}').pin || '';
        } catch {
          /* ниже ответ 400 */
        }
        if (!sameText(pin, state.pin)) {
          state.fails += 1;
          if (state.fails >= MAX_FAILS) {
            state.pin = newPin();
            state.fails = 0;
            return json(res, 429, { error: 'Слишком много попыток, ПИН обновлён', pin: state.pin });
          }
          return json(res, 403, { error: 'Неверный ПИН' });
        }
        state.fails = 0;
        const token = crypto.randomBytes(24).toString('hex');
        state.tokens.add(token);
        onPair(token);
        return json(res, 200, { token, name: os.hostname() });
      }

      if (!auth(req, url)) return json(res, 401, { error: 'Нужен ПИН: устройство не сопряжено' });
      onActivity();

      if (req.method === 'GET' && url.pathname === '/doc') {
        const doc = await getDoc();
        if (!doc || !doc.b64) return json(res, 404, { error: 'На компьютере не открыт документ' });
        const body = Buffer.from(doc.b64, 'base64');
        res.writeHead(200, {
          ...CORS,
          'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'Content-Length': body.length,
          'X-Doc-Name': encodeURIComponent(doc.name || 'document.docx')
        });
        return res.end(body);
      }

      if (req.method === 'POST' && url.pathname === '/doc') {
        const body = await readBody(req, MAX_BODY);
        const raw = req.headers['x-doc-name'] || '';
        const name = (raw ? decodeURIComponent(String(raw)) : 'document.docx').replace(/[\\/:*?"<>|]/g, '_');
        if (!body.length) return json(res, 400, { error: 'Пустой файл' });
        await putDoc(name, body.toString('base64'));
        return json(res, 200, { ok: true, name, bytes: body.length });
      }

      return json(res, 404, { error: 'Неизвестный запрос' });
    } catch (err) {
      return json(res, 500, { error: String((err && err.message) || err) });
    }
  });

  server.on('clientError', (_err, socket) => socket.destroy());

  return {
    get pin() {
      return state.pin;
    },
    rotatePin() {
      state.pin = newPin();
      state.tokens.clear();
      return state.pin;
    },
    tokens: () => Array.from(state.tokens),
    paired: () => state.tokens.size > 0,
    async listen(port = PORT) {
      await startUdp();
      for (let p = port; p < port + 10; p += 1) {
        const free = await new Promise((resolve) => {
          const probe = server.listen(p, '0.0.0.0');
          probe.once('listening', () => resolve(p));
          probe.once('error', () => resolve(0));
        });
        if (free) return free;
      }
      throw new Error('Не удалось занять порт для связи с телефоном');
    },
    close: () => {
      server.close();
      if (udp) {
        try {
          udp.close();
        } catch {
          /* уже закрыт */
        }
      }
    },
    udpPort: UDP_PORT,
    addresses: lanAddresses
  };
}

/* Обнаружение без IP: телефон шлёт UDP-запрос на 47822, компьютер отвечает адресом и портом. */
function startDiscovery(getPort) {
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  sock.on('message', (msg, rinfo) => {
    if (msg.toString('utf8').trim() !== DISCOVERY_PROBE) return;
    const port = getPort();
    if (!port) return;
    const reply = Buffer.from(
      JSON.stringify({ app: 'docx-editor', proto: 1, name: os.hostname(), port }),
      'utf8'
    );
    sock.send(reply, rinfo.port, rinfo.address);
  });
  sock.on('error', () => {
    try {
      sock.close();
    } catch {
      /* сокет уже закрыт */
    }
  });
  sock.bind(DISCOVERY_PORT);
  return sock;
}

module.exports = { createSyncServer, lanAddresses, startDiscovery, PORT, DISCOVERY_PORT };
