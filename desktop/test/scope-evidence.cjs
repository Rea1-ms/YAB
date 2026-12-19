'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');

// Instrument only the fixture's private include. Refuse stale or ambiguous
// anchors. FileWrite does not replace the result register being observed.
function instrument(input, desktop) {
  let source = input.replaceAll('\r\n', '\n').replaceAll('${__FILEDIR__}', () => desktop);
  const trace = event => 'FileWriteUTF16LE $report "audit-' + event + '$\\r$\\n"';
  function after(anchor, event, extra = '') {
    assert.equal(source.split(anchor).length, 2, anchor);
    source = source.replace(anchor, () => anchor + '\n        ' + trace(event) + extra);
  }
  const handler = 'GetFunctionAddress $0 un.yabScopeChanged';
  assert.equal(source.split(handler).length, 2);
  source = source.replace(handler, () => handler +
    '\n        ${if} $fault != ""\n          GetFunctionAddress $0 un.observeScope\n        ${endif}');
  after('BindChoices /NOUNLOAD $MultiUser.InstallModePage $MultiUser.InstallModePage.AllUsers $MultiUser.InstallModePage.CurrentUser $0\n        Pop $0', 'bind=$0');
  after('Pop $yabScopeSender', 'enter=$yabScopeSender');
  after('0x8545 $yabScopeSender 0 $0', 'claim=$0',
    '\n        ${if} $fault == "cut"\n          ' + trace('cut=$0') + '\n          Return\n        ${endif}');
  after('0x8544 $yabScopeSender $0 $0', 'ack=$0');
  after('Call un.yabRecordScope', 'complete=$installMode');
  after('0x8544 0 0 $0', 'native=$0,$yabScopeRetry,$yabScopeActive');
  after('${if} $0 P<> $MultiUser.InstallModePage', 'owner=$0');
  after('${if} $0 != ${ENABLED}', 'disabled=$0');
  after('StrCpy $yabScopeMode "CurrentUser"\n        ${endif}', 'read=$1,$2,$yabScopeMode');
  after('${if} $yabScopeDirectory == ""\n        ${orIf} $0 S!= $yabScopeDirectory', 'drift=$0,$yabScopeDirectory');
  after('invalid_scope:', 'reject=$phase');
  after('Function un.yabScopeBack', 'route=back');
  after('Function un.yabScopeLeave', 'route=next');
  after('Function un.yabDataChoiceChanged', 'data=enter');
  after('StrCpy $yabDeleteScope $installMode\n        ${endif}\n      ${endif}', 'data=complete');
  return source;
}

function values(events, key) {
  return events.filter(line => line.startsWith(key + '=')).map(line => line.slice(key.length + 1));
}

function evidence(events) {
  const count = key => values(events, key).length;
  return {
    // The fault driver sees raw notifications. The normal path leaves the
    // original handler in place and records native dispatch tickets directly.
    intercepted: count('notify'), tickets: values(events, 'audit-claim'),
    callbacks: count('audit-enter'), completions: count('audit-complete'),
    dataCallbacks: values(events, 'audit-data'), rejected: values(events, 'audit-reject'),
    observer: values(events, 'audit-native'), routes: values(events, 'audit-route'),
    authorizations: values(events, 'confirmed'), forwarded: values(events, 'launching-user'),
    elevated: events.filter(x => x === 'elevation-requested').length,
    removed: values(events, 'remove'), events,
  };
}

// Check only the synchronous scope/data milestones. The driver may also log
// welcome pages, control text and diagnostics between them. Consume each
// occurrence once so an earlier page cannot authorize a later removal.
function verifyOrder(events, { prior, fault, clicked, back, returning, recovery }) {
  const expected = ['audit-bind'];
  const leave = ['audit-route', 'audit-native'];
  const callback = ['notify', 'callback-enter', 'audit-enter', 'audit-claim'];
  const choice = ['audit-data', 'audit-data', 'choice']; // enter, complete, binding
  if (prior === '1') expected.push(...leave, 'audit-read', 'visit', ...choice, 'audit-bind');
  expected.push('start', 'observer');

  // BM_CLICK returns only after the handler has returned or been suppressed.
  if (clicked) {
    expected.push('request');
    if (fault === 'cut') expected.push(...callback, 'audit-cut', 'callback-return');
    else expected.push('notify', 'suppressed');
    expected.push('pending');
  }
  expected.push('enabled-target');
  if (fault === 'invalid') expected.push('missing-user');
  if (fault === 'directory') expected.push('directory');
  expected.push('radios');

  if (back) expected.push(...leave, 'audit-reject', 'audit-bind', 'reopened');
  if (!returning) {
    expected.push(...leave);
    if (fault === 'disabled') expected.push('audit-disabled');
    if (fault === 'invalid') expected.push('audit-owner');
    if (fault === 'ambiguous' || fault === 'directory') expected.push('audit-read');
    if (fault === 'directory') expected.push('audit-drift');
    expected.push('audit-reject', 'blocked');
  }

  if (returning || recovery) {
    expected.push('reselect', ...callback, 'audit-read', 'audit-ack', 'audit-complete',
      'callback-return', ...leave, 'audit-read', 'visit');
    if (recovery) expected.push(...choice);
    expected.push('confirmed');
    if (recovery) expected.push('remove', 'remove', 'remove', 'remove');
    expected.push('finish');
  } else {
    expected.push(...leave, 'audit-reject', 'stopped');
  }

  const milestones = new Set([...expected, 'finish', 'stopped']);
  let index = 0;
  for (const event of events) {
    const key = event.split('=', 1)[0];
    if (!milestones.has(key)) continue;
    assert.equal(key, expected[index],
      `scope order ${index + 1}: expected ${expected[index]}, got ${key}`);
    index++;
  }
  assert.equal(index, expected.length, 'scope order missing ' + expected[index]);
}

