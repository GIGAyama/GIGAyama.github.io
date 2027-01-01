/**
 * 【正本】standards/gas/Gemini.gs のテスト。
 *
 * GAS のランタイムは手元で動かせないので、UrlFetchApp / Utilities を偽物に
 * 差しかえて、Node で中身の判断だけを検査する。見るのは次の3点。
 *
 *   1. 一時エラー（429/503）で本当に再試行するか
 *   2. 再試行しても無駄なエラー（400/403）で即座にあきらめるか
 *   3. 200 でも本文が空のとき、成功として返してしまわないか
 *
 * 3番目がいちばん大事。空文字を成功として返すと、児童の画面に空欄が
 * 保存され、あとから原因を追えなくなる。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = fs.readFileSync(path.join(HERE, 'Gemini.gs'), 'utf8');

/** 応答の並びを与えて GigaGemini を作る。sleeps には待った時間が入る */
function load(responses) {
  const calls = [];
  const sleeps = [];
  const queue = [...responses];
  const sandbox = {
    module: { exports: {} },
    console,
    UrlFetchApp: {
      fetch(url, options) {
        calls.push({ url, options });
        const r = queue.shift();
        if (!r) throw new Error('テストの応答が足りません');
        return {
          getResponseCode: () => r.code,
          getContentText: () => r.body,
          getHeaders: () => r.headers || {},
        };
      },
      fetchAll(requests) {
        calls.push({ batch: requests.length, requests });
        return requests.map(() => {
          const r = queue.shift();
          if (!r) throw new Error('テストの応答が足りません');
          return { getResponseCode: () => r.code, getContentText: () => r.body };
        });
      },
    },
    Utilities: { sleep: (ms) => sleeps.push(ms) },
  };
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox);
  return { G: sandbox.module.exports, calls, sleeps };
}

/** vm の中で作られた値は別realmのプロトタイプを持ち、strict な deepEqual が
 *  「構造は同じだが参照が違う」で落ちる。検査したいのは中身なので、
 *  こちら側のrealmの素のオブジェクトに直してから比べる。 */
const plain = (v) => JSON.parse(JSON.stringify(v));

const okBody = (text) => JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] });
const errBody = (msg) => JSON.stringify({ error: { message: msg } });
const REQ = { apiKey: 'k', prompt: 'こんにちは' };

test('200 なら本文を返し、前後の空白を落とす', () => {
  const { G, calls } = load([{ code: 200, body: okBody('  こたえ  ') }]);
  assert.equal(G.call(REQ), 'こたえ');
  assert.equal(calls.length, 1);
});

test('API キーは URL ではなくヘッダで送る', () => {
  const { G, calls } = load([{ code: 200, body: okBody('a') }]);
  G.call(REQ);
  assert.doesNotMatch(calls[0].url, /key=/, 'URL にキーが載っている');
  assert.equal(calls[0].options.headers['x-goog-api-key'], 'k');
});

test('429 は再試行し、待ち時間が指数で伸びる', () => {
  const { G, calls, sleeps } = load([
    { code: 429, body: errBody('rate') },
    { code: 429, body: errBody('rate') },
    { code: 200, body: okBody('やっと成功') },
  ]);
  assert.equal(G.call(REQ), 'やっと成功');
  assert.equal(calls.length, 3);
  assert.deepEqual(sleeps, [1000, 2000]);
});

test('503 も再試行する', () => {
  const { G, calls } = load([
    { code: 503, body: '' },
    { code: 200, body: okBody('ok') },
  ]);
  assert.equal(G.call(REQ), 'ok');
  assert.equal(calls.length, 2);
});

test('再試行を使いきったら AI_BUSY を投げる', () => {
  const { G, calls } = load([
    { code: 429, body: errBody('rate') },
    { code: 429, body: errBody('rate') },
    { code: 429, body: errBody('rate') },
  ]);
  assert.throws(() => G.call(REQ), /AI_BUSY/);
  assert.equal(calls.length, 3, '3回で打ち切っていない');
});

test('400 は再試行しない（何度投げても同じ）', () => {
  const { G, calls, sleeps } = load([{ code: 400, body: errBody('bad prompt') }]);
  assert.throws(() => G.call(REQ), /AI_ERROR/);
  assert.equal(calls.length, 1, '無駄な再試行をしている');
  assert.deepEqual(sleeps, []);
});

test('403 はキーの問題だと分かる文言で伝える', () => {
  const { G } = load([{ code: 403, body: errBody('API key not valid') }]);
  assert.throws(() => G.call(REQ), /APIキー/);
});

