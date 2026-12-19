'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { verifyFault } = require('./scope-evidence.cjs');

// Examples for the log reader only. These never run the wizard.
test('scope evidence rejects incomplete traces', () => {
  const env = { APPDATA: 'roaming', LOCALAPPDATA: 'local' };
  const folder = scope => path.join('fixture', scope === 'all' ? 'machine' : 'personal');
  for (const initial of ['CurrentUser', 'all']) for (const prior of ['0', '1']) {
    for (const fault of ['disabled', 'ambiguous', 'invalid', 'directory', 'next', 'cut', 'back', 'back-recover', 'recover', 'return']) {
      const rows = ['audit-bind=1'];
      const reading = mode => 'audit-read=' + (mode === 'all' ? '1,0,all' : '0,1,CurrentUser');
      const check = data => verifyFault(data, initial, fault, prior, 'fixture', env);
      function choice(phase, mode) {
        rows.push('visit=' + [phase, mode, folder(mode), 1], 'audit-data=enter', 'audit-data=complete',
          'choice=' + [mode, folder(mode), 0]);
      }
      if (prior === '1') {
        rows.push('audit-route=next', 'audit-native=1,,1', reading(initial));
        choice('bind', initial);
        rows.push('audit-bind=1');
      }
      rows.push('start=' + [initial, 1 - Number(prior), prior === '1' ? folder(initial) : ''], 'observer=1');
      const changed = path.join('fixture', 'changed');
      const reasons = {
        disabled: 'audit-disabled=0', ambiguous: 'audit-read=1,1,', invalid: 'audit-owner=0',
        directory: 'audit-drift=' + [changed, folder(initial)],
      };
      const missed = !reasons[fault];
      const back = fault.startsWith('back');
      const recover = fault.endsWith('recover');
      const returning = fault === 'return';
      const mode = returning ? initial : initial === 'all' ? 'CurrentUser' : 'all';
      if (missed) {
        rows.push('request=11', 'notify=11,' + initial);
        if (fault === 'cut') rows.push('callback-enter=11', 'audit-enter=11', 'audit-claim=4', 'audit-cut=4',
          'callback-return=' + [initial, 1 - Number(prior), '']);
        else rows.push('suppressed=11');
        rows.push('pending=0,' + initial);
      }
      rows.push('enabled-target=' + Number(fault !== 'disabled'));
      if (fault === 'invalid') rows.push('missing-user=0');
      if (fault === 'directory') rows.push('directory=' + [changed, changed]);
      rows.push(missed ? 'radios=1,0' : fault === 'ambiguous' ? 'radios=1,1' : 'radios=0,1');
      if (back) rows.push('audit-route=back', 'audit-native=0,,1', 'audit-reject=back', 'audit-bind=1', 'reopened=1,1,');
      if (!returning) {
        rows.push('audit-route=next', back ? 'audit-native=1,1,1' : missed ? 'audit-native=0,,1' : 'audit-native=1,,1');
        if (fault === 'directory') rows.push(reading(initial));
        if (!missed) rows.push(reasons[fault]);
        rows.push('audit-reject=blocked', 'blocked=1,1,,,,Select the installation again. The scope could not be verified. Application data will be kept by default.');
      }
      if (returning || recover) {
        const handle = returning ? 12 : back ? 22 : 11;
        rows.push('reselect=' + handle, 'notify=' + handle + ',' + initial, 'callback-enter=' + handle,
          'audit-enter=' + handle, 'audit-claim=5', reading(mode), back ? 'audit-ack=1' : 'audit-ack=2',
          'audit-complete=' + mode, 'callback-return=' + mode + ',1,', 'audit-route=next', 'audit-native=1,,1', reading(mode));
        if (recover) {
          choice('final', mode);
          rows.push('confirmed=page,keep=0', 'remove=' + path.join(folder(mode), 'config'),
            'remove=' + path.join(folder(mode), 'data'),
            'remove=' + path.join('local', 'YAB', mode === 'all' ? 'all-users' : 'current-user'),
            'remove=' + path.join('roaming', 'yab-desktop'));
        } else rows.push('visit=' + ['final', initial, folder(initial), 1], 'confirmed=,keep=1');
        rows.push('finish');
      } else rows.push('audit-route=back', missed && !back ? 'audit-native=0,1,1' : 'audit-native=1,1,1',
        'audit-reject=stop', 'stopped');
      check(rows);
      checkOrder(rows, check);
      for (const [index] of rows.entries()) assert.throws(() => check(rows.toSpliced(index, 1)), assert.AssertionError);
      for (const extra of ['elevation-requested', 'launching-user=unexpected', 'remove=unexpected',
        'audit-enter=33', 'audit-complete=all', 'audit-disabled=0', 'audit-reject=early']) {
        assert.throws(() => check([extra, ...rows]), assert.AssertionError);
      }
    }
  }
});

// Move whole records, never their values. Each mutation keeps the terminal
// line and the complete ordered list of values within every key unchanged.
function checkOrder(rows, check) {
  const key = row => row.split('=', 1)[0];
  const groups = Object.groupBy(rows, key);
  function moveEarlier(from, to, count = 1) {
    assert.ok(to >= 0 && from > to);
    const changed = rows.slice();
    changed.splice(to, 0, ...changed.splice(from, count));
    assert.equal(changed.at(-1), rows.at(-1));
    assert.deepEqual(Object.groupBy(changed, key), groups);
    assert.throws(() => check(changed), { name: 'AssertionError', message: /^scope order / });
  }

  // Additional UI diagnostics do not affect the relative order.
  check(rows.flatMap(row => ['diagnostic=extra', row]));
  for (let i = 1; i < rows.length - 1; i++) {
    if (key(rows[i - 1]) !== key(rows[i])) moveEarlier(i, i - 1);
  }
  const first = name => rows.findIndex(row => key(row) === name);
  if (first('remove') >= 0) {
    moveEarlier(first('remove'), first('confirmed'), 4);
    if (first('choice') < first('start')) moveEarlier(first('remove'), first('start'), 4);
    moveEarlier(first('reselect'), first('blocked'));
  }
}
