import { register } from 'node:module';

const HOOK_SOURCE = String.raw`
export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context);
  if (!url.includes('baileys-caller') || !url.endsWith('/dist/signaling.mjs') || result.source == null) return result;
  const source = String(result.source);
  const pattern = /(\w+)\s*\.map\(\s*\(?(\w+)\)?\s*=>\s*\2\.jid\s*\)\s*\.filter\(\s*Boolean\s*\)/g;
  let count = 0;
  const patched = source.replace(pattern, (m, list, v) => {
    count++;
    return list + '.filter((' + v + ') => ' + v + ' && ' + v + '.jid && ' + v + '.device !== 99 && !/@hosted/.test(' + v + '.jid)).map((' + v + ') => ' + v + '.jid)';
  });
  if (!count) {
    console.warn('[CALLWORKER] patch perangkat hosted tidak diterapkan (kode baileys-caller berbeda)');
    return result;
  }
  console.log('[CALLWORKER] patch perangkat hosted diterapkan (' + count + ' lokasi)');
  return { ...result, source: patched };
}
`;

try {
  register('data:text/javascript,' + encodeURIComponent(HOOK_SOURCE), import.meta.url);
} catch (e) {
  console.warn('[CALLWORKER] loader hook tidak tersedia:', e?.message || e);
}

let client = null;
let call = null;

const send = (m) => {
  try {
    if (process.connected) process.send(m);
  } catch {}
};
const ok = (id, data) => send({ type: 'result', id, ok: true, data });
const fail = (id, e) => send({ type: 'result', id, ok: false, error: e?.message || String(e) });

process.on('disconnect', () => process.exit(0));
process.on('uncaughtException', (e) => {
  console.error('[CALLWORKER] uncaughtException:', e);
  send({ type: 'event', name: 'error', data: e?.message || String(e) });
  setTimeout(() => process.exit(1), 300);
});
process.on('unhandledRejection', (e) => {
  console.error('[CALLWORKER] unhandledRejection:', e);
});

async function doConnect({ authDir, version }) {
  const bm = await import('@whiskeysockets/baileys');
  const cfg = bm.DEFAULT_CONNECTION_CONFIG || bm.default?.DEFAULT_CONNECTION_CONFIG;
  if (cfg) {
    if (Array.isArray(version) && version.length === 3) cfg.version = version;
    const B = bm.Browsers || bm.default?.Browsers;
    if (B?.ubuntu) cfg.browser = B.ubuntu('Chrome');
    console.log('[CALLWORKER] WA version', (cfg.version || []).join('.'));
  } else {
    console.warn('[CALLWORKER] DEFAULT_CONNECTION_CONFIG tidak diekspor, versi default dipakai');
  }
  const mod = await import('baileys-caller');
  const Cls = mod.default || mod.VoipClient || mod;
  client = new Cls({ authDir });
  await client.connect();
}

process.on('message', async (m) => {
  const { id, type } = m || {};
  try {
    if (type === 'connect') {
      await doConnect(m);
      return ok(id);
    }
    if (type === 'ping') {
      return ok(id, { client: !!client });
    }
    if (type === 'call') {
      if (!client) throw new Error('client belum connect');
      const c = await client.call(m.target, m.opts || {});
      call = c;
      ok(id, { callId: c.callId });
      c.on('ringing', () => send({ type: 'event', name: 'ringing' }));
      c.on('connected', () => send({ type: 'event', name: 'connected' }));
      c.on('ended', (reason) => send({ type: 'event', name: 'ended', data: reason }));
      c.on('error', (err) => send({ type: 'event', name: 'error', data: err?.message || String(err) }));
      return;
    }
    if (type === 'end') {
      try {
        call?.end();
      } catch {}
      return;
    }
    if (type === 'shutdown') {
      try {
        call?.end();
      } catch {}
      try {
        client?.disconnect();
      } catch {}
      setTimeout(() => process.exit(0), 300);
      return;
    }
  } catch (e) {
    console.error(`[CALLWORKER] ${type} gagal:`, e?.message || e);
    if (id != null) fail(id, e);
  }
});

send({ type: 'ready' });