test('キーの打ちまちがい（HTTP 400）も、キーの問題だと分かる文言で伝える', () => {
  // 2027-01-01 に、でたらめなキーで実際に呼んで返ってきたものの写し
  const body = JSON.stringify({ error: {
    code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT',
    details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }],
  } });
  const { G, calls } = load([{ code: 400, body }]);
  assert.throws(() => G.call(REQ), /APIキーが使えませんでした/);
  assert.equal(calls.length, 1, '無駄な再試行をしている');
  // ほかの 400 は、いままでどおり理由を添える
  const other = load([{ code: 400, body: errBody('Invalid JSON payload') }]);
  assert.throws(() => other.G.call(REQ), /依頼の形.*Invalid JSON payload/);
});

test('404 は待っても直らないと分かる文言で、すぐに伝える', () => {
  const { G, calls } = load([{ code: 404, body: errBody('models/gemini-2.0-flash is not found') }]);
  assert.throws(() => G.call(REQ), (e) => {
    assert.match(e.message, /モデルが見つかりません/);
    // まなびクエストが「別のモデルで呼び直すか」を決めるのに見ている
    assert.match(e.message, /HTTP 404/);
    assert.doesNotMatch(e.message, /しばらくしてから/);
    return true;
  });
  assert.equal(calls.length, 1, '無駄な再試行をしている');
});

test('モデルを渡さないときは、終わらない別名で呼ぶ', () => {
  // gemini-2.0-flash のような「版」を既定にすると、その版が終わった日に、
  // モデル名を渡していないアプリの AI が、だまって止まる（2026-06-01 に実際に起きた）。
  const { G, calls } = load([{ code: 200, body: okBody('a') }]);
  G.call(REQ);
  assert.match(calls[0].url, /\/models\/gemini-flash-latest:generateContent$/);
  assert.match(G.DEFAULTS.model, /-latest$/, '既定のモデルが、特定の版になっている');
});

test('temperature・topP・topK は送らない（これから出る版では HTTP 400 になる）', () => {
  const cfg = { temperature: 0.1, topP: 0.9, topK: 40, maxOutputTokens: 4096, responseMimeType: 'application/json' };
  const { G, calls } = load([
    { code: 200, body: okBody('a') },
    { code: 200, body: okBody('b') },
    { code: 200, body: okBody('c') },
  ]);
  const sent = (i) => JSON.parse((calls[i].options || calls[i].requests[0]).payload).generationConfig;
  const want = { maxOutputTokens: 4096, responseMimeType: 'application/json' };
  G.call({ ...REQ, generationConfig: cfg });
  assert.deepEqual(sent(0), want);
  // 組み立て済みの payload を渡す呼び方（週案エディタ）でも同じ
  G.callRaw({ apiKey: 'k', payload: { contents: [], generationConfig: cfg } });
  assert.deepEqual(sent(1), want);
  G.callAll([{ ...REQ, generationConfig: cfg }]);
  assert.deepEqual(sent(2), want);
  assert.equal(cfg.temperature, 0.1, '渡された設定そのものを書きかえている');
});

test('考えてから答えるモデルの返事も、答えだけを全部つないで読む', () => {
  const body = (parts) => JSON.stringify({ candidates: [{ content: { parts }, finishReason: 'STOP' }] });
  const { G } = load([
    { code: 200, body: body([{ text: '考えている中身', thought: true }, { text: 'こたえ' }]) },
    { code: 200, body: body([{ text: '{"a":', thoughtSignature: 'x' }, { text: '1}' }]) },
  ]);
  assert.equal(G.call(REQ), 'こたえ', '考えた中身を答えとして返している');
  assert.deepEqual(plain(G.callJson(REQ)), { a: 1 }, '2 つに分かれた答えの後ろを捨てている');
});

test('考えただけで答えが無いときは、成功にしない', () => {
  // maxOutputTokens が小さいと、考えているあいだに上限へ届き、答えが 1 文字も無いまま 200 で返る
  const { G } = load([
    { code: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'うーん', thought: true }] }, finishReason: 'MAX_TOKENS' }] }) },
    { code: 200, body: JSON.stringify({ candidates: [{ content: { role: 'model' }, finishReason: 'MAX_TOKENS' }] }) },
  ]);
  assert.throws(() => G.call(REQ), /AI_EMPTY/);
  assert.throws(() => G.call(REQ), /AI_EMPTY/);
});

test('200 でも本文が空なら成功にしない', () => {
  // 安全フィルタで止められると、200 のまま candidates が空で返る。
  // ここを成功として返すと、画面に空欄が保存されて原因を追えなくなる。
  const { G } = load([{ code: 200, body: JSON.stringify({ candidates: [] }) }]);
  assert.throws(() => G.call(REQ), /AI_EMPTY/);
});