function verifyFault(events, initial, fault, prior, scratch, env = process.env) {
  const lines = key => values(events, key);
  const same = (key, expected) => assert.deepEqual(lines(key), expected, key + '\n' + events.join('\n'));
  const back = fault === 'back' || fault === 'back-recover';
  const recovery = fault === 'recover' || fault === 'back-recover';
  const returning = fault === 'return';
  const cut = fault === 'cut';
  const clicked = back || recovery || returning || cut || fault === 'next';
  const other = initial === 'all' ? 'CurrentUser' : 'all';
  const first = prior === '1' ? ['next'] : [];
  const selected = recovery ? other : initial;
  const accepted = recovery || returning;
  const folder = mode => path.join(scratch, mode === 'all' ? 'machine' : 'personal');
  same('audit-bind', Array(1 + first.length + Number(back)).fill('1'));
  same('audit-data', Array(first.length + Number(recovery)).fill(['enter', 'complete']).flat());
  same('audit-route', [...first, ...(back ? ['back'] : []), 'next', ...(returning ? [] : [recovery ? 'next' : 'back'])]);
  same('audit-native', [
    ...first.map(() => '1,,1'), clicked && !returning ? '0,,1' : '1,,1',
    ...(back ? ['1,1,1'] : []), ...(returning ? [] : [recovery ? '1,,1' : clicked && !back ? '0,1,1' : '1,1,1']),
  ]);
  same('audit-reject', [...(back ? ['back'] : []), ...(returning ? [] : ['blocked']), ...(accepted ? [] : ['stop'])]);
  same('audit-owner', fault === 'invalid' ? ['0'] : []);
  same('audit-disabled', fault === 'disabled' ? ['0'] : []);
  same('audit-drift', fault === 'directory' ? [path.join(scratch, 'changed') + ',' + folder(initial)] : []);
  const reading = mode => mode === 'all' ? '1,0,all' : '0,1,CurrentUser';
  same('audit-read', [
    ...first.map(() => reading(initial)),
    ...(fault === 'ambiguous' ? ['1,1,'] : fault === 'directory' ? [reading(initial)] : []),
    ...(accepted ? [reading(selected), reading(selected)] : []),
  ]);
  same('radios', [clicked ? '1,0' : fault === 'ambiguous' ? '1,1' : '0,1']);
  same('enabled-target', [fault === 'disabled' ? '0' : '1']);
  same('missing-user', fault === 'invalid' ? ['0'] : []);
  same('directory', fault === 'directory' ? [Array(2).fill(path.join(scratch, 'changed')).join(',')] : []);
  const request = lines('request');
  const second = lines('reselect');
  assert.equal(request.length, Number(clicked));
  assert.equal(second.length, Number(accepted));
  for (const handle of [...request, ...second]) assert.match(handle, /^-?[1-9]\d*$/);
  if (fault === 'recover') assert.deepEqual(second, request);
  if (returning) assert.notDeepEqual(second, request);
  same('notify', [...request, ...second].map(h => h + ',' + initial));
  same('suppressed', cut ? [] : request);
  same('pending', clicked ? ['0,' + initial] : []);
  const calls = cut ? request : second;
  same('callback-enter', calls);
  same('audit-enter', calls);
  const claims = lines('audit-claim');
  assert.equal(claims.length, calls.length);
  for (const ticket of claims) assert.match(ticket, /^-?[1-9]\d*$/);
  same('audit-cut', cut ? claims : []);
  same('audit-ack', accepted ? [fault === 'back-recover' ? '1' : '2'] : []);
  same('audit-complete', accepted ? [selected] : []);
  same('callback-return', cut ? [initial + ',' + (prior === '1' ? '0' : '1') + ','] : accepted ? [selected + ',1,'] : []);
  same('reopened', back ? ['1,1,'] : []);
  const trace = [initial, fault, prior, ...events].join('\n');
  assert.deepEqual(lines('observer'), ['1'], trace);
  assert.deepEqual(lines('start'), [initial + (prior === '1' ? ',0,' + folder(initial) : ',1,')], trace);
  assert.deepEqual(lines('launching-user'), []);
  assert.ok(!events.includes('elevation-requested'), trace);
  assert.deepEqual(lines('blocked'), returning ? [] :
    ['1,1,,,,Select the installation again. The scope could not be verified. Application data will be kept by default.'], trace);
  assert.deepEqual(lines('visit'), [
    ...(prior === '1' ? ['bind,' + initial + ',' + folder(initial) + ',1'] : []),
    ...(returning || recovery ? ['final,' + selected + ',' + folder(selected) + ',1'] : []),
  ], trace);
  assert.deepEqual(lines('choice'), [
    ...(prior === '1' ? [initial + ',' + folder(initial) + ',0'] : []),
    ...(recovery ? [selected + ',' + folder(selected) + ',0'] : []),
  ], trace);
  assert.deepEqual(lines('confirmed'), recovery ? ['page,keep=0'] : returning ? [',keep=1'] : [], trace);
  assert.deepEqual(lines('remove'), recovery ? [
    path.join(folder(selected), 'config'), path.join(folder(selected), 'data'),
    path.join(env.LOCALAPPDATA, 'YAB', selected === 'all' ? 'all-users' : 'current-user'),
    path.join(env.APPDATA, 'yab-desktop'),
  ] : [], trace);
  assert.equal(events.at(-1), recovery || returning ? 'finish' : 'stopped', trace);
  verifyOrder(events, { prior, fault, clicked, back, returning, recovery });
}

module.exports = { instrument, evidence, verifyFault };
