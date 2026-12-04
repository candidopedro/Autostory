// B6: o logger só aceita campos da lista e valores curtos sem texto livre.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLogger } = require('../server/storycraft/log');

test('campos fora da lista e texto livre são descartados', () => {
  const lines = [];
  const log = createLogger((l) => lines.push(l));
  log({
    event: 'story',
    apiKey: 'AIzaLEAK123',
    image: 'iVBORw0KGgo',
    caption: 'minha legenda',
    response: '{"candidates":[]}',
    reason: 'texto livre com espaços',
    checks: { format: true, raw: 'x' },
  });
  const entry = JSON.parse(lines[0].replace('[storycraft] ', ''));
  assert.deepEqual(Object.keys(entry).sort(), ['checks', 'event', 'ts']);
  assert.deepEqual(entry.checks, { format: true });
  assert.ok(!lines[0].includes('AIzaLEAK123'));
});
