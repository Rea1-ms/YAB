'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');

const sensitive = /password|passwd|pwd|passphrase|secret|token|cookie|authorization|bearer|basic\s+|api[-_ ]?key|access[-_ ]?key|private[-_ ]?key|webhook|sctkey|credential|sessionid|push_\w+|proxy|chat_id|(?:user_?id|group_id|corp_?id|device_keys?|pushkey|sckey|apikey)\b["']?\s*[:=]|密码|令牌|密钥|凭据|口令|(?:\b(?:key|auth|config|headers|params)\b|配置)["']?\s*[:=]|(?:https?|socks5?|wss?|ftp):\/\/|eyJ[\w-]+\.[\w-]+\.|(?:gh[pousr]_|sk-)[\w-]{8}/i;

function clean(value) {
  return String(value).replace(/\x1b\[[0-9;]*[a-zA-Z]|[\x00-\x08\x0b-\x1f\u200b-\u200f\ufeff]/g, '');
}

function secrets(secret) {
  return [secret, process.env.BAAS_WEBUI_TOKEN, process.env.YAB_DESKTOP_UPDATE_TOKEN].filter(Boolean);
}

function redact(value, secret) {
  let text = clean(value);
  if (text.includes('\n') || text.includes('\\n')) {
    const compact = text.replaceAll('\\n', '\n').split('\n').map(part => part.trim()).join('');
    if (sensitive.test(compact) || secrets(secret).some(word => compact.includes(word))) text = compact;
  }
  for (const word of secrets(secret)) {
    if (word) text = text.split(word).join('[***]');
  }
  const match = sensitive.exec(text);
  return (match ? text.slice(0, match.index) + '[***]' : text).slice(0, 16000);
}

function redactor(secret) {
  let waiting = false, folded = false, prefix = '', auth = false, remaining = [];
  return raw => {
    let line = clean(raw);
    const value = line.replaceAll('\\n', '\n').split('\n').map(part => part.trim()).join('');
    let compact = value;
    if (value && remaining.length) {
      const rest = remaining;
      remaining = [];
      if (rest.some(part => value === part ||
          (value.startsWith(part) && !/[a-z0-9]/i.test(value[part.length])))) line = compact = '[***]';
      else {
        remaining = rest.filter(part => part.startsWith(value)).map(part => part.slice(value.length));
        if (remaining.length) line = compact = '[***]';
      }
    }
    if (value && compact !== '[***]') {
      // Keep punctuation inside a registered value. A single bare character
      // can be a normal message, so hide only a matching continuation.
      const word = value.split(/\s+/).at(-1);
      const tail = /(?:^|[\s:="'(])([^\s:="'(]+)$/.exec(word);
      for (const part of new Set([word, tail?.[1] ?? word])) {
        remaining = secrets(secret).filter(s => s.length > part.length && s.startsWith(part))
          .map(s => s.slice(part.length));
        if (remaining.length) {
          if (value.length > 1) line = compact = compact.slice(0, -part.length) + '[***]';
          break;
        }
      }
    }
    const joined = prefix + compact.trimStart();
    const split = prefix && sensitive.exec(joined)?.index < prefix.length;
    const hide = split || waiting || (folded && /^\s/.test(line)) ||
      (auth && /^[A-Za-z0-9._~+/=-]+$/.test(value) && /[0-9._~+/=-]/.test(value));
    if (value) auth = /\b(?:bearer|basic)\s+\S+/i.test(compact);
    const label = split ? joined : compact;
    const hit = sensitive.exec(label);
    const suffix = hit ? label.slice(hit.index + hit[0].length) : label;
    waiting = (waiting || !!hit) && /^["']?[:=]?(?:bearer|basic)?["']?(?:[|>][1-9+-]{0,2})?$/i.test(suffix.replace(/\s+/g, ''));
    folded = !!hit || !!hide;
    prefix = folded ? '' : (joined.trimEnd().match(/[a-z_\u4e00-\u9fff-]{1,32}$/i)?.[0] ?? '');
    return hide ? '[***]' : redact(line, secret);
  };
}

function connectStream(stream, accept, secret) {
  const decoder = new StringDecoder('utf8');
  const filter = redactor(secret);
  let pending = '', closed = false, oversized = false;
  function append(part) {
    if (!oversized && pending.length + part.length <= 65536) {
      pending += part;
      return;
    }
    // Retain a bounded prefix and suffix for continuation detection only.
    const joined = pending + part;
    pending = joined.slice(0, 32768) + joined.slice(-2048);
    oversized = true;
  }
  function read(chunk) {
    if (closed) return;
    let start = 0, end;
    while ((end = chunk.indexOf('\n', start)) !== -1) {
      append(chunk.slice(start, end));
      const line = filter(pending);
      if (oversized || line) accept(oversized ? '[oversized line]' : line);
      pending = '';
      oversized = false;
      start = end + 1;
    }
    append(chunk.slice(start));
  }
  function flush() {
    if (closed) return;
    read(decoder.end() + '\n');
    closed = true;
  }
  stream.on('data', bytes => read(decoder.write(bytes)));
  stream.once('end', flush);
  stream.once('close', flush);
  stream.once('error', flush);
  return flush;
}

function checked(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('Unsafe log');
  return stat?.size || 0;
}

function journal(base, secret, limit = 10 * 1024 * 1024) {
  const dir = path.join(base, 'logs');
  const files = Array.from({ length: 5 }, (_, i) => path.join(dir, 'yab-desktop' + (i ? '.' + i : '') + '.jsonl'));
  const filters = new Map();
  return (l, message, source = 'desktop') => {
    try {
      if (!filters.has(source)) filters.set(source, redactor(secret));
      const line = JSON.stringify({ t: Date.now() / 1000, l, id: randomUUID().replaceAll('-', ''),
        m: '[' + source + '] ' + filters.get(source)(message) }) + '\n';
      const bytes = Buffer.byteLength(line);
      if (bytes > limit) return;
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (fs.realpathSync(dir) !== path.join(fs.realpathSync(base), 'logs')) return;
      if (checked(files[0]) + bytes > limit) {
        files.forEach(checked);
        for (let i = 4; i > 0; i--) {
          if (fs.existsSync(files[i-1])) fs.renameSync(files[i-1], files[i]);
        }
      }
      fs.appendFileSync(files[0], line, { mode: 0o600 });
    } catch { /* logging must not interrupt startup */ }
  };
}

function describeFailure(error) {
  // Retain locations only. Error messages and rejection reasons may contain raw payloads.
  try {
    if (!(error instanceof Error)) return 'Unhandled rejection';
    const frames = String(error.stack).split('\n').slice(1)
      .map(line => line.match(/(?:^|[\\/])([\w.-]+\.[cm]?js:\d+:\d+)\)?$/)?.[1])
      .filter(Boolean).slice(-24);
    const kind = /^(?:Type|Range|Syntax|Reference|URI|Eval|Aggregate)?Error$/.test(error.name)
      ? error.name : 'Error';
    return [kind, ...frames].join('\n');
  } catch { return 'Unhandled exception'; }
}

module.exports = { redact, connectStream, journal, describeFailure };
