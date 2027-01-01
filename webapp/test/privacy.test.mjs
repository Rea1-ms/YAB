import assert from 'node:assert/strict';
import test from 'node:test';
import { isSensitive, redact } from '../src/shared/utils/privacy.ts';
import { advancedDrafts, clearAppliedDrafts, forgetAdvancedDraft } from '../src/features/profile/drafts.ts';

test('credentials and notification profile fields are private, trigger switches remain visible', () => {
  for (const key of ['push_onepush', 'push_json', 'push_telegram_api', 'device_key', 'corpsecret', 'chat_id', 'user', 'agent_id', 'proxy', 'endpoint', 'api_url', 'Authorization', 'session_id']) {
    assert.equal(isSensitive(key), true, key);
  }
  for (const key of ['push_after_error', 'push_after_completion', 'lesson_times', 'name']) {
    assert.equal(isSensitive(key), false, key);
  }
});

test('log and error display removes nested, formatted and multiline credentials', () => {
  for (const value of ['user=PRIVATE', '"device_key": "PRIVATE"', 'agentid: PRIVATE', 'api_url=PRIVATE', 'pass\x1b[31mword=PRIVATE', 'to\nken: PRIVATE', 'Bearer PRIVATE', 'https://PRIVATE', 'socks5h://PRIVATE', '邮箱密码：PRIVATE', 'session-id: PRIVATE']) {
    const result = redact('failed ' + value + '\ntrailing PRIVATE');
    assert.ok(result.startsWith('failed '), result);
    assert.ok(!result.includes('PRIVATE'), result);
    assert.equal(redact(result), result);
  }
  assert.equal(redact('user action completed\nready'), 'user action completed\nready');
});

test('switching profiles keeps raw JSON and only clears the acknowledged draft', () => {
  const first = advancedDrafts('first');
  const other = advancedDrafts('other');
  const incomplete = {raw: '{'};
  first.set('editing', incomplete);
  first.set('saved', {raw: '{"second":2, "first":1}'});
  first.set('changed', {raw: '[2]'});
  other.set('saved', {raw: '[3]'});
  clearAppliedDrafts('first', {editing: {}, saved: {first: 1, second: 2}, changed: [1]});
  assert.equal(advancedDrafts('first').get('editing'), incomplete);
  assert.equal(first.get('changed').raw, '[2]');
  assert.equal(first.has('saved'), false);
  forgetAdvancedDraft('first');
  assert.equal(first.size, 0);
  assert.equal(advancedDrafts('other').get('saved').raw, '[3]');
  forgetAdvancedDraft('other');
});
