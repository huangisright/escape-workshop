// 轉譯次數、題目串聯的提醒，各組自己的完成度，分析包遮名：node --test tests/layers.test.js（介面截圖：SHOTS=資料夾）
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const H = require('./helpers');
const { buildHarness } = require('./harness');

function setup(names) {
  const env = H.load();
  env.gs.adminCreateGroups(env.admin, [{ name: '第一組' }, { name: '第二組' }]);
  const rooms = env.plain(env.gs.adminOverview(env.admin)).rooms;
  const jc = env.plain(env.gs.adminJoinCode(env.admin, 'new'));
  const studs = names.map((n, i) => {
    const me = env.plain(env.gs.studentJoin({ idToken: 'test:l' + i + '@gmail.com|' }, { name: n, school: '金城國中', joinCode: jc })).me;
    env.gs.adminAssignStudent(env.admin, me.code, rooms[0].id);
    return me;
  });
  const add = (s, over) => H.savePuzzle(env, s.code, env.plain(env.gs.newPuzzle(s.code)), H.fullPuzzle(over));
  const ws = (s) => env.plain(env.gs.getWorkspace((s || studs[0]).code));
  const warns = () => ws().roomChecks.filter((x) => x.level === 'warn').map((x) => x.msg).join('\n');
  return { env, rooms, studs, add, ws, warns };
}
const msgs = (p) => p.checks.filter((x) => x.level === 'warn').map((x) => x.msg).join('\n');

test('轉譯次數：超過 2 次、沒填會提醒，不是紅燈；設 0 不限制', () => {
  const { env, studs, add, warns } = setup(['王小美']);
  const ok = add(studs[0], { transforms: '2' });
  assert.doesNotMatch(msgs(ok), /轉譯/);
  const zero = add(studs[0], { transforms: '0' });
  assert.doesNotMatch(msgs(zero), /轉譯/, '0 次也算有填');
  const many = add(studs[0], { title: '摩斯', transforms: '3' });
  assert.match(msgs(many), /要轉譯 3 次，超過 2 次/);
  assert.equal(many.checks.filter((x) => x.level === 'err').length, 0);
  assert.match(warns(), /第 3 題「摩斯」要轉譯 3 次/);
  assert.match(msgs(add(studs[0], { transforms: '5' })), /5 次以上/);
  assert.match(msgs(env.plain(env.gs.newPuzzle(studs[0].code))), /還沒填轉譯次數/);
  env.gs.adminSaveSettings(env.admin, { maxTransforms: 0 });
  assert.doesNotMatch(warns(), /轉譯/);
});

test('舊題目沒有轉譯欄位：不會突然多出提醒', () => {
  const { env } = setup(['王小美']);
  const s = env.plain(env.gs.adminOverview(env.admin)).settings;
  const old = H.fullPuzzle(); delete old.transforms;
  assert.doesNotMatch(env.plain(env.gs.checkPuzzle_(old, s, 'group', false)).map((x) => x.msg).join(), /轉譯/);
});

