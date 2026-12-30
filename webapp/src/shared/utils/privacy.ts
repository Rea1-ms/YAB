// Match core.redact for both legacy profile keys and individual provider fields.
const credential =
  /password|passwd|pwd|passphrase|secret|token|cookie|authorization|bearer|webhook|credential|session[_-]?id|proxy|密码|令牌|密钥|凭据|口令/i;
const field =
  /^(?:push_(?!after_error$|after_completion$).+|.*(?:keys?|url)|headers?|auth|sign|ciphertext|endpoint|user(?:name|_?id)?|group_id|chat_id|corp_?id|agent_?id|openid|touser|qq|email|from|to)$/i;

export function isSensitive(key: string): boolean {
  return credential.test(key) || field.test(key);
}

const privateText = new RegExp(
  credential.source +
    '|' +
    /basic\s+|api[-_ ]?key|access[-_ ]?key|private[-_ ]?key|sctkey|push_\w+|chat_id|(?:\b[\w-]*(?:keys?|url)|\b(?:auth|config|headers?|params|sign|ciphertext|endpoint|user(?:name|_?id)?|group_id|corp_?id|agent_?id|openid|touser|qq|email|from|to)\b|配置)["']?\s*[:=：]|(?:https?|socks5?h?|wss?|ftp):\/\/|eyJ[\w-]+\.[\w-]+\.|(?:gh[pousr]_|sk-)[\w-]{8}/
      .source,
  'i',
);

export function redact(text: string): string {
  // Strip terminal formatting before matching split field names.
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/\x1b\[[0-9;]*[a-zA-Z]|[\x00-\x08\x0b-\x1f\u200b-\u200f\ufeff]/g, '');
  const compact =
    clean.includes('\n') || clean.includes('\\n')
      ? clean
          .split(/\n|\\n/)
          .map((line) => line.trim())
          .join('')
      : clean;
  const source = compact !== clean && privateText.test(compact) ? compact : clean;
  const start = source.search(privateText);
  return start < 0 ? source : source.slice(0, start) + '[***]';
}