test('APIキーが無ければ通信する前に止まる', () => {
  const { G, calls } = load([]);
  assert.throws(() => G.call({ prompt: 'x' }), /APIキー/);
  assert.equal(calls.length, 0, 'キー無しで通信してしまった');
});

test('callJson はコードフェンス付きでも読める', () => {
  const { G } = load([{ code: 200, body: okBody('```json\n{"a":1}\n```') }]);
  assert.deepEqual(plain(G.callJson(REQ)), { a: 1 });
});

test('callJson は前後に説明文があっても読める', () => {
  const { G } = load([{ code: 200, body: okBody('はい、こちらです。\n{"b":2}\nどうぞ。') }]);
  assert.deepEqual(plain(G.callJson(REQ)), { b: 2 });
});

test('parseJsonText は配列も読める', () => {
  const { G } = load([]);
  assert.deepEqual(plain(G.parseJsonText('```\n[1,2]\n```')), [1, 2]);
});

test('parseJsonText は「オブジェクトの並び」も、そのままの形で読む', () => {
  // { から } までを切りだすと「{…},{…}」になり、正しい答えなのに読めない。
  // 1 つだけのときは、並びではなく中身が返って、呼んだ側の数えかたが変わる。
  const { G } = load([]);
  const two = [{ quote: 'きのう', comment: 'いいですね' }, { quote: 'いた', comment: '「いった」' }];
  assert.deepEqual(plain(G.parseJsonText(JSON.stringify(two))), two);
  assert.deepEqual(plain(G.parseJsonText('```json\n' + JSON.stringify(two) + '\n```')), two);
  assert.deepEqual(plain(G.parseJsonText('はい、こちらです。' + JSON.stringify(two) + 'どうぞ。')), two);
  assert.deepEqual(plain(G.parseJsonText('[{"a":1}]')), [{ a: 1 }]);
  assert.deepEqual(plain(G.parseJsonText('[]')), []);
  // オブジェクトの中に並びがあるときは、外側のオブジェクト
  assert.deepEqual(plain(G.parseJsonText('{"units":[{"a":1},{"a":2}]}')), { units: [{ a: 1 }, { a: 2 }] });
  // 説明文の中の括弧に引っかからない
  assert.deepEqual(plain(G.parseJsonText('[1] のとおり答えます。{"b":2}')), { b: 2 });
});

test('parseJsonText は JSON でなければ日本語で断る', () => {
  const { G } = load([]);
  assert.throws(() => G.parseJsonText('ごめんなさい、わかりません'), /JSONとして読めません/);
  // 途中で切れた答えも、英語の "Unexpected token" のまま先生に見せない
  assert.throws(() => G.parseJsonText('{"a":1, "b":'), /JSONとして読めません/);
  assert.throws(() => G.parseJsonText('[{"a":1},{"a":'), /JSONとして読めません/);
});

test('callAll は件数と順序を保ち、例外を投げない', () => {
  const { G } = load([
    { code: 200, body: okBody('one') },
    { code: 400, body: errBody('bad') },
    { code: 200, body: okBody('three') },
  ]);
  const out = G.callAll([REQ, REQ, REQ], { chunkSize: 8 });
  assert.equal(out.length, 3);
  assert.deepEqual(plain(out).map((r) => r.ok), [true, false, true]);
  assert.deepEqual(plain(out).map((r) => r.text), ['one', '', 'three']);
  assert.match(out[1].error, /AI_ERROR/);
});

test('callAll は一時エラーのものだけ再試行する', () => {
  const { G, calls } = load([
    { code: 200, body: okBody('ok1') },
    { code: 503, body: '' },        // ← これだけ再試行される
    { code: 200, body: okBody('ok2-retry') },
  ]);
  const out = G.callAll([REQ, REQ], { chunkSize: 8 });
  assert.deepEqual(plain(out).map((r) => r.ok), [true, true]);
  assert.equal(out[1].text, 'ok2-retry');
  assert.equal(calls[1].batch, 1, '成功したぶんまで投げ直している');
});

test('callAll は chunkSize ごとに小分けする', () => {
  const { G, calls } = load(Array.from({ length: 5 }, () => ({ code: 200, body: okBody('x') })));
  G.callAll(Array.from({ length: 5 }, () => REQ), { chunkSize: 2 });
  assert.deepEqual(calls.map((c) => c.batch), [2, 2, 1]);
});

// ---------------- Retry-After（schoolplan_editor から取り込んだ作法）----------------

