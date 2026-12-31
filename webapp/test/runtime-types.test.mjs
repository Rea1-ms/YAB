import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer as createVite } from 'vite';

test('后端运行时数据契约', async (t) => {
  const loader = await createVite({
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => loader.close());
  const { validateConfig, validateEvents, validateReply, validatePush, validateWrite, diagnostics } =
    await loader.ssrLoadModule('/src/shared/api/runtime.ts');
  const event = {
    enabled: true, priority: 1, interval: 0.5, next_tick: 12.5,
    event_name: '扩展任务', func_name: 'extension', daily_reset: [[23, 59, 59]],
    disabled_time_range: [[[0, 0, 0], [24, 0, 0]]], pre_task: [], post_task: ['arena'],
  };
  await t.test('旧版数值、勾选、待复核和扩展字段原样保留', () => {
    const snapshot = {
      CommonShopList: [0, true], TacticalChallengeShopList: ['待核对'],
      TacticalChallengeShopListNeedsReview: true, CommonShopRefreshTime: 2,
      alreadyCreateTime: 1, last_refresh_config_time: 123.5, activity_sweep_task_number: '4',
      lesson_times: [null], extra: { enabled: 42 }, push_onepush: [{ provider: 'extension' }],
    };
    const original = structuredClone(snapshot);
    validateConfig(snapshot);
    assert.deepEqual(snapshot, original);
    assert.throws(() => validateConfig({ ...snapshot, TacticalChallengeShopListNeedsReview: false }), /TacticalChallengeShopList\[0\]/);
    assert.throws(() => validateConfig({ side_team_attribute: [['ok'], [1]] }), /side_team_attribute\[1\]\[0\]/);
    assert.throws(() => validateConfig({ _revision: 0 }), /_revision/);
    assert.throws(() => validateConfig({ push_json: ['secret'] }), (e) => e.message.includes('push_json') && !e.message.includes('secret'));
  });
  await t.test('分别校验每日刷新时刻和停用时段，拒绝重复任务', () => {
    validateEvents([event]);
    assert.throws(() => validateEvents([event, event]), /func_name/);
    for (const [key, value] of Object.entries({daily_reset: [[24, 0, 0]], interval: Infinity, disabled_time_range: [[[1, 0, 0]]], pre_task: [1], enabled: 1, _revision: false})) {
      assert.throws(() => validateEvents([{ ...event, [key]: value }]), new RegExp(key));
    }
    assert.throws(() => validateReply(['EventConfig:d', 'set_event'], { conflict: [{}] }), /conflict\[0\]/);
    validateReply(['EventConfig:d', 'set_event'], { conflict: [{...event, _revision: 'new'}] });
  });
  await t.test('拒绝无效日历时间、兑换码奖励和兑换回执', async () => {
    const { calendarFeed, couponFeed } = await loader.ssrLoadModule('/src/shared/api/runtime.ts');
    const row = { name: '活动', kind: '挑战', start: 1, end: 'invalid' };
    assert.throws(() => calendarFeed({ stale: false, rows: [row] }), /rows\[0\].end/);
    const coupon = { region: 'Global', code: 'CODE', reward: '300', start: 1, end: 2, source: 'url' };
    assert.throws(() => couponFeed({ stale: false, updated: null, rows: [coupon] }), /rows\[0\].reward/);
    const v = { panels: [], cards: [], couponReceipts: { CODE: 'unknown' } };
    assert.throws(() => validatePush({ t: 'Panels:d', o: 'full', v }), /couponReceipts/);
    assert.throws(() => validateReply(['Panels:d', 'mark_coupon'], false), /mark_coupon/);
  });
  await t.test('校验响应结构和订阅操作', () => {
    assert.throws(() => validateWrite(['ConfigArg:d', 'set', { key: 'autostart', value: 'false' }]), /autostart/);
    assert.throws(() => validateWrite(['ConfigArg:d', 'set_fields', { values: { adbIP: 7 } }]), /adbIP/);
    assert.throws(() => validateReply(['ConfigArg:d', 'set'], { type: 'ack', snapshot: {} }), /snapshot._revision/);
    assert.throws(() => validateReply(['ConfigArg:d', 'set'], { type: 'ack', snapshot: { server: [] } }), /snapshot.server/);
    assert.throws(() => validateReply(['Meta', 'webui_get'], { saved: { host: '', port: '123' } }), /saved.port/);
    assert.throws(() => validateReply(['Assets:d', 'get'], { ap: { count: '1' } }), /ap.count/);
    assert.throws(() => diagnostics([{ l: 8, t: 1, m: 'bad' }]), /diagnostics\[0\].l/);
    assert.throws(() => validatePush({ t: 'State:d', o: 'full', v: {running: true} }), /button/);
    assert.throws(() => validatePush({ t: 'Panels:d', o: 'full', v: {panels: [{}], cards: []} }), /panels\[0\].id/);
    assert.throws(() => validatePush({ t: 'ConfigArg:d', o: 'add', v: {} }), /操作/);
  });
  await t.test('坏消息不替换订阅快照，后续消息仍可到达', async () => {
    const { ws } = await loader.ssrLoadModule('/src/shared/api/ws.ts');
    const seen = [];
    const stop = ws.subscribe('State:d', (msg) => seen.push(msg.v));
    t.after(stop);
    for (const running of [true, 1, false]) {
      ws.onMessage(JSON.stringify({ t: 'State:d', o: 'set', v: { running } }));
    }
    assert.deepEqual(seen, [{running: true}, {running: false}]);
  });
});
