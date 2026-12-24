'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');
const { gzipSync } = require('node:zlib');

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
  return mask(text, secrets(secret));
}

// Resolve full values, continuations and field cutoffs on the original
// string. A replacement must never destroy evidence of another match.
function mask(text, words, head = 0, tail = 0) {
  const ranges = [];
  if (head) ranges.push([0, head]);
  if (tail) ranges.push([text.length - tail, text.length]);
  const field = sensitive.exec(text);
  if (field) ranges.push([field.index, text.length]);
  for (const word of words) {
    for (let i = text.indexOf(word); i !== -1; i = text.indexOf(word, i + 1)) {
      ranges.push([i, i + word.length]);
    }
  }
  if (!ranges.length) return text.slice(0, 16000);
  const pieces = [];
  let end = 0;
  for (const [left, right] of ranges.sort((a, b) => a[0] - b[0])) {
    if (left >= end) pieces.push(text.slice(end, left), '[***]');
    end = Math.max(end, right);
  }
  pieces.push(text.slice(end));
  return pieces.join('').slice(0, 16000);
}

// Longest proper prefix of a registered value at the end of a record.
// Limit the scan to one value length and handle overlapping prefixes linearly.
function prefixSize(text, word) {
  const start = text.indexOf(word[0], Math.max(0, text.length - word.length));
  if (start < 0 || text.endsWith(word)) return 0;
  const tail = text.slice(start);
  if (word.startsWith(tail)) return tail.length;
  const failure = new Uint32Array(tail.length);
  let matched = 0;
  for (let i = 0; i < tail.length; i++) {
    if (i) {
      let j = failure[i - 1];
      while (j && word[j] !== word[i]) j = failure[j - 1];
      failure[i] = j + Number(word[j] === word[i]);
    }
    while (matched && tail[i] !== word[matched]) matched = failure[matched - 1];
    if (tail[i] === word[matched]) matched++;
  }
  return matched;
}