test('Retry-After があれば、こちらの決め打ちより優先する', () => {
  // サーバが「3秒待って」と言っているのに 1秒で投げ直すと、また弾かれるだけ。
  const { G, sleeps } = load([
    { code: 429, body: '', headers: { 'Retry-After': '3' } },
    { code: 200, body: okBody('ok') },
  ]);
  assert.equal(G.call(REQ), 'ok');
  assert.deepEqual(sleeps, [3000]);
});

test('Retry-After は小文字の綴りでも読む', () => {
  const { G, sleeps } = load([
    { code: 503, body: '', headers: { 'retry-after': '2' } },
    { code: 200, body: okBody('ok') },
  ]);
  G.call(REQ);
  assert.deepEqual(sleeps, [2000]);
});

test('Retry-After が長すぎるときは頭打ちにする', () => {
  // GAS の実行は6分で切られる。素直に120秒待つと処理ごと落ちて、待った意味が無くなる。
  const { G, sleeps } = load([
    { code: 429, body: '', headers: { 'Retry-After': '120' } },
    { code: 200, body: okBody('ok') },
  ]);
  G.call(REQ);
  assert.deepEqual(sleeps, [16000]);
});

test('Retry-After が数値でなければ指数バックオフに戻る', () => {
  const { G, sleeps } = load([
    { code: 429, body: '', headers: { 'Retry-After': 'Wed, 21 Oct 2026 07:28:00 GMT' } },
    { code: 200, body: okBody('ok') },
  ]);
  G.call(REQ);
  assert.deepEqual(sleeps, [1000]);
});

test('最後の失敗のあとは待たない（待っても投げ直さないため）', () => {
  const { G, sleeps } = load([
    { code: 429, body: '' },
    { code: 429, body: '' },
    { code: 429, body: '' },
  ]);
  assert.throws(() => G.call(REQ), /AI_BUSY/);
  assert.equal(sleeps.length, 2, '3回目の失敗のあとにも待っている');
});

// ---------------- callRaw（組み立て済み payload を渡す入口）----------------

test('callRaw は応答 JSON をそのまま返す', () => {
  const { G } = load([{ code: 200, body: okBody('なかみ') }]);
  const json = G.callRaw({ apiKey: 'k', payload: { contents: [] } });
  assert.equal(plain(json).candidates[0].content.parts[0].text, 'なかみ');
});

test('callRaw は渡した payload を、そのまま送る（外すのは temperature などだけ）', () => {
  const { G, calls } = load([{ code: 200, body: okBody('x') }, { code: 200, body: okBody('y') }]);
  const payload = {
    contents: [{ parts: [{ text: 'じぶんで組み立てた' }] }],
    safetySettings: [{ category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_ONLY_HIGH' }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: { type: 'ARRAY' } },
  };
  G.callRaw({ apiKey: 'k', payload: payload });
  assert.deepEqual(JSON.parse(calls[0].options.payload), payload);
  const withTemperature = { ...payload, generationConfig: { ...payload.generationConfig, temperature: 0.1 } };
  G.callRaw({ apiKey: 'k', payload: withTemperature });
  assert.deepEqual(JSON.parse(calls[1].options.payload), payload);
});

test('callRaw は url を指定できる（モデル名を自前で組む場合）', () => {
  const { G, calls } = load([{ code: 200, body: okBody('x') }]);
  G.callRaw({ apiKey: 'k', payload: {}, url: 'https://example.test/v1/models/foo:generateContent' });
  assert.equal(calls[0].url, 'https://example.test/v1/models/foo:generateContent');
});

test('callRaw は本文が空でも例外にしない（判断は呼び出し側に任せる）', () => {
  // call() は空を弾くが、callRaw は生の応答を扱いたい呼び出し向けなので素通しする。
  const { G } = load([{ code: 200, body: JSON.stringify({ candidates: [] }) }]);
  assert.deepEqual(plain(G.callRaw({ apiKey: 'k', payload: {} })), { candidates: [] });
});

test('callRaw も再試行する', () => {
  const { G, calls } = load([
    { code: 503, body: '' },
    { code: 200, body: okBody('ok') },
  ]);
  G.callRaw({ apiKey: 'k', payload: {} });
  assert.equal(calls.length, 2);
});

test('log を渡すと再試行の理由を書き出す', () => {
  const lines = [];
  const { G } = load([
    { code: 429, body: '' },
    { code: 200, body: okBody('ok') },
  ]);
  G.callRaw({ apiKey: 'k', payload: {}, log: (m) => lines.push(m), logLabel: '週案の生成' });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /週案の生成/);
  assert.match(lines[0], /429/);
});