test('串聯：2 題可以，3 題提醒一次；依賴的題目移走、順序顛倒、互相依賴都提醒；不擋送審', () => {
  const { env, rooms, studs, add, ws, warns } = setup(['王小美']);
  const me = studs[0];
  const a = add(me, { title: 'A' });
  const b = add(me, { title: 'B', needs: a.id });
  assert.doesNotMatch(warns(), /串聯/);
  let c = add(me, { title: 'C', needs: b.id });
  assert.match(warns(), /有 3 題依序串聯（第 1 題 → 第 2 題 → 第 3 題），超過 2 題/);
  assert.equal(warns().match(/依序串聯/g).length, 1);

  // 兩題都接在 A 後面：最長還是 2
  c = H.savePuzzle(env, me.code, c, H.fullPuzzle({ title: 'C', needs: a.id }));
  assert.doesNotMatch(warns(), /串聯/);

  // 一題接一題時，要先解的題目不能排在後面
  const room = ws().room;
  env.gs.saveRoom(me.code, { id: room.id, rev: room.rev || 0, mode: 'linear' });
  env.gs.movePuzzle(me.code, b.id, -1);
  assert.match(warns(), /第 1 題要先解出第 2 題，但它排在後面/);
  env.gs.movePuzzle(me.code, b.id, 1);

  // 互相依賴
  const a2 = H.savePuzzle(env, me.code, a, H.fullPuzzle({ title: 'A', needs: b.id }));
  assert.match(warns(), /第 1 題、第 2 題互相要求對方先解出/);
  assert.equal(warns().match(/互相要求/g).length, 1);
  H.savePuzzle(env, me.code, a2, H.fullPuzzle({ title: 'A', needs: '' }));

  env.gs.adminParkPuzzle(env.admin, a.id, true);
  assert.match(warns(), /要先解出的那一題已經不在這間密室裡/);
  env.gs.adminParkPuzzle(env.admin, a.id, false);

  // 補好密室資訊後，有提醒照樣能送審
  H.savePuzzle(env, me.code, c, H.fullPuzzle({ title: 'C', needs: b.id, transforms: '4' }));
  H.fillRoomPages(env, me.code, room.id);
  const r = ws().room;
  env.gs.saveRoom(me.code, { id: r.id, rev: r.rev, title: '密室', mindmap: { url: 'https://example.com/m.png' } });
  assert.match(warns(), /依序串聯/);
  assert.equal(env.plain(env.gs.submitRoom(me.code)).ok, true);

  // 玩家拿到的資料不含這兩個設計欄位
  env.gs.adminRoomAction(env.admin, rooms[0].id, 'approve');
  const pub = env.plain(env.gs.adminRoomAction(env.admin, rooms[0].id, 'publish'));
  const { st } = H.startPlay(env, pub.playCode);
  assert.doesNotMatch(JSON.stringify(st), /"needs"|"transforms"/);
});

test('完成度：學生只拿到自己這一組的，數字和管理頁一致；暫時移出的題目不算', () => {
  const { env, rooms, studs, add, ws } = setup(['王小美', '李大寶']);
  add(studs[0], {});
  const b = add(studs[1], { answer: '' });
  const adminSide = () => env.plain(env.gs.adminOverview(env.admin)).rooms.filter((r) => r.id === rooms[0].id)[0].progress;
  assert.deepEqual(ws().progress, adminSide());
  assert.deepEqual(ws(studs[1]).progress, adminSide(), '組員也看得到');
  assert.deepEqual(ws().progress.puzzles[1].missing, ['答案']);
  assert.doesNotMatch(JSON.stringify(ws()), /第二組/);
  env.gs.adminParkPuzzle(env.admin, b.id, true);
  assert.equal(ws().progress.puzzles.length, 1);
  assert.deepEqual(ws().progress, adminSide());
});

test('分析包：答案剛好是某個人的名字時不遮；別題和設計者名字照樣遮', () => {
  const env = H.load();
  const { room } = H.publishedTeacherRoom(env, [
    { answer: '安平古堡', blocks: [{ type: 'text', text: '安平在哪裡？問問大寶' }] },
    { answer: 'ONE', blocks: [{ type: 'text', text: '安平和林老師出的題' }] }
  ]);
  const jc = env.plain(env.gs.adminJoinCode(env.admin, 'new'));
  ['安平', '大寶'].forEach((n, i) => env.gs.studentJoin({ idToken: 'test:m' + i + '@gmail.com|' }, { name: n, school: '金城國中', joinCode: jc }));
  const { id } = H.startPlay(env, room.playCode, '一隊');
  env.gs.playAnswer(id, '安平');
  const p = env.plain(env.gs.adminAnalysisPack(env.admin, room.id)).pack.puzzles;
  assert.equal(p[0].answer, '安平古堡');
  assert.equal(p[0].wrongPatterns[0].answer, '安平');
  assert.deepEqual(p[0].content, ['安平在哪裡？問問〔同學〕']);
  assert.deepEqual(p[1].content, ['〔同學〕和〔設計者1〕出的題']);
});