function redactor(secret) {
  const authLines = 8;
  let waiting = false, folded = false, prefix = '', auth = 0;
  // One offset per registered value, independent for each output stream.
  const offsets = new Map();
  return raw => {
    const line = clean(raw);
    const value = line.replaceAll('\\n', '\n').split('\n').map(part => part.trim()).join('');
    const compact = value;
    let head = 0, tail = 0;
    if (value) for (const word of new Set(secrets(secret))) {
      if (word.length < 2) continue;
      const offset = offsets.get(word);
      if (offset) {
        if (value.length < word.length - offset && word.startsWith(value, offset)) {
          offsets.set(word, offset + value.length);
          head = value.length;
          continue;
        }
        if (value.startsWith(word.slice(offset))) head = Math.max(head, word.length - offset);
      }
      const size = prefixSize(value, word);
      if (size) offsets.set(word, size);
      else offsets.delete(word);
      const embedded = value.length > size && /^[a-z]+$/.test(value.slice(-size - 1));
      if (value.length > 1 && !embedded) tail = Math.max(tail, size);
    }
    const joined = prefix + compact.trimStart();
    const split = prefix && sensitive.exec(joined)?.index < prefix.length;
    const continuation = auth && /^[A-Za-z0-9._~+/=-]+$/.test(value) && /[0-9._~+/=-]/.test(value);
    const hide = split || waiting || (folded && /^\s/.test(line)) || continuation;
    if (value) auth = /\b(?:bearer|basic)\s+\S+/i.test(compact) ? authLines : (continuation ? auth - 1 : 0);
    const label = split ? joined : compact;
    const hit = sensitive.exec(label);
    const suffix = hit ? label.slice(hit.index + hit[0].length) : label;
    waiting = (waiting || !!hit) && /^["']?[:=]?(?:bearer|basic)?["']?(?:[|>][1-9+-]{0,2})?$/i.test(suffix.replace(/\s+/g, ''));
    folded = !!hit || !!hide;
    prefix = folded ? '' : (joined.trimEnd().match(/[a-z_\u4e00-\u9fff-]{1,32}$/i)?.[0] ?? '');
    if (hide) return '[***]';
    if (head || tail) return mask(value, secrets(secret), head, tail);
    return redact(line, secret);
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
  const active = path.join(dir, 'yab-desktop.jsonl');
  const archives = Array.from({ length: 4 }, (_, i) => path.join(dir, `yab-desktop.${i + 1}.jsonl.gz`));
  const filters = new Map();
  const rates = new Map();
  const lifetime = 14 * 86400000;
  let day;

  function prune(now) {
    let remaining = archives.length * limit;
    for (const file of archives) {
      const size = checked(file);
      if (!size) continue;
      if (size > remaining || now - fs.statSync(file).mtimeMs > lifetime) fs.unlinkSync(file);
      else remaining -= size;
    }
  }

  function archive(file, now) {
    archives.forEach(checked);
    const temp = archives[0] + '.tmp';
    checked(temp);
    const modified = fs.statSync(file).mtime;
    const compressed = gzipSync(fs.readFileSync(file), { level: 1 });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        fs.writeFileSync(temp, compressed, { mode: 0o600 });
        fs.utimesSync(temp, modified, modified);
        break;
      } catch (error) {
        fs.rmSync(temp, { force: true });
        if (attempt || error.code !== 'ENOSPC') throw error;
        const oldest = archives.findLast(checked);
        if (!oldest) throw error;
        fs.unlinkSync(oldest);
      }
    }
    for (let i = archives.length - 1; i > 0; i--) {
      if (fs.existsSync(archives[i - 1])) fs.renameSync(archives[i - 1], archives[i]);
    }
    fs.renameSync(temp, archives[0]);
    fs.unlinkSync(file);
    prune(now);
  }

  function append(l, text, now) {
    const line = JSON.stringify({ t: now / 1000, l, id: randomUUID().replaceAll('-', ''), m: text }) + '\n';
    const bytes = Buffer.byteLength(line);
    if (bytes > limit) return;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (fs.realpathSync(dir) !== path.join(fs.realpathSync(base), 'logs')) return;
    const today = new Date(now).toDateString();
    if (today !== day) {
      for (const file of [...archives].reverse().map(name => name.slice(0, -3)).concat(active)) {
        if (!checked(file)) continue;
        const modified = fs.statSync(file).mtimeMs;
        if (now - modified > lifetime) fs.unlinkSync(file);
        else if (file !== active || new Date(modified).toDateString() !== today) archive(file, now);
      }
      prune(now);
      day = today;
    }
    if (checked(active) + bytes > limit) archive(active, now);
    fs.appendFileSync(active, line, { mode: 0o600 });
  }

  return (l, message, source = 'desktop') => {
    try {
      if (!filters.has(source)) filters.set(source, redactor(secret));
      const text = '[' + source + '] ' + filters.get(source)(message);
      const now = Date.now();
      let rate = rates.get(source);
      if (!rate || now - rate.start >= 60000) {
        rate = { start: now, bytes: 0, repeats: 0 };
        rates.set(source, rate);
      }
      const before = rate.bytes;
      rate.bytes += Buffer.byteLength(text);
      if (before < 10485760 && rate.bytes >= 10485760) {
        append(2, `[${source}] 日志增长异常：一分钟内消息量已达 10 MiB`, now);
      }
      rate.repeats = l >= 2 && rate.level === l && rate.text === text ? rate.repeats + 1 : 1;
      rate.level = l;
      rate.text = text;
      if (rate.repeats === 100 || rate.repeats % 1000 === 0) {
        append(2, `[${source}] 日志重复异常：一分钟内连续出现 ${rate.repeats} 次，正在合并重复项`, now);
      }
      if (rate.repeats < 100) append(l, text, now);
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
