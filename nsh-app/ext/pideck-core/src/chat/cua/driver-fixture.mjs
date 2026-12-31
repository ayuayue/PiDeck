// Synthetic protocol-2 peer. No desktop APIs, downloads or user data.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, renameSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

function frame(kind, id, value) {
  const body = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(9);
  header.writeUInt32LE(body.length + 5);
  header[4] = kind;
  header.writeUInt32LE(id, 5);
  process.stdout.write(Buffer.concat([header, body]));
}

frame(1, 0, { protocol: 2, system: 'windows', version: 'driver-windows-v3' });
let listings = 0;
const windowInfo = () => ({ window: 7, title: 'Example',
  at: [existsSync('moved') ? 400 : -120, 20, 800, 600],
  onScreen: !(listings >= 3 && existsSync('minimize-after-read')) });
let reads = 0;
let fieldValue = 'Private sample';
let saved = false;
let city = '';
let offset = 0;
const scrollSteps = existsSync('flexible-scroll') ? [96, -48, 96, -144, 96, 96] : null;
let loading = 0;
let dialog = false;
let buffer = Buffer.alloc(0);
for await (const chunk of process.stdin) {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length >= 9 && buffer.length >= buffer.readUInt32LE() + 4) {
    const end = buffer.readUInt32LE() + 4;
    assert.equal(buffer[4], 2);
    const id = buffer.readUInt32LE(5);
    const command = JSON.parse(buffer.subarray(9, end));
    buffer = buffer.subarray(end);
    appendFileSync('commands.txt', command.do + '\n');
    if (command.do === 'apps') {
      // Let the smoke test pause an automatic read during its window validation.
      if (++listings === 2 && existsSync('hold-next-validation')) {
        renameSync('hold-next-validation', 'validating');
        while (existsSync('validating')) await delay(10);
      }
      frame(3, id, { apps: [{ pid: 999999999, app: 'Fixture', bundle: 'Fixture.EXE', windows: [
        windowInfo(),
        { window: 8, title: 'Notes' }, { window: 9, title: 'Other', onScreen: false },
        ...(dialog ? [{ window: 12, title: 'Confirm' }] : []),
      ] }, { pid: 999999998, app: 'Restricted', bundle: 'ask.exe', windows: [{ window: 10, title: 'Hidden caption' }] },
        { pid: 999999997, app: 'Blocked', bundle: 'block.exe', windows: [{ window: 11, title: 'Blocked caption' }] }] });
    } else if (command.do === 'scroll') {
      const step = command.window === 8 ? { window: 8, dy: -48 } : { window: 7, dy: scrollSteps ? scrollSteps.shift() : 96 };
      assert.deepEqual(command, { do: 'scroll', app: '999999999', ...step });
      if (command.window === 7) offset += command.dy;
      if (existsSync('short-page')) offset = Math.min(offset, 96);
      frame(3, id, { did: 'scrolled', element: { value: 'Private scroll content' } });
    } else if (command.do === 'press') {
      assert.deepEqual(command, { do: 'press', app: '999999999', window: 7, ref: 'e2' });
      assert.equal(fieldValue, 'Test');
      if (existsSync('multi')) assert.equal(city, '杭州');
      assert.equal(saved, false);
      saved = true;
      if (existsSync('form-dialog')) dialog = true;
      frame(3, id, { did: 'pressed' });
    } else if (command.do === 'type') {
      if (command.ref === 'e3') {
        assert.deepEqual(command, { do: 'type', app: '999999999', window: 7, ref: 'e3', replace: true, text: '杭州' });
        city = command.text;
        if (existsSync('reset-name')) fieldValue = '';
      } else {
        assert.deepEqual(command, { do: 'type', app: '999999999', window: 7, ref: 'e1', replace: true, text: 'Test' });
        fieldValue = existsSync('normalize') ? command.text + ' (normalized)' : command.text;
      }
      frame(3, id, { did: 'replaced', arrived: 'changed', element: { value: 'Private echo' } });
    } else if (command.do === 'key') {
      if (command.key === 'Home') loading = 1;
      if (command.key === 'PageDown') loading = 3;
      if (command.key === 'Enter') dialog = true;
      frame(3, id, { did: 'sent ' + command.key, slow: true, focus: { value: 'Private echo' }, surroundings: { front: 'Private echo' } });
    } else if (command.do === 'click') {
      frame(4, id, { code: 'unsupported', message: 'Private echo', element: { label: 'Private echo' } });
    } else if (command.do === 'tree') {
      assert.ok([7, 8].includes(command.window));
      const role = command.role ?? 'TextField';
      const filter = role === 'Button' ? { role } : {};
      assert.deepEqual(command, { do: 'tree', app: '999999999', window: command.window, ...filter });
      const label = role === 'Button' && ++reads === 2 ? 'Private echo' : 'Name';
      const elements = loading ? [] : [{ role, ref: 'e1', label, value: fieldValue, at: [10, 400 - offset, 120, 32] }];
      if (existsSync('form') && elements.length) {
        if (existsSync('edited')) elements[0].value = 'Edited';
        if (existsSync('multi')) elements.push({ role: 'TextField', ref: 'e3', label: 'City', value: city, at: [10, 440, 120, 32] });
        elements.push({ role: 'Button', ref: 'e2', label: 'Submit', at: [10, 450, 120, 32] });
        if (saved || existsSync('old-notice')) {
          elements.push({ role: 'Text', ref: 'e4', label: existsSync('save-error') ? '保存失败' : 'Saved' });
        }
      }
      if (loading) loading--;
      if (command.window === 8 && existsSync('dialog-after-read')) dialog = true;
      frame(3, id, { window: { window: command.window, title: command.window === 7 ? 'Example' : 'Notes' }, elements });
    } else {
      assert.deepEqual(command, { do: 'screenshot', app: '999999999', window: 7, size: 960 });
      frame(5, id, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
      frame(3, id, { mimeType: 'image/png', width: 1, height: 1, window: windowInfo(), region: [0, 0, 800, 600], pixelsPerPoint: 1 / 800 });
    }
  }
}
