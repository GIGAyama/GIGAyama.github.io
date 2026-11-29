import test from 'node:test';
import assert from 'node:assert/strict';
import * as skill from '../../standards/skills/giga-measure/scripts/measure-lib.mjs';
import * as web from '../../standards/web/verify-no-external.mjs';

/* giga-measure は配布先へ単独で配られ、standards/web/ は配られないので、
   「宣言していない外部への通信」の決まりを写して持っている。写しが正本
   （verify-no-external.mjs）とずれると、手元の実測と週 1 回の巡回で、
   同じ画面への答えが食い違う。ここは、その 2 つが同じ答えを返すことを見る。 */

const CONFIGS = [
  {},
  { securityExceptions: 'broken' },
  { securityExceptions: [{ rule: 'external-runtime-host', value: ' Fonts.GSTATIC.com ', reason: 'x' }] },
  { securityExceptions: [{ rule: 'external-runtime-host', value: 'example.com' }, { rule: 'secret', value: 'cdn.test' }, null, { rule: 'external-runtime-host' }] },
];
const URLS = [
  'http://127.0.0.1:4173/index.html', 'data:text/plain,a', 'blob:http://127.0.0.1:4173/x', 'about:blank',
  'https://fonts.gstatic.com/s/a.woff2', 'https://sub.example.com/a.js', 'https://example.com.evil.test/a.js',
  'https://cdn.jsdelivr.net/npm/a', 'https://cdn.jsdelivr.net/npm/b', '//not-a-url', 'https://unpkg.com/x',
];

test('許した外部ホストの読み方が、正本（verify-no-external）と同じ', () => {
  for (const config of CONFIGS) {
    const read = () => JSON.stringify(config);
    assert.deepEqual(skill.declaredHosts(config), web.declaredHosts('/repo', read), JSON.stringify(config));
  }
});

test('宣言していない外部ホストの選び方が、正本（verify-no-external）と同じ', () => {
  for (const config of CONFIGS) {
    const allowed = skill.declaredHosts(config);
    assert.deepEqual(
      skill.undeclared(URLS, 'http://127.0.0.1:4173/', allowed),
      web.undeclared(URLS, 'http://127.0.0.1:4173/', allowed),
      JSON.stringify(config),
    );
  }
});
