'use strict';

const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');

async function watchConfigWrites(devtools) {
  const pending = new Map();
  const completed = [];
  await devtools.sendCommand('Network.enable');
  devtools.on('message', (_event, method, { requestId, response }) => {
    if (!['Network.webSocketFrameSent', 'Network.webSocketFrameReceived'].includes(method) || response.opcode !== 1) return;
    const frame = JSON.parse(response.payloadData);
    const key = `${requestId}:${frame.i}`;
    if (method === 'Network.webSocketFrameSent') {
      if (['set', 'set_sweep', 'webui_save'].includes(frame.f)) pending.set(key, frame);
    } else if (pending.has(key)) {
      completed.push({ request: pending.get(key), error: frame.e, result: frame.r });
      pending.delete(key);
    }
  });

  // Wait for the reply before reading the file. A concurrent read can block replacement on Windows.
  return async function waitForWrite(method, matches) {
    for (let count = 0; count < 150; count++) {
      const reply = completed.find(({ request }) => request.f === method && matches(request.v));
      if (reply) {
        assert.equal(reply.error ?? null, null);
        return { params: reply.request.v, result: reply.result };
      }
      await sleep(30);
    }
    throw new Error('Settings did not save automatically: ' + method);
  };
}

module.exports = { watchConfigWrites };