// ---------- 介面 ----------
let chromium;
for (const m of ['playwright', '/opt/node-tools/node_modules/playwright', '/opt/npm-tools/node_modules/playwright']) {
  if (!chromium) try { ({ chromium } = require(m)); } catch (e) { /* 換下一個 */ }
}
const URL = 'http://harness.local/';
const SHOTS = process.env.SHOTS || '';
for (const vp of [{ width: 1280, height: 900, n: 'desktop' }, { width: 390, height: 844, n: 'phone' }]) {
  test('介面：完成度卡片 → 填轉譯與串聯 → 送審前列出提醒（' + vp.n + '）', { skip: !chromium && '沒有 Playwright' }, async () => {
    const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
    try {
      const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const html = buildHarness();
      await page.route('**/*', (r) => r.request().url().startsWith(URL) ? r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }) : r.abort());
      await page.goto(URL);
      const noScroll = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, '不應左右捲動');
      const shot = async (n) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, n + '-' + vp.n + '.png'), fullPage: true }); };
      await page.evaluate(() => {
        GAS('setup')();
        const A = GAS('adminCode_')();
        PropertiesService.getScriptProperties().setProperty('JOIN_CODE', 'K7QM');
        GAS('adminCreateGroups')(A, [{ name: '海平面小隊' }, { name: '別的組' }]);
        const room = GAS('adminOverview')(A).rooms[0];
        const me = ['王小美', '李大寶', '陳小花'].map((n, i) => {
          const m = GAS('studentJoin')({ idToken: 'test:u' + i + '@gmail.com|' }, { name: n, school: '金城國中', joinCode: 'K7QM' }).me;
          GAS('adminAssignStudent')(A, m.code, room.id);
          return m;
        });
        const full = (o) => Object.assign({ kind: 'digital', estMinutes: 5, transforms: '1', steps: [{ get: '地圖', act: '找年份', result: '年份' }],
          blocks: [{ type: 'text', text: '看圖' }], answer: 'X', hints: [{ text: '看左上角' }], themeLink: '海平面' }, o);
        const add = (m, o) => { const p = GAS('newPuzzle')(m.code); GAS('savePuzzle')(m.code, Object.assign({ id: p.id, rev: p.rev }, full(o))); return p.id; };
        const a = add(me[0], { title: '潮汐表' });
        add(me[1], { title: '冰芯', needs: a, answer: '', hints: [] });
        add(me[0], { title: '燈塔' });
        S.code = me[0].code; S.me = GAS('login')(me[0].code);
        return showGroupHome();
      });
      await page.waitForSelector('#ownProgress');
      const card = await page.textContent('#ownProgress');
      assert.match(card, /我們這組的完成度/);
      assert.match(card, /李大寶缺答案、提示/);
      assert.match(card, /陳小花還沒出題/);
      assert.doesNotMatch(await page.textContent('body'), /別的組/);
      await noScroll(); await shot('own');

      await page.click('text=燈塔');
      await page.selectOption('#fTransforms', '3');
      await page.selectOption('#fNeeds', { label: '第 2 題　冰芯' });
      await page.waitForFunction(() => /要轉譯 3 次/.test(document.getElementById('pchecks').textContent), null, { timeout: 15000 });
      await noScroll(); await shot('card');
      await page.click('[data-act="backPuzzle"]');
      await page.waitForFunction(() => /有 3 題依序串聯/.test(document.body.textContent), null, { timeout: 15000 });

      // 還有紅燈時按鈕鎖住；這裡只看確認視窗會不會列出提醒
      await page.evaluate(() => { ACTS_submit = document.querySelector('[data-act="submitRoom"]'); ACTS_submit.disabled = false; ACTS_submit.click(); });
      const dlg = await page.textContent('#modal');
      assert.match(dlg, /項提醒，建議先看過再送審/);
      assert.match(dlg, /有 3 題依序串聯/);
      await noScroll();
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'submit-' + vp.n + '.png') });
      await page.click('#cfNo');

      // 後端還沒更新時：卡片與欄位都不出現，頁面照常
      await page.evaluate(() => { delete S.ws.progress; delete S.me.settings.maxTransforms; renderWorkspace(); });
      assert.equal(await page.locator('#ownProgress').count(), 0);
      await page.click('text=燈塔');
      assert.equal(await page.locator('#fTransforms').count(), 0);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });
}
