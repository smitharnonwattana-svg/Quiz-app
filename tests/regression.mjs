// ═══════════════════════════════════════════════════════════════════════════
// Quiz-app regression suite — รวม checks จากการแก้บั๊ก v47.93 → v48.10
// รันผ่าน tests/run.sh (start static server → รันไฟล์นี้ → kill server)
// ทุก section เปิด browser context ใหม่ + seed ข้อมูลเอง — ไม่แตะ Firebase จริง
// (FirebaseSync ถูก stub ต่อ section, Store._cache seed ตรงๆ, _cloudLoaded บังคับ)
// ═══════════════════════════════════════════════════════════════════════════

import fs from 'node:fs';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:8901';

// playwright: ลอง resolve ปกติก่อน แล้วค่อย fallback ไป path ของ sandbox
let chromium;
try { ({ chromium } = await import('playwright')); }
catch { ({ chromium } = await import('/opt/node22/lib/node_modules/playwright/index.mjs')); }

const CHROMIUM_PATH = '/opt/pw-browsers/chromium';
const launchOpts = { headless: true };
if (fs.existsSync(CHROMIUM_PATH)) launchOpts.executablePath = CHROMIUM_PATH;

const results = [];
let currentSection = '';
function check(name, cond, detail = '') {
  const full = `[${currentSection}] ${name}`;
  results.push({ name: full, pass: !!cond, detail });
  console.log((cond ? 'PASS' : 'FAIL') + ' | ' + full + (cond ? '' : (detail ? ' — ' + detail : '')));
}

const browser = await chromium.launch(launchOpts);

// เปิดหน้าใหม่ + seed session/ข้อมูลพื้นฐาน — ทุก section เริ่มจาก state สะอาด
// file: หน้าที่จะเปิด — ใช้ 'index_preview.html' กับฟีเจอร์ที่ยังอยู่ใน preview เท่านั้น
async function newSeededPage({ role = 'teacher', name = 'Admin', cache, viewport, file = 'index.html' }) {
  const ctx = await browser.newContext(viewport ? { viewport } : {});
  const page = await ctx.newPage();
  page.on('dialog', d => d.accept());
  await page.goto(BASE + '/' + file, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1800); // ให้ Firebase SDK ล้มเหลวเงียบๆ (ถูก proxy บล็อก) ก่อน seed
  await page.evaluate(({ role, name, cache }) => {
    sessionStorage.setItem('appSession', JSON.stringify({ role, name, ts: Date.now() }));
    Store._cloudLoaded = true;
    Store._cache = cache;
  }, { role, name, cache });
  return { ctx, page };
}

const mkExam = (id, title, subject, extra = {}) => ({
  id, title, subject, questionCount: 1, published: true, order: 1,
  durationSeconds: 600, examType: 'mc', ...extra,
});
const mkQ = () => [{ id: 'q1', no: 1, number: 1, correct: 'A', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } }];
const baseCache = (over = {}) => ({
  exams: [], questions: {}, attempts: [], members: [], assignments: [],
  benchmarks: [], subjectTopics: {}, subjectSubTopics: {}, gamification: {}, examFolders: [], ...over,
});

// ─────────────────────────────────────────────────────────────────
// Section A: Editor persistence (v47.94 fix — list copy ต้อง sync กลับ store)
// ─────────────────────────────────────────────────────────────────
currentSection = 'editor';
{
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('eA1', 'คณิต A1', 'คณิตศาสตร์', { questionCount: 3 })],
      questions: { eA1: [
        { id: 'q1', no: 1, number: 1, correct: 'A', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
        { id: 'q2', no: 2, number: 2, correct: 'B', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
        { id: 'q3', no: 3, number: 3, correct: 'C', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
      ] },
      subjectTopics: { 'คณิตศาสตร์': ['เรขาคณิต'] },
    }),
  });
  await page.evaluate(() => navigate('admin_editor', { id: 'eA1' }));
  await page.waitForTimeout(500);
  const quickTag = await page.evaluate(() => {
    window._quickTagSelected = null;
    const chip = document.querySelector('[data-qtag-chip]');
    if (!chip) return { hasChip: false };
    chip.click();
    const rangeInput = document.getElementById('editorQuickTagRange');
    if (rangeInput) rangeInput.value = '1';
    document.getElementById('editorQuickTagApply')?.click();
    const q1 = (Store.load().questions.eA1 || []).find(q => q.no === 1);
    return { hasChip: true, tags: q1 && q1.tags };
  });
  check('quick-tag persists to s.questions', quickTag.hasChip && Array.isArray(quickTag.tags) && quickTag.tags.includes('เรขาคณิต'), JSON.stringify(quickTag));

  const qcount = await page.evaluate(() => {
    const el = document.getElementById('editorQCount');
    if (!el) return { ok: false };
    el.value = '5';
    document.getElementById('editorQCountBtn').click();
    const qs = Store.load().questions.eA1 || [];
    return { ok: true, len: qs.length, q4Correct: qs.find(q => q.no === 4)?.correct };
  });
  check('applyQCount persists new count to store', qcount.ok && qcount.len === 5, JSON.stringify(qcount));
  check('applyQCount: newly-added question has NO default answer key selected (v48.10)', qcount.q4Correct === '', JSON.stringify(qcount));

  // v48.10: สลับคอลัมน์ตาราง เฉลย เป็น หน้า > ข้อ > เฉลย + เฉลยข้อใหม่ต้องไม่มีปุ่มไหน active
  const tableLayout = await page.evaluate(() => {
    const headers = [...document.querySelectorAll('#page-admin_editor table thead th')].map(th => th.textContent.trim());
    const firstRow = document.querySelector('#editorTbody tr');
    const q4Row = [...document.querySelectorAll('#editorTbody tr')][3];
    const anySelectedInQ4 = !!q4Row?.querySelector('.correctBtn.selected');
    return { headers, hasPageInputFirst: !!firstRow?.children[0]?.querySelector('input[data-field="page"]'), anySelectedInQ4 };
  });
  check('editor table columns reordered to หน้า, ข้อ, เฉลย (v48.10)',
    tableLayout.headers[0] === 'หน้า' && tableLayout.headers[1] === 'ข้อ' && tableLayout.headers[2] === 'เฉลย' && tableLayout.hasPageInputFirst,
    JSON.stringify(tableLayout));
  check('editor: newly-created question shows NO ก/ข/ค/ง button highlighted by default (v48.10)',
    tableLayout.anySelectedInQ4 === false, JSON.stringify(tableLayout));

  const tmplErr = await page.evaluate(() => {
    let err = null;
    const orig = console.error;
    try { document.getElementById('editorDownloadTemplate')?.click(); } catch (e) { err = String(e); }
    console.error = orig;
    return err;
  });
  check('template download button does not throw (v47.94 exam-undefined fix)', tmplErr === null, String(tmplErr));

  // v48.7: เปลี่ยนประเภทข้อสอบ (mc -> fillblank-num) จากหน้า editor ได้ — เดิมแก้ไม่ได้เลย
  // หลังสร้าง ต้องไปแก้ที่ admin_new เท่านั้น
  const beforeType = await page.evaluate(() => document.querySelector('#editorExamTypeBtns [data-val="fillblank-num"]')?.classList.contains('active'));
  await page.evaluate(() => document.querySelector('#editorExamTypeBtns [data-val="fillblank-num"]').click());
  await page.waitForTimeout(600); // navigate() re-init หน้าทั้งหมด
  const afterType = await page.evaluate(() => {
    const s = Store.load();
    return {
      examType: s.exams.find(e => e.id === 'eA1')?.examType,
      q1Correct: (s.questions.eA1 || []).find(q => q.no === 1)?.correct,
      hasNumericInput: !!document.querySelector('input[data-field="correctNum"]'),
      activeBtn: document.querySelector('#editorExamTypeBtns .examTypeBtn.active')?.dataset.val,
    };
  });
  check('editor: toggling exam type to fillblank-num updates exam.examType + clears old correct answers + re-renders numeric input',
    beforeType === false && afterType.examType === 'fillblank-num' && (afterType.q1Correct === '' || afterType.q1Correct == null) && afterType.hasNumericInput && afterType.activeBtn === 'fillblank-num',
    JSON.stringify({ beforeType, afterType }));
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section B: Admin — reorder ในวิชาที่กรอง + member save คง lineNotify (v47.94)
// ─────────────────────────────────────────────────────────────────
currentSection = 'admin';
{
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [
        mkExam('eA1', 'คณิต A1', 'คณิตศาสตร์', { order: 1 }),
        mkExam('eA2', 'คณิต A2', 'คณิตศาสตร์', { order: 2 }),
        mkExam('eB1', 'ไทย B1', 'ภาษาไทย', { order: 3 }),
      ],
      questions: { eA1: mkQ(), eA2: mkQ(), eB1: mkQ() },
      members: [{ pin: '111111', name: 'เด็กทดสอบ', lineNotify: false }],
    }),
  });
  await page.evaluate(() => navigate('admin_exams', {}));
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const sel = document.getElementById('adminSubjFilter');
    sel.value = 'คณิตศาสตร์';
    sel.dispatchEvent(new Event('change'));
  });
  await page.waitForTimeout(300);
  await page.evaluate(() => document.querySelector('[data-move="up"][data-id="eA2"]')?.click());
  await page.waitForTimeout(300);
  const orders = await page.evaluate(() => {
    const s = Store.load();
    const by = id => s.exams.find(e => e.id === id);
    return { a1: by('eA1').order, a2: by('eA2').order, b1: by('eB1').order };
  });
  check('reorder swaps within filtered subject only (eB1 untouched)', orders.b1 === 3 && orders.a2 < orders.a1, JSON.stringify(orders));

  await page.evaluate(() => navigate('admin_members', {}));
  await page.waitForTimeout(400);
  await page.fill('#mname_0', 'เด็กทดสอบ2');
  await page.fill('#mpin_0', '222222');
  await page.click('[data-save="0"]');
  await page.waitForTimeout(300);
  const member = await page.evaluate(() => Store.load().members[0]);
  check('member save preserves lineNotify:false + applies name/pin', member.lineNotify === false && member.name === 'เด็กทดสอบ2' && member.pin === '222222', JSON.stringify(member));
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section C: Gamification delta-tracking (v47.94 — เลิก lock ทั้งวันหลัง submit แรก)
// ─────────────────────────────────────────────────────────────────
currentSection = 'gamification';
{
  const { ctx, page } = await newSeededPage({ cache: baseCache() });
  const r = await page.evaluate(() => {
    Store._cache.gamification = {};
    window.calculateActivity = () => ({ focusSetCount: 1, nonFocusSetCount: 0, resolvedToday: 0 });
    window.calculateScore = () => ({ hasScoreToday: false });
    const r1 = processGamificationAfterSubmit('เด็กเดลต้า');
    window.calculateActivity = () => ({ focusSetCount: 2, nonFocusSetCount: 0, resolvedToday: 0 });
    const r2 = processGamificationAfterSubmit('เด็กเดลต้า');
    const rec = Store.load().gamification['เด็กเดลต้า'];
    return { p1: r1.pointsAwarded, p2: r2.pointsAwarded, total: rec.points, today: rec.pointsAwardedToday };
  });
  check('first submit awards 10, second same-day awards DELTA 10 (not 0), total 20', r.p1 === 10 && r.p2 === 10 && r.total === 20 && r.today === 20, JSON.stringify(r));
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section C2: pointLog — ประวัติ point รายรายการ (admin_rewards) v48.44
// ─────────────────────────────────────────────────────────────────
currentSection = 'pointLog';
{
  const { ctx, page } = await newSeededPage({ cache: baseCache() });
  const r = await page.evaluate(() => {
    Store._cache.gamification = {};
    window.calculateActivity = () => ({ focusSetCount: 1, nonFocusSetCount: 0, resolvedToday: 0 });
    window.calculateScore = () => ({ hasScoreToday: false });
    const r1 = processGamificationAfterSubmit('เด็กล็อก', { source: 'exam', examTitle: 'ชุด A' });
    window.calculateActivity = () => ({ focusSetCount: 2, nonFocusSetCount: 0, resolvedToday: 0 });
    const r2 = processGamificationAfterSubmit('เด็กล็อก', { source: 'weakness_practice', examTitle: 'ชุด B' });
    const rec = Store.load().gamification['เด็กล็อก'];
    return { p1: r1.pointsAwarded, p2: r2.pointsAwarded, total: rec.points, log: rec.pointLog };
  });
  check('points ยังคำนวณเหมือนเดิมทุกประการ (submit1 +10, submit2 delta +10, total 20) — สูตรคำนวณไม่ถูกแตะ',
    r.p1 === 10 && r.p2 === 10 && r.total === 20, JSON.stringify({ p1: r.p1, p2: r.p2, total: r.total }));
  check('pointLog มี 1 รายการต่อ 1 submit (2 submit → 2 รายการ)', r.log.length === 2, JSON.stringify(r.log));
  check('submit จากส่งข้อสอบจริง → reason "ทำข้อสอบ: <ชื่อชุด>"',
    r.log[0] && r.log[0].reason === 'ทำข้อสอบ: ชุด A' && r.log[0].amount === 10, JSON.stringify(r.log[0]));
  check('submit จากแบบฝึกแก้จุดอ่อน → reason "แก้จุดอ่อน: <ชื่อชุด>"',
    r.log[1] && r.log[1].reason === 'แก้จุดอ่อน: ชุด B' && r.log[1].amount === 10, JSON.stringify(r.log[1]));

  const r3 = await page.evaluate(() => {
    Store._cache.gamification = {};
    awardPoints('เด็กเควส', 15, 'daily_quest');
    awardPoints('เด็กเควส', 5, 'bonus_quest_easy');
    awardPoints('เด็กเควส', 3, 'unknown_reason_xyz');
    const rec = Store.load().gamification['เด็กเควส'];
    return { total: rec.points, log: rec.pointLog };
  });
  check('awardPoints: total ถูกต้องและ reason แปลไทยตาม map', r3.total === 23 &&
    r3.log[0].reason === 'ภารกิจหลักประจำวัน' && r3.log[1].reason === 'ภารกิจเสริม (ง่าย)',
    JSON.stringify(r3));
  check('awardPoints: reason ที่ไม่รู้จัก fallback เป็น raw string', r3.log[2].reason === 'unknown_reason_xyz', r3.log[2].reason);

  const r4 = await page.evaluate(() => {
    Store._cache.gamification = {};
    const cur = _getGamificationUser('เด็กแคป');
    const seeded = [];
    for (let i = 0; i < 250; i++) seeded.push({ ts: i, date: '2026-01-01', amount: 1, reason: 'seed' + i });
    _saveGamificationUser('เด็กแคป', { ...cur, pointLog: seeded });
    awardPoints('เด็กแคป', 1, 'admin_test');
    const rec = _getGamificationUser('เด็กแคป');
    return { len: rec.pointLog.length, first: rec.pointLog[0].reason, last: rec.pointLog[rec.pointLog.length - 1].reason };
  });
  check('pointLog cap ที่ 200 รายการ (ring buffer เหมือน _takeDiag)', r4.len === 200, 'len=' + r4.len);
  check('cap ตัดรายการเก่าสุดออกก่อน (ไม่ใช่รายการใหม่)', r4.first !== 'seed0' && r4.last === 'แอดมินเพิ่มให้ (ทดสอบ)', JSON.stringify(r4));

  const r5 = await page.evaluate(() => {
    Store._cache.gamification = {
      'เด็กเก่าก่อนมีฟีเจอร์': { points: 50, pointsAwardedToday: 0, lastPointDate: '', stamps: 0, lastStampDate: '', claimedTiers: [], pendingTiers: [], bonusQuests: [], dailyQuest: null, questSalt: 0 },
    };
    let err = null, rec = null;
    try { rec = _getGamificationUser('เด็กเก่าก่อนมีฟีเจอร์'); } catch (e) { err = e.message; }
    return { err, pointLog: rec && rec.pointLog, points: rec && rec.points };
  });
  check('legacy record (ไม่มี pointLog field) อ่านได้ไม่ error, fallback เป็น []',
    r5.err === null && Array.isArray(r5.pointLog) && r5.pointLog.length === 0 && r5.points === 50, JSON.stringify(r5));

  const html = await page.evaluate(() => {
    Store._cache.gamification = {};
    awardPoints('เด็กยูไอ', 10, 'daily_quest');
    window.calculateActivity = () => ({ focusSetCount: 1, nonFocusSetCount: 0, resolvedToday: 0 });
    window.calculateScore = () => ({ hasScoreToday: false });
    processGamificationAfterSubmit('เด็กยูไอ', { source: 'exam', examTitle: 'ชุด UI' });
    const host = document.createElement('div');
    document.body.appendChild(host);
    renderRewardsFor('เด็กยูไอ', { host, adminTools: true });
    return host.innerHTML;
  });
  check('หน้า admin_rewards แสดง panel "ประวัติ Point" พร้อมรายการที่ถูกต้อง',
    html.includes('ประวัติ Point') && html.includes('ภารกิจหลักประจำวัน') && html.includes('ทำข้อสอบ: ชุด UI'));

  // v48.45 — admin_rewards redesign: แถบไล่สี .rewards-trophy ต้องติดแม้ render นอก
  // #page-rewards (เช่นตอนแสดงในหน้า admin) — ก่อนหน้านี้ CSS ล็อก scope ไว้เฉพาะ
  // #page-rewards ทำให้แถบสีหายไปเงียบๆ ตอน render ในหน้า admin (string-based check
  // แบบข้างบนจับบั๊กนี้ไม่ได้เลยเพราะไม่ได้เช็ค CSS เอง จึงต้องเช็ค computed style ตรงๆ)
  // NOTE (v48.57p, งาน HIG redesign rewards/admin_rewards): check นี้จะถูกเปลี่ยนเป็น
  // เช็ค .reward-node.reached background-color ทึบแทน — แต่ต้องรอ port เข้า production
  // index.html ก่อน (regression.mjs รันกับ production เท่านั้น ตอนนี้ preview ยังไม่ port)
  // ไม่งั้น suite จะพังเพราะ production ยังไม่มีคลาสใหม่พวกนี้
  const stripe = await page.evaluate(() => {
    Store._cache.gamification = {};
    awardPoints('เด็กสไตรป์', 10, 'admin_test');
    const host = document.createElement('div');
    document.body.appendChild(host);
    renderRewardsFor('เด็กสไตรป์', { host, adminTools: true });
    const el = host.querySelector('.rewards-trophy');
    const bg = el ? getComputedStyle(el, '::before').backgroundImage : null;
    return { found: !!el, bg };
  });
  check('.rewards-trophy ที่ render นอก #page-rewards (เช่นในหน้า admin) ยังมีแถบไล่สี::before ติดอยู่',
    stripe.found && typeof stripe.bg === 'string' && stripe.bg.includes('gradient'), JSON.stringify(stripe));
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section D: Resume — เตือนทับ (คนละชุด + ชุดเดิมคนละโหมด v47.95), clamp index
// ─────────────────────────────────────────────────────────────────
currentSection = 'resume';
{
  const cache = baseCache({
    exams: [mkExam('eX', 'คณิต X', 'คณิตศาสตร์'), mkExam('eY', 'ไทย Y', 'ภาษาไทย')],
    questions: { eX: mkQ(), eY: mkQ() },
  });
  const { ctx, page } = await newSeededPage({ cache });

  // คนละชุด → เตือน + decline คง resume ไว้
  const diffExam = await page.evaluate(() => {
    localStorage.setItem('nanont:takeResume:ครู', JSON.stringify({
      examId: 'eX', takerName: 'ครู', startedAt: Date.now() - 5000, currentIndex: 0,
      answers: {}, unsure: {}, qElapsedMs: {}, answerChanges: {}, visitOrder: [], practiceMode: false,
    }));
    let msg = null;
    const orig = window.confirm;
    window.confirm = (m) => { msg = m; return false; };
    navigate('take', { id: 'eY', takerName: 'ครู' });
    window.confirm = orig;
    return { msg, kept: !!localStorage.getItem('nanont:takeResume:ครู'), page: window._currentPage };
  });
  check('starting DIFFERENT exam warns with old title; decline keeps resume', !!diffExam.msg && diffExam.msg.includes('คณิต X') && diffExam.kept && diffExam.page === 'exams', JSON.stringify(diffExam).slice(0, 150));

  // ชุดเดิมคนละโหมด → เตือนพร้อมป้ายโหมด (v47.95 gap fix)
  const modeMismatch = await page.evaluate(() => {
    let msg = null;
    const orig = window.confirm;
    window.confirm = (m) => { msg = m; return false; };
    navigate('take', { id: 'eX', takerName: 'ครู', practice: true });
    window.confirm = orig;
    return { msg, kept: !!localStorage.getItem('nanont:takeResume:ครู') };
  });
  check('starting SAME exam in other mode warns with mode label', !!modeMismatch.msg && modeMismatch.msg.includes('จับเวลา') && modeMismatch.kept, JSON.stringify(modeMismatch).slice(0, 150));

  // clamp currentIndex เกินจำนวนข้อ (v47.94)
  const clamp = await page.evaluate(async () => {
    localStorage.setItem('nanont:takeResume:ครู', JSON.stringify({
      examId: 'eX', takerName: 'ครู', startedAt: Date.now() - 5000, currentIndex: 9,
      answers: {}, unsure: {}, qElapsedMs: {}, answerChanges: {}, visitOrder: [], practiceMode: false,
    }));
    navigate('take', { id: 'eX', takerName: 'ครู' });
    await new Promise(r => setTimeout(r, 700));
    document.querySelectorAll('button').forEach(b => { if (b.textContent.includes('ทำต่อ')) b.click(); });
    await new Promise(r => setTimeout(r, 500));
    return document.getElementById('takeQNo')?.textContent || null;
  });
  check('resume with out-of-range currentIndex clamps (page renders a question)', !!clamp, 'takeQNo=' + clamp);

  // v48.8: submit() ต้องหัก pauseOffset (เวลาที่ออกจากแอปไป) ออกจาก usedSeconds ด้วย —
  // เดิมคำนวณจากนาฬิกาโลกจริงตรงๆ ทำให้ฝึกซ้อมที่ทำค้างข้ามวันแล้วกลับมาทำต่อ ได้ usedSeconds
  // รวมเวลาที่ปิดแอปไปด้วย (บั๊กจริงที่เจอ: "เวลาที่ใช้ 1440:00 นาที" ทั้งที่ทำจริงไม่กี่นาที)
  const pauseTiming = await page.evaluate(async () => {
    const now = Date.now();
    const startedAt = now - 7200 * 1000; // เริ่มทำเมื่อ 2 ชม.ที่แล้ว
    const pausedAt = now - 7000 * 1000;  // active จริง 200 วิ ก่อน save ครั้งสุดท้ายแล้วปิดแอปไป
    localStorage.setItem('nanont:takeResume:ครู', JSON.stringify({
      examId: 'eX', takerName: 'ครู', startedAt, pausedAt, pauseOffset: 0, currentIndex: 0,
      answers: {}, unsure: {}, qElapsedMs: {}, answerChanges: {}, visitOrder: [],
      practiceMode: true, attemptId: 'att_pausetest',
    }));
    navigate('take', { id: 'eX', takerName: 'ครู', practice: true });
    await new Promise(r => setTimeout(r, 500));
    document.querySelectorAll('button').forEach(b => { if (b.textContent.includes('ทำต่อ')) b.click(); });
    await new Promise(r => setTimeout(r, 300));
    document.getElementById('takeSubmitBtn')?.click();
    await new Promise(r => setTimeout(r, 500));
    const att = (Store.load().attempts || []).find(a => a.id === 'att_pausetest');
    return { usedSeconds: att ? att.usedSeconds : null };
  });
  check('practice-mode submit excludes away-time (pauseOffset) from usedSeconds, not raw wall-clock since start',
    pauseTiming.usedSeconds !== null && pauseTiming.usedSeconds >= 150 && pauseTiming.usedSeconds < 400,
    JSON.stringify(pauseTiming));
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section E: Backup/restore (v47.96) — จาก verify_v4796
// สำคัญสุด: restore ต้อง bypass merge (ข้อมูลเก่าทับทั้งก้อน ไม่ปน)
// reload หลัง restore เป็น native (stub ไม่ได้) → section นี้ปิด page ทันทีหลัง assert
// ─────────────────────────────────────────────────────────────────
currentSection = 'backup';
{
  const cacheA = baseCache({
    exams: [mkExam('eA1', 'ชุด A1', 'คณิตศาสตร์'), mkExam('eA2', 'ชุด A2', 'คณิตศาสตร์'), mkExam('eA3', 'ชุด A3', 'ภาษาไทย')],
    questions: { eA1: mkQ(), eA2: mkQ(), eA3: mkQ() },
    attempts: [
      { id: 'attA1', examId: 'eA1', takerName: 'x', score: 1, total: 1 },
      { id: 'attA2', examId: 'eA2', takerName: 'y', score: 1, total: 1 },
    ],
    members: [{ pin: '111111', name: 'เด็กA' }],
  });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  page.on('dialog', d => { d.type() === 'prompt' ? d.accept('ทดสอบ backup') : d.accept(); });
  await page.goto(BASE + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1800);
  await page.evaluate((cache) => {
    sessionStorage.setItem('appSession', JSON.stringify({ role: 'teacher', name: 'Admin', ts: Date.now() }));
    Store._cloudLoaded = true;
    Store._cache = cache;
    window._fakeBackups = {}; window._saveDocCalls = []; let seq = 0;
    FirebaseSync.saveManualBackup = async (data, label) => {
      const ts = Date.now() + (seq++); const id = 'fake_manual_' + ts;
      window._fakeBackups[id] = { id, type: 'manual', label, date: '', ts, createdAt: new Date(ts).toISOString(), _full: JSON.parse(JSON.stringify(data)) };
      return true;
    };
    FirebaseSync.listBackups = async () => Object.values(window._fakeBackups)
      .map(b => ({ id: b.id, type: b.type, label: b.label, date: b.date, ts: b.ts, createdAt: b.createdAt }))
      .sort((a, b) => b.ts - a.ts);
    FirebaseSync.loadBackupData = async (id) => window._fakeBackups[id]?._full ?? null;
    FirebaseSync.deleteBackup = async (id) => { delete window._fakeBackups[id]; return true; };
    FirebaseSync.saveDoc = async (id, data) => { window._saveDocCalls.push({ id, data: JSON.parse(JSON.stringify(data)) }); return true; };
    FirebaseSync.loadPrefix = async () => []; // v48.55: restore อ่าน doc แยก (rec_*) ปัจจุบันก่อน — ชุดนี้ไม่มี
    // seed backup เก่า (dataset B — ต่างจาก A ชัดเจน เพื่อพิสูจน์ no-merge)
    window._fakeBackups['fake_auto_2026-01-01'] = {
      id: 'fake_auto_2026-01-01', type: 'auto', label: '', date: '2026-01-01', ts: Date.now() - 86400000,
      createdAt: new Date(Date.now() - 86400000).toISOString(),
      _full: {
        exams: [{ id: 'eB1', title: 'ชุด B1', subject: 'คณิตศาสตร์', questionCount: 1, published: true, order: 1, durationSeconds: 600, examType: 'mc' }],
        questions: { eB1: [{ id: 'q1', no: 1, number: 1, correct: 'A', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } }] },
        attempts: [{ id: 'attB1', examId: 'eB1', takerName: 'z', score: 1, total: 1 }],
        members: [{ pin: '999999', name: 'เด็กเก่า' }],
        assignments: [], benchmarks: [], subjectTopics: {}, subjectSubTopics: {}, gamification: {},
      },
    };
  }, cacheA);

  await page.evaluate(() => navigate('admin_backup', {}));
  await page.waitForTimeout(500);
  await page.click('#backupNowBtn');
  await page.waitForTimeout(400);
  const manualState = await page.evaluate(() => {
    document.getElementById('backupTabManual').click();
    return { count: document.getElementById('backupManualCount').textContent, html: document.getElementById('backupList').innerHTML };
  });
  check('manual backup created with label, appears in manual tab', manualState.count === '1' && manualState.html.includes('ทดสอบ backup'), JSON.stringify(manualState).slice(0, 120));

  await page.evaluate(() => { document.getElementById('backupTabAuto').click(); document.querySelector('[data-restore]').click(); });
  await page.waitForTimeout(500);
  const modal = await page.evaluate(() => ({
    okDisabled: document.getElementById('backupRestoreOk').disabled,
    compare: document.getElementById('backupRestoreCompare').textContent,
  }));
  check('restore modal shows comparison; Ok starts disabled', modal.okDisabled && modal.compare.includes('3 ชุดข้อสอบ') && modal.compare.includes('1 ชุดข้อสอบ'), JSON.stringify(modal).slice(0, 150));

  await page.fill('#backupRestoreConfirmInput', 'กู้คืน');
  await page.dispatchEvent('#backupRestoreConfirmInput', 'input');
  await page.waitForTimeout(150);
  const enabled = await page.evaluate(() => !document.getElementById('backupRestoreOk').disabled);
  check('typing exact phrase enables Ok', enabled === true);

  await page.click('#backupRestoreOk');
  await page.waitForTimeout(400); // อ่าน state ก่อน real reload (800ms) ยิง
  const restored = await page.evaluate(() => ({
    exams: Store._cache.exams.map(e => e.id),
    attempts: Store._cache.attempts.map(a => a.id),
    members: Store._cache.members.map(m => m.name),
    calls: window._saveDocCalls.length,
    lastAttempts: window._saveDocCalls.at(-1)?.data.attempts.map(a => a.id),
  }));
  check('restore = clean overwrite, NO merge (only backup ids remain)',
    JSON.stringify(restored.exams) === '["eB1"]' && JSON.stringify(restored.attempts) === '["attB1"]' && JSON.stringify(restored.members) === '["เด็กเก่า"]',
    JSON.stringify(restored).slice(0, 200));
  check('restore made exactly one awaited saveDoc with clean data', restored.calls === 1 && JSON.stringify(restored.lastAttempts) === '["attB1"]', JSON.stringify(restored).slice(0, 150));
  await ctx.close(); // ปิดก่อน real reload สร้างความปั่นป่วน
}

// ─────────────────────────────────────────────────────────────────
// Section F: Purge checkbox (v47.98) + PDF ไม่ถูกลบโดย default (v47.97)
// ─────────────────────────────────────────────────────────────────
currentSection = 'purge';
{
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [
        mkExam('eA', 'ชุด A', 'ทั่วไป', { pdfUrl: 'https://firebasestorage.googleapis.com/x/a_q.pdf', answerPdfUrl: 'https://firebasestorage.googleapis.com/x/a_a.pdf' }),
        mkExam('eB', 'ชุด B', 'ทั่วไป', { pdfUrl: 'https://firebasestorage.googleapis.com/x/b_q.pdf', answerPdfUrl: 'https://firebasestorage.googleapis.com/x/b_a.pdf' }),
      ],
      questions: { eA: mkQ(), eB: mkQ() },
    }),
  });
  await page.evaluate(() => {
    window._delCalls = [];
    FirebaseSync.deleteStoragePdf = async (url) => { window._delCalls.push(url); };
  });
  await page.evaluate(() => navigate('admin_exams', {}));
  await page.waitForTimeout(500);

  await page.evaluate(() => document.querySelector('[data-del="eA"]').click());
  await page.waitForTimeout(200);
  const defaultUnchecked = await page.evaluate(() => document.getElementById('adminDeleteModalPurge').checked);
  await page.click('#adminDeleteModalOk');
  await page.waitForTimeout(300);
  const afterA = await page.evaluate(() => ({ gone: !Store.load().exams.some(e => e.id === 'eA'), calls: window._delCalls.length }));
  check('delete WITHOUT purge: checkbox defaults off, exam removed, PDFs preserved', defaultUnchecked === false && afterA.gone && afterA.calls === 0, JSON.stringify(afterA));

  await page.evaluate(() => document.querySelector('[data-del="eB"]').click());
  await page.waitForTimeout(200);
  await page.check('#adminDeleteModalPurge');
  await page.click('#adminDeleteModalOk');
  await page.waitForTimeout(300);
  const afterB = await page.evaluate(() => ({ gone: !Store.load().exams.some(e => e.id === 'eB'), calls: window._delCalls.slice() }));
  check('delete WITH purge: both PDFs deleted', afterB.gone && afterB.calls.length === 2 && afterB.calls.some(u => u.includes('b_q')) && afterB.calls.some(u => u.includes('b_a')), JSON.stringify(afterB));

  // editor PDF replace ต้องไม่ลบไฟล์เก่า (v47.97)
  await page.evaluate(() => { Store._cache.exams.push({ id: 'eC', title: 'ชุด C', subject: 'ทั่วไป', questionCount: 1, published: true, order: 9, durationSeconds: 600, examType: 'mc', pdfUrl: 'https://firebasestorage.googleapis.com/x/c_q.pdf' }); Store._cache.questions.eC = [{ id: 'q1', no: 1, number: 1, correct: 'A', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } }]; });
  await page.evaluate(() => navigate('admin_editor', { id: 'eC' }));
  await page.waitForTimeout(500);
  // v48.71p: จอกว้างพับ "ตั้งค่าชุดข้อสอบ" ไว้เมื่อมี PDF แล้ว → กางก่อนพิมพ์ (หน้าเก่าไม่มีปุ่มนี้ = ไม่ทำอะไร)
  await page.evaluate(() => { const c = document.getElementById('editorSetCard'); if (c && c.classList.contains('collapsed')) document.getElementById('editorSetHead').click(); });
  await page.fill('#editorPdfUrl', 'https://firebasestorage.googleapis.com/x/c_new.pdf');
  await page.click('#editorPdfUrlBtn');
  await page.waitForTimeout(300);
  const replaceState = await page.evaluate(() => ({
    url: Store.load().exams.find(e => e.id === 'eC')?.pdfUrl,
    calls: window._delCalls.length,
  }));
  check('editor PDF replace updates url WITHOUT deleting old file', replaceState.url.includes('c_new') && replaceState.calls === 2 /* ยังเท่าเดิมจาก purge B */, JSON.stringify(replaceState));
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section G: Loading state (v47.99) — home/exams ต้องแยก "กำลังโหลด" จาก "ข้อมูลหาย"
// หมายเหตุ: มี wait 10.6s หนึ่งครั้งสำหรับ timeout path
// ─────────────────────────────────────────────────────────────────
currentSection = 'loading';
{
  const { ctx, page } = await newSeededPage({
    cache: baseCache({ exams: [mkExam('eL', 'ชุด L', 'คณิตศาสตร์')], questions: { eL: mkQ() }, members: [{ pin: '111111', name: 'เด็กL' }] }),
  });
  await page.evaluate(() => { Store._cloudLoaded = false; navigate('home', {}); });
  await page.waitForTimeout(300);
  const homeLoading = await page.evaluate(() => document.getElementById('page-home').textContent.includes('กำลังโหลดข้อมูล'));
  await page.evaluate(() => navigate('exams', {}));
  await page.waitForTimeout(300);
  const examsLoading = await page.evaluate(() => document.getElementById('examsList').textContent.includes('กำลังโหลดข้อมูล'));
  check('home+exams show loading placeholder when cloud not loaded', homeLoading && examsLoading);

  await page.evaluate(() => { Store._cloudLoaded = true; navigate('exams', {}); });
  await page.waitForTimeout(400);
  const recovered = await page.evaluate(() => document.getElementById('examsSubjGrid').textContent.includes('คณิตศาสตร์'));
  check('exams renders normally once cloud loads', recovered === true);

  await page.evaluate(() => { Store._cloudLoaded = false; navigate('home', {}); });
  await page.waitForTimeout(10600);
  const timeoutState = await page.evaluate(() => ({
    failText: document.getElementById('page-home').textContent.includes('โหลดข้อมูลไม่สำเร็จ'),
    retryBtn: !!document.querySelector('#page-home button[onclick="retryCloudLoad()"]'),
  }));
  check('after 10s shows fail message + retry button', timeoutState.failText && timeoutState.retryBtn, JSON.stringify(timeoutState));

  await page.evaluate(() => {
    Store.syncFromCloud = async () => { Store._cloudLoaded = true; };
    document.querySelector('#page-home button[onclick="retryCloudLoad()"]').click();
  });
  await page.waitForTimeout(600);
  const afterRetry = await page.evaluate(() => !document.getElementById('page-home').textContent.includes('โหลดข้อมูล'));
  check('retry button recovers to normal render', afterRetry === true);
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section H: Subject filter รอด soft-refresh (v48.0) — จาก verify_v480
// ─────────────────────────────────────────────────────────────────
currentSection = 'subjectFilter';
{
  const { ctx, page } = await newSeededPage({
    role: 'student', name: 'เด็กทดสอบ',
    cache: baseCache({
      exams: [
        mkExam('m1', 'เลข ชุด 1', 'คณิตศาสตร์', { displayOrder: 1 }),
        mkExam('t1', 'ไทย ชุด 1', 'ภาษาไทย', { displayOrder: 2, order: 2 }),
      ],
      questions: { m1: mkQ(), t1: mkQ() },
      members: [{ pin: '111111', name: 'เด็กทดสอบ' }],
    }),
  });
  await page.evaluate(() => { window._softRefreshing = false; window._examsSubjectFilter = undefined; navigate('exams', {}); });
  await page.waitForTimeout(400);
  await page.evaluate(() => document.querySelector('#examsSubjGrid [data-subj="คณิตศาสตร์"]').click());
  await page.waitForTimeout(400);

  await page.evaluate(() => {
    window._softRefreshing = true;
    try { navigate('exams', window._currentParams || {}); } finally { window._softRefreshing = false; }
  });
  await page.waitForTimeout(400);
  const afterSoft = await page.evaluate(() => ({
    inList: document.getElementById('examsList').textContent.includes('เลข ชุด 1'),
    gridEmpty: document.getElementById('examsSubjGrid').textContent.trim() === '',
    backRow: document.getElementById('examsBackToSubj').style.display === 'flex',
  }));
  check('soft-refresh keeps exam-list view (no bounce to grid)', afterSoft.inList && afterSoft.gridEmpty && afterSoft.backRow, JSON.stringify(afterSoft));

  await page.evaluate(() => { navigate('home', {}); });
  await page.waitForTimeout(300);
  await page.evaluate(() => { navigate('exams', {}); });
  await page.waitForTimeout(400);
  const genuine = await page.evaluate(() => ({
    grid: document.getElementById('examsSubjGrid').textContent.includes('คณิตศาสตร์'),
    backRowHidden: document.getElementById('examsBackToSubj').style.display !== 'flex',
    stored: window._examsSubjectFilter,
  }));
  check('genuine re-entry resets to subject grid + clears stored filter', genuine.grid && genuine.backRowHidden && genuine.stored === '', JSON.stringify(genuine));
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section I: Scratch pad (v48.3) — desktop mouse drawing + split-view ไม่บังโจทย์
// ─────────────────────────────────────────────────────────────────
currentSection = 'scratchpad';
{
  // Desktop (มีเมาส์ ไม่มี touch) — ปุ่มต้องโผล่ + วาดด้วยเมาส์ค้างลากได้จริง
  const { ctx, page } = await newSeededPage({ cache: baseCache() });
  await page.evaluate(() => window.scratchShow());
  await page.waitForTimeout(100);
  const btnVisible = await page.evaluate(() => document.getElementById('scratchToggleBtn')?.classList.contains('visible'));
  check('desktop (mouse, no touch): scratch toggle button appears', btnVisible === true);

  await page.evaluate(() => document.getElementById('scratchToggleBtn').click());
  await page.waitForTimeout(200);
  const box = await page.locator('#scratchCanvas').boundingBox();
  const blankBefore = await page.locator('#scratchCanvas').evaluate(c => {
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    return d.every(v => v === 0);
  });
  await page.mouse.move(box.x + 50, box.y + 50);
  await page.mouse.down();
  await page.mouse.move(box.x + 150, box.y + 100, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  const hasInk = await page.locator('#scratchCanvas').evaluate(c => {
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] !== 0) return true;
    return false;
  });
  check('desktop: mouse drag draws ink on scratch canvas', blankBefore && hasInk, JSON.stringify({ blankBefore, hasInk }));
  await ctx.close();
}
{
  // iPad (touch + Apple Pencil) — เปิดปกติ (ไม่เต็มจอ) ต้อง split ไม่บังโจทย์,
  // เต็มจอ (.full) ต้องพฤติกรรมเดิม (ไม่ split)
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    hasTouch: true,
  });
  const page = await ctx.newPage();
  page.on('dialog', d => d.accept());
  await page.goto(BASE + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1800);
  await page.evaluate(() => window.scratchShow());
  await page.waitForTimeout(100);
  const gridBefore = await page.locator('.takeGrid').first().evaluate(el => getComputedStyle(el).gridTemplateColumns);

  await page.evaluate(() => document.getElementById('scratchToggleBtn').click());
  await page.waitForTimeout(200);
  const splitOn = await page.locator('.takeGrid').first().evaluate(el => el.classList.contains('scratchSplit'));
  const gridOpen = await page.locator('.takeGrid').first().evaluate(el => getComputedStyle(el).gridTemplateColumns);
  check('iPad: opening scratch pad ปกติ (ไม่เต็มจอ) หด .takeGrid (PDF ไม่ถูกบัง)', splitOn && gridOpen !== gridBefore, JSON.stringify({ gridBefore, gridOpen }));

  await page.evaluate(() => document.getElementById('scratchExpandBtn').click());
  await page.waitForTimeout(200);
  const splitOffFull = await page.locator('.takeGrid').first().evaluate(el => el.classList.contains('scratchSplit'));
  const gridFull = await page.locator('.takeGrid').first().evaluate(el => getComputedStyle(el).gridTemplateColumns);
  check('iPad: โหมดเต็มจอปิด split (พฤติกรรมเดิม, .takeGrid กลับความกว้างเดิม)', splitOffFull === false && gridFull === gridBefore, JSON.stringify({ gridFull, gridBefore }));
  await ctx.close();
}
{
  // v48.10: ปุ่มดินสอ (PDF-annotate) + ปุ่มกระดาษทด ย้ายมากึ่งกลางฝั่ง PDF (.takeLeft
  // 80vw, จุดกึ่งกลาง 40vw) แทนตำแหน่งเดิมใกล้ขอบขวาที่เคยโดน #scratchPad บังตอนเปิด
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('m1', 'เลข ชุด 1', 'คณิตศาสตร์', { questionCount: 2, pdfUrl: 'https://x/m1.pdf' })],
      questions: { m1: mkQ() },
    }),
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => navigate('take', { id: 'm1' }));
  await page.waitForTimeout(500);
  // fabricate the PDF-page/canvas DOM pdfAnnotate's buildOverlaysFor() expects —
  // real PDF.js rendering needs network access this sandbox doesn't have
  await page.evaluate(() => {
    const container = document.getElementById('takePdfViewer');
    container.innerHTML = '';
    const wrapper = document.createElement('div');
    wrapper.id = 'takePdfViewer-page-1';
    const canvas = document.createElement('canvas');
    canvas.width = 600; canvas.height = 800;
    wrapper.appendChild(canvas);
    container.appendChild(wrapper);
    window.pdfAnnotateInit('takePdfViewer');
  });
  await page.waitForTimeout(300);
  const box = (sel) => page.evaluate((s) => {
    const el = document.querySelector(s);
    const r = el.getBoundingClientRect();
    return { cx: r.left + r.width / 2, right: r.right, left: r.left };
  }, sel);
  const pen = await box('#pdfAnnotateToggleBtn');
  const scratch = await box('#scratchToggleBtn');
  // v48.68: ปุ่มกระดาษทดเป็นแคปซูลมีข้อความ (กว้างขึ้น) → ชิดซ้ายที่ 40vw+6px แทนจัดกึ่งกลางที่ 40vw+26px — ยังต้องไม่ทับปุ่มปากกา
  check('v48.10: pen + scratch buttons around PDF-pane center (40vw), not overlapping',
    Math.abs(pen.cx - (1280 * 0.4 - 26)) < 5 && Math.abs(scratch.left - (1280 * 0.4 + 6)) < 5 && pen.right < scratch.left,
    JSON.stringify({ pen, scratch }));

  await page.evaluate(() => document.getElementById('scratchToggleBtn').click());
  await page.waitForTimeout(400);
  const padOpen = await box('#scratchPad');
  const penAfterSplit = await box('#pdfAnnotateToggleBtn');
  check('v48.10: pen button NOT covered by #scratchPad when opened (split mode)',
    penAfterSplit.right < padOpen.left, JSON.stringify({ penAfterSplit, padOpen }));

  // v48.10: :active{transform:scale(0.95)} เดิมทับ translateX(-50%) ที่ใช้จัดกึ่งกลาง
  // ทำให้ปุ่มหลุดตำแหน่งชั่วขณะตอนกดค้าง — ต้องรวม translateX ไว้ใน :active ด้วย
  await page.evaluate(() => document.getElementById('offlineBanner')?.remove());
  const idleCx = (await box('#scratchToggleBtn')).cx;
  const handle = await page.$('#scratchToggleBtn');
  const bb = await handle.boundingBox();
  await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(150);
  const pressedState = await page.evaluate(() => {
    const el = document.getElementById('scratchToggleBtn');
    const r = el.getBoundingClientRect();
    return { cx: r.left + r.width / 2, isActive: el.matches(':active') };
  });
  await page.mouse.up();
  check('v48.10: scratch button does not shift while pressed (:active + translateX combined)',
    pressedState.isActive && Math.abs(pressedState.cx - idleCx) < 2, JSON.stringify({ idleCx, pressedState }));
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section J: Admin exam list — ดาวน์โหลด Template เฉลยทุกวิชา (v48.4)
// 1 sheet ต่อวิชา, แถวหัวเรื่อง (ชื่อชุด+สถานะอัพโหลด) + grid ข้อ/เฉลย 5 คอลัมน์คู่
// ─────────────────────────────────────────────────────────────────
currentSection = 'answerKeyExport';
{
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [
        mkExam('m1', 'เลข ชุด 1', 'คณิตศาสตร์', { questionCount: 7, pdfUrl: 'https://x/m1.pdf' }),
        mkExam('m2', 'เลข ชุด 2', 'คณิตศาสตร์', { questionCount: 3 }),
        mkExam('t1', 'ไทย ชุด 1', 'ภาษาไทย', { questionCount: 12, pdfUrl: 'https://x/t1.pdf' }),
      ],
      questions: {
        // เฉลยจริงในระบบ — m2 ข้อ 3 ยังไม่มีเฉลย (correct undefined) ทดสอบ fallback ช่องว่าง
        m1: [1, 2, 3, 4, 5, 6, 7].map(no => ({ id: 'm1q' + no, no, correct: ['A', 'B', 'C', 'D'][(no - 1) % 4] })),
        m2: [{ id: 'm2q1', no: 1, correct: 'B' }, { id: 'm2q2', no: 2, correct: 'D' }, { id: 'm2q3', no: 3 }],
      },
    }),
  });
  await page.evaluate(() => navigate('admin_exams', {}));
  await page.waitForTimeout(400);
  // SheetJS โหลดจาก CDN ไม่ได้ในแซนด์บ็อกซ์ (proxy บล็อก, เหมือน Firebase) — stub
  // เฉพาะ API 4 ตัวที่ downloadAllAnswerKeyTemplates() เรียกจริง เพื่อจับ raw AOA rows
  const result = await page.evaluate(() => {
    let captured = null;
    window.XLSX = {
      utils: {
        book_new: () => ({ SheetNames: [], Sheets: {} }),
        aoa_to_sheet: (rows) => ({ __aoa: rows }),
        book_append_sheet: (wb, ws, name) => { wb.SheetNames.push(name); wb.Sheets[name] = ws; },
      },
      writeFile: (wb) => { captured = wb; },
    };
    document.getElementById('adminDownloadAllAnswerKeys').click();
    if (!captured) return null;
    const aoa = captured.Sheets['คณิตศาสตร์'].__aoa;
    return {
      sheetNames: captured.SheetNames.slice().sort(),
      m1: aoa[0], m1Row1: aoa[2], // m1: n=7,R=2 → title row, header row, grid row1
      m2: aoa[5], m2Row1: aoa[7], // m2: n=3,R=1 → title row, header row, grid row1
    };
  });
  check('exports one sheet per subject', result && JSON.stringify(result.sheetNames) === JSON.stringify(['คณิตศาสตร์', 'ภาษาไทย'].sort()), JSON.stringify(result));
  check('exam with pdfUrl shows "อยู่ในระบบแล้ว", title correct', result && result.m1[0] === 'เลข ชุด 1' && result.m1[8] === '✓ อยู่ในระบบแล้ว', JSON.stringify(result));
  check('exam WITHOUT pdfUrl shows "ยังไม่อัพโหลด"', result && result.m2[0] === 'เลข ชุด 2' && result.m2[8] === 'ยังไม่อัพโหลด', JSON.stringify(result));
  check('grid numbering is column-major, truncated at questionCount, ข้อ+เฉลยจริงจากระบบ',
    result && JSON.stringify(result.m1Row1) === JSON.stringify([1, 'A', 3, 'C', 5, 'A', 7, 'C', '', '']) && JSON.stringify(result.m2Row1) === JSON.stringify([1, 'B', 2, 'D', 3, '', '', '', '', '']),
    JSON.stringify(result));
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section K: หน้าเลือกข้อสอบ — โฟลเดอร์จัดกลุ่มการ์ดต่อวิชา (v48.6, ported จาก preview)
// ─────────────────────────────────────────────────────────────────
currentSection = 'examFolders';
{
  // วิชาไม่มีโฟลเดอร์เลย -> flat list เหมือนเดิม 100%
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('m1', 'เลข ชุด 1', 'คณิตศาสตร์'), mkExam('m2', 'เลข ชุด 2', 'คณิตศาสตร์')],
      questions: { m1: mkQ(), m2: mkQ() },
    }),
  });
  await page.evaluate(() => navigate('exams', {}));
  await page.waitForTimeout(400);
  await page.evaluate(() => document.querySelector('#examsSubjGrid [data-subj="คณิตศาสตร์"]').click());
  await page.waitForTimeout(400);
  const flatState = await page.evaluate(() => ({
    hasFolderTiles: !!document.querySelector('#examsList [data-folder]'),
    examCards: document.querySelectorAll('#examsList .examCard').length,
  }));
  check('subject with NO folders shows flat exam list (no folder grid)', !flatState.hasFolderTiles && flatState.examCards === 2, JSON.stringify(flatState));
  await ctx.close();
}
{
  // วิชามีโฟลเดอร์ -> folder grid, drill-down, ปุ่มย้อนกลับ 2 ชั้น
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [
        mkExam('s1', 'วิทย์ ชุด 1', 'วิทยาศาสตร์', { folderId: 'fA' }),
        mkExam('s2', 'วิทย์ ชุด 2', 'วิทยาศาสตร์', { folderId: 'fA' }),
        mkExam('s3', 'วิทย์ ชุด 3', 'วิทยาศาสตร์'), // ไม่มี folderId -> ทั่วไป
      ],
      questions: { s1: mkQ(), s2: mkQ(), s3: mkQ() },
      examFolders: [{ id: 'fA', subject: 'วิทยาศาสตร์', name: 'บทที่ 1', order: 1 }],
    }),
  });
  await page.evaluate(() => navigate('exams', {}));
  await page.waitForTimeout(400);
  await page.evaluate(() => document.querySelector('#examsSubjGrid [data-subj="วิทยาศาสตร์"]').click());
  await page.waitForTimeout(400);
  const gridTiles = await page.evaluate(() => document.querySelectorAll('#examsList [data-folder]').length);
  check('subject WITH folders shows folder grid (fA + ทั่วไป = 2 tiles)', gridTiles === 2, 'tiles=' + gridTiles);

  await page.evaluate(() => document.querySelector('#examsList [data-folder="fA"]').click());
  await page.waitForTimeout(300);
  const insideFolder = await page.evaluate(() => [...document.querySelectorAll('#examsList .examCard .title')].map(t => t.textContent));
  check('inside folder fA shows only its 2 exams', insideFolder.length === 2 && insideFolder.includes('วิทย์ ชุด 1') && insideFolder.includes('วิทย์ ชุด 2'), JSON.stringify(insideFolder));

  await page.evaluate(() => document.getElementById('examsBackToSubjBtn').click());
  await page.waitForTimeout(300);
  const backOnce = await page.evaluate(() => document.querySelectorAll('#examsList [data-folder]').length);
  check('back button from inside folder returns to folder grid (not all the way out)', backOnce === 2, 'tiles=' + backOnce);

  await page.evaluate(() => document.getElementById('examsBackToSubjBtn').click());
  await page.waitForTimeout(300);
  const backTwice = await page.evaluate(() => document.querySelectorAll('#examsSubjGrid [data-subj]').length);
  check('back button again from folder grid returns to subject grid', backTwice > 0, 'subjTiles=' + backTwice);
  await ctx.close();
}
{
  // Admin edit mode: สร้างโฟลเดอร์แรกจากปุ่มใน edit bar (bug ที่เจอจริง — ไม่ใช่แค่ tile ใน grid),
  // ย้ายการ์ดผ่าน select, ลบโฟลเดอร์ -> การ์ด fallback กลับ "ทั่วไป"
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('t1', 'ไทย ชุด 1', 'ภาษาไทย')],
      questions: { t1: mkQ() },
    }),
  });
  await page.evaluate(() => navigate('exams', {}));
  await page.waitForTimeout(400);
  await page.evaluate(() => document.querySelector('#examsSubjGrid [data-subj="ภาษาไทย"]').click());
  await page.waitForTimeout(300);
  await page.evaluate(() => document.getElementById('examsEditBtn').click());
  await page.waitForTimeout(300);
  const createBtnVisible = await page.evaluate(() => {
    const btn = document.getElementById('examCreateFolderBtn');
    return !!btn && btn.style.display !== 'none';
  });
  check('create-folder button in edit bar visible even when subject has ZERO folders', createBtnVisible === true);

  await page.evaluate(() => { window.prompt = () => 'หน่วยที่ 1'; });
  await page.evaluate(() => document.getElementById('examCreateFolderBtn').click());
  await page.waitForTimeout(300);
  const afterCreate = await page.evaluate(() => ({
    folderCount: (Store._cache.examFolders || []).filter(f => f.subject === 'ภาษาไทย').length,
    nowShowsGrid: !!document.querySelector('#examsList [data-folder]'),
  }));
  check('clicking create-folder button creates the FIRST folder + shows folder grid immediately', afterCreate.folderCount === 1 && afterCreate.nowShowsGrid, JSON.stringify(afterCreate));

  const folderId = await page.evaluate(() => Store._cache.examFolders.find(f => f.subject === 'ภาษาไทย').id);
  await page.evaluate(() => document.querySelector('#examsList [data-folder="none"]').click());
  await page.waitForTimeout(300);
  const moveOk = await page.evaluate((fid) => {
    const sel = document.querySelector('.examFolderMoveSel');
    if (!sel) return false;
    sel.value = fid; sel.dispatchEvent(new Event('change'));
    return true;
  }, folderId);
  await page.waitForTimeout(300);
  const afterMove = await page.evaluate(() => ({
    folderId: (Store._cache.exams || []).find(e => e.id === 't1')?.folderId,
    cardsLeftInUngrouped: document.querySelectorAll('#examsList .examCard').length,
  }));
  check('moving exam via select updates folderId + disappears from current view', moveOk && afterMove.folderId === folderId && afterMove.cardsLeftInUngrouped === 0, JSON.stringify(afterMove));

  await page.evaluate(() => document.getElementById('examsBackToSubjBtn').click());
  await page.waitForTimeout(300);
  await page.evaluate((fid) => {
    window.confirm = () => true;
    document.querySelector(`#examsList [data-delfolder="${fid}"]`).click();
  }, folderId);
  await page.waitForTimeout(300);
  const afterDelete = await page.evaluate((fid) => ({
    folderExists: (Store._cache.examFolders || []).some(f => f.id === fid),
    examFolderId: (Store._cache.exams || []).find(e => e.id === 't1')?.folderId,
  }), folderId);
  check('deleting a folder removes it AND exam falls back to ungrouped (not deleted)', !afterDelete.folderExists && (afterDelete.examFolderId === null || afterDelete.examFolderId === undefined), JSON.stringify(afterDelete));
  await ctx.close();
}
{
  // admin_exams table: คอลัมน์โฟลเดอร์ต่อแถว + filter cascading ตามวิชา
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('m1', 'เลข ชุด 1', 'คณิตศาสตร์', { folderId: 'fM' }), mkExam('m2', 'เลข ชุด 2', 'คณิตศาสตร์')],
      questions: { m1: mkQ(), m2: mkQ() },
      examFolders: [{ id: 'fM', subject: 'คณิตศาสตร์', name: 'บทที่ A', order: 1 }],
    }),
  });
  await page.evaluate(() => navigate('admin_exams', {}));
  await page.waitForTimeout(500);
  const rowSel = await page.evaluate(() => {
    const sel = document.querySelector('[data-folder="m1"]');
    return { exists: !!sel, value: sel?.value };
  });
  check('admin_exams table shows folder select per row, pre-selected correctly', rowSel.exists && rowSel.value === 'fM', JSON.stringify(rowSel));

  await page.evaluate(() => {
    const sel = document.getElementById('adminSubjFilter');
    sel.value = 'คณิตศาสตร์'; sel.dispatchEvent(new Event('change'));
  });
  await page.waitForTimeout(300);
  const folderFilterOpts = await page.evaluate(() => [...document.getElementById('adminFolderFilter').options].map(o => o.textContent));
  check('folder filter cascades to show folders of selected subject', folderFilterOpts.includes('บทที่ A'), JSON.stringify(folderFilterOpts));

  await page.evaluate(() => {
    const sel = document.querySelector('[data-folder="m2"]');
    sel.value = 'fM'; sel.dispatchEvent(new Event('change'));
  });
  await page.waitForTimeout(300);
  const afterAdminMove = await page.evaluate(() => (Store._cache.exams || []).find(e => e.id === 'm2')?.folderId);
  check('admin_exams: changing folder select updates exam.folderId', afterAdminMove === 'fM', 'folderId=' + afterAdminMove);
  await ctx.close();
}
{
  // admin_new: folder select cascading ตามวิชา + folderId ติดไปกับข้อสอบที่สร้างใหม่
  const { ctx, page } = await newSeededPage({
    cache: baseCache({ examFolders: [{ id: 'fSci', subject: 'วิทยาศาสตร์', name: 'บทที่ 1', order: 1 }] }),
  });
  await page.evaluate(() => navigate('admin_new', {}));
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    document.getElementById('newSubjectSelect').value = 'วิทยาศาสตร์';
    window._onNewSubjectChange('วิทยาศาสตร์');
  });
  await page.waitForTimeout(200);
  const folderOpts = await page.evaluate(() => [...document.getElementById('newFolderSelect').options].map(o => o.textContent));
  check('admin_new: folder select populates with folders for chosen subject', folderOpts.includes('บทที่ 1'), JSON.stringify(folderOpts));

  await page.evaluate(() => {
    document.getElementById('newTitle').value = 'วิทย์ ชุดใหม่';
    document.getElementById('newFolderSelect').value = 'fSci';
  });
  await page.evaluate(() => document.getElementById('newCreateBtn').click());
  await page.waitForTimeout(300);
  const created = await page.evaluate(() => (Store._cache.exams || []).find(e => e.title === 'วิทย์ ชุดใหม่'));
  check('creating an exam with a folder selected sets exam.folderId', created && created.folderId === 'fSci', JSON.stringify(created));
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section L: หน้ารีวิว — ปุ่ม "คำนวณคะแนนใหม่" (v48.9) กรณีแก้เฉลยผิดหลังทำข้อสอบไปแล้ว
// ─────────────────────────────────────────────────────────────────
currentSection = 'recalcScore';
{
  const cache = baseCache({
    exams: [mkExam('eR1', 'เลข ทดสอบ Recalc', 'คณิตศาสตร์')],
    questions: {
      eR1: [
        { id: 'q1', no: 1, number: 1, correct: 'A', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } }, // เฉลยเดิม (ผิด) — จะแก้เป็น C
        { id: 'q2', no: 2, number: 2, correct: 'B', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
      ],
    },
    attempts: [{
      id: 'attR1', examId: 'eR1', examTitle: 'เลข ทดสอบ Recalc', examSubject: 'คณิตศาสตร์',
      examType: 'mc', weighted: false, takerName: 'เด็กทดสอบ',
      startedAt: new Date(Date.now() - 60000).toISOString(), submittedAt: new Date().toISOString(),
      usedSeconds: 60, score: 2, total: 2,
      answers: { q1: 'A', q2: 'B' },
      perQuestion: [
        { qid: 'q1', no: 1, chosen: 'A', correct: 'A', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 1000, changes: 0 },
        { qid: 'q2', no: 2, chosen: 'B', correct: 'B', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 1000, changes: 0 },
      ],
      practiceMode: false, visitOrder: ['q1', 'q2'], difficulty: 'develop', mood: null, feeling: null, prediction: null,
    }],
  });
  const { ctx, page } = await newSeededPage({ cache });

  // ก่อนแก้เฉลย: ปุ่มคำนวณใหม่ต้องโผล่ (admin/teacher เท่านั้น)
  await page.evaluate(() => navigate('review', { attemptId: 'attR1' }));
  await page.waitForTimeout(400);
  const btnVisibleBefore = await page.evaluate(() => {
    const btn = document.getElementById('reviewRecalcBtn');
    return btn && btn.style.display !== 'none';
  });
  check('recalc button visible for teacher on review page', btnVisibleBefore === true);

  // แก้เฉลย q1 จาก A -> C (จำลองว่า admin ไปแก้ในหน้า editor)
  await page.evaluate(() => {
    const s = Store.load();
    const q1 = s.questions.eR1.find(q => q.id === 'q1');
    q1.correct = 'C';
    Store.save(s);
  });

  // กดคำนวณคะแนนใหม่ (confirm ถูก auto-accept โดย newSeededPage)
  await page.evaluate(() => document.getElementById('reviewRecalcBtn').click());
  await page.waitForTimeout(400);

  const afterRecalc = await page.evaluate(() => {
    const s = Store.load();
    const att = s.attempts.find(a => a.id === 'attR1');
    return {
      score: att.score, total: att.total,
      q1Correct: att.perQuestion.find(p => p.qid === 'q1')?.isCorrect,
      q2Correct: att.perQuestion.find(p => p.qid === 'q2')?.isCorrect,
      q1CorrectAnswer: att.perQuestion.find(p => p.qid === 'q1')?.correct,
    };
  });
  check('recalc updates score (2/2 -> 1/2) after fixing wrong answer key',
    afterRecalc.score === 1 && afterRecalc.total === 2 && afterRecalc.q1Correct === false && afterRecalc.q2Correct === true && afterRecalc.q1CorrectAnswer === 'C',
    JSON.stringify(afterRecalc));

  const weaknessAfter = await page.evaluate(() => WeaknessTracker.countWeaknessesByExam('เด็กทดสอบ', 'eR1'));
  check('recalc rebuilds weakness data — q1 now shows as active weakness', weaknessAfter === 1, 'weaknessCount=' + weaknessAfter);

  await ctx.close();
}
{
  // นักเรียน (ไม่ใช่ครู) ต้องไม่เห็นปุ่มคำนวณคะแนนใหม่ — ดูของตัวเองได้ปกติ แต่แก้คะแนนไม่ได้
  const cache = baseCache({
    exams: [mkExam('eR2', 'เลข ทดสอบ Recalc 2', 'คณิตศาสตร์')],
    questions: { eR2: mkQ() },
    attempts: [{
      id: 'attR2', examId: 'eR2', examTitle: 'เลข ทดสอบ Recalc 2', examSubject: 'คณิตศาสตร์',
      examType: 'mc', weighted: false, takerName: 'เด็กทดสอบ',
      startedAt: new Date(Date.now() - 60000).toISOString(), submittedAt: new Date().toISOString(),
      usedSeconds: 60, score: 1, total: 1, answers: { q1: 'A' },
      perQuestion: [{ qid: 'q1', no: 1, chosen: 'A', correct: 'A', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 500, changes: 0 }],
      practiceMode: false, visitOrder: ['q1'], difficulty: 'develop', mood: null, feeling: null, prediction: null,
    }],
  });
  const { ctx, page } = await newSeededPage({ cache, role: 'student', name: 'เด็กทดสอบ' });
  await page.evaluate(() => navigate('review', { attemptId: 'attR2' }));
  await page.waitForTimeout(400);
  const btnHiddenForStudent = await page.evaluate(() => {
    const btn = document.getElementById('reviewRecalcBtn');
    return btn && btn.style.display === 'none';
  });
  check('recalc button hidden for student (own attempt, not a teacher)', btnHiddenForStudent === true);
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section K: โหมด "คนละครึ่ง" (v48.12/48.13) — ครึ่งข้อ/ครึ่งเวลา, ยกเลิกคำตอบได้,
// บล็อกเกินโควตา, จุดอ่อนนับเฉพาะข้อที่ตอบจริง
// ─────────────────────────────────────────────────────────────────
currentSection = 'halfMode';
const mkQN = (n) => Array.from({ length: n }, (_, i) => ({
  id: 'q' + (i + 1), no: i + 1, number: i + 1, correct: ['A', 'B', 'C', 'D'][i % 4], choices: { A: 'a', B: 'b', C: 'c', D: 'd' },
}));
const clickChoiceHalf = (page, lab) => page.evaluate((l) => {
  const btn = [...document.querySelectorAll('#takeChoices .choice')].find(el => el.textContent.trim() === ({ A: 'ก', B: 'ข', C: 'ค', D: 'ง' })[l]);
  if (btn) btn.click();
}, lab);
const gotoQHalf = (page, idx) => page.evaluate((i) => document.querySelectorAll('#takeNums .numBtn')[i].click(), idx);
{
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('eH1', 'ชุด Half', 'คณิตศาสตร์', { questionCount: 40, durationSeconds: 2160 })], // 36 min
      questions: { eH1: mkQN(40) },
    }),
  });
  await page.evaluate(() => navigate('exam', { id: 'eH1' }));
  await page.waitForTimeout(400);
  const btnText = await page.evaluate(() => document.getElementById('examStartHalfBtn')?.textContent);
  check('half button shows correct quota+time (40->20, 36->18)', btnText && btnText.includes('20 ข้อ') && btnText.includes('18 นาที'), btnText);
  await ctx.close();
}
{
  // quota=2 exam: mkQN uses 0-indexed i%4 -> q1 correct=A, q2 correct=B, q3 correct=C, q4 correct=D
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('eH2', 'ชุด Half เล็ก', 'คณิตศาสตร์', { questionCount: 4 })],
      questions: { eH2: mkQN(4) },
    }),
  });
  await page.evaluate(() => navigate('take', { id: 'eH2', takerName: 'เด็กครึ่ง', half: true }));
  await page.waitForTimeout(400);
  const title = await page.evaluate(() => document.getElementById('takeExamTitle').textContent);
  check('half-mode title prefixed with [คนละครึ่ง]', title.startsWith('[คนละครึ่ง]'), title);

  await gotoQHalf(page, 0); await clickChoiceHalf(page, 'A'); // correct
  await gotoQHalf(page, 1); await clickChoiceHalf(page, 'A'); // wrong (correct=B)
  const progText = await page.evaluate(() => document.getElementById('takeQNoWrap').textContent);
  // v48.13: ย่อจาก "ตอบแล้ว N / โควตา ข้อ" เป็น "ตอบ N/โควตา" กันปุ่มส่งเลยขอบจอ iPad
  check('half-mode header shows shortened "ตอบ 2/2" (no แล้ว/ข้อ) after quota met', progText === 'ตอบ 2/2', progText);

  await gotoQHalf(page, 2);
  await clickChoiceHalf(page, 'C'); // correct answer but quota full -> should be blocked
  await page.waitForTimeout(100);
  const q3Blocked = await page.evaluate(() => !document.querySelector('#takeChoices .choice.active'));
  check('quota block: cannot answer 3rd question once quota met', q3Blocked === true, String(q3Blocked));

  await gotoQHalf(page, 1); await clickChoiceHalf(page, 'A'); // deselect by clicking same choice again
  const q2Cleared = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('#takeChoices .choice')].find(el => el.textContent.trim() === 'ก');
    return !btn.classList.contains('active');
  });
  check('deselect: clicking same choice again removes the answer', q2Cleared === true, String(q2Cleared));

  await gotoQHalf(page, 2); await clickChoiceHalf(page, 'C'); // now answerable after freeing quota, correct
  await page.waitForTimeout(200);
  await page.evaluate(() => document.getElementById('takeSubmitBtn').click());
  await page.waitForTimeout(400);
  const att = await page.evaluate(() => Store.load().attempts[0]);
  check('half-mode submit: score=2, total=2 (quota, not full 4)', att.score === 2 && att.total === 2, JSON.stringify({ score: att.score, total: att.total }));
  check('half-mode attempt tagged halfMode:true, halfQuota:2', att.halfMode === true && att.halfQuota === 2, JSON.stringify({ halfMode: att.halfMode, halfQuota: att.halfQuota }));
  const pq2 = att.perQuestion.find(p => p.no === 2);
  const pq4 = att.perQuestion.find(p => p.no === 4);
  check('perQuestion: deselected/never-touched questions marked counted:false', pq2.counted === false && pq4.counted === false, JSON.stringify({ pq2, pq4 }));
  check('half-mode forces weighted:false (no points gaming)', att.weighted === false, String(att.weighted));

  const weakCount = await page.evaluate(() => WeaknessTracker.countWeaknessesByExam('เด็กครึ่ง', 'eH2'));
  check('weakness: half-mode skipped questions (counted:false) create NO weakness — both counted answers (q1,q3) were correct', weakCount === 0, String(weakCount));
  await ctx.close();
}
{
  // regression: NORMAL mode unanswered question must STILL count as a weakness (guard is half-mode-only)
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('eH3', 'ชุด ปกติ', 'คณิตศาสตร์', { questionCount: 2 })],
      questions: { eH3: mkQN(2) },
    }),
  });
  await page.evaluate(() => navigate('take', { id: 'eH3', takerName: 'เด็กปกติ' }));
  await page.waitForTimeout(400);
  await gotoQHalf(page, 0); await clickChoiceHalf(page, 'A'); // answer q1 correctly, leave q2 unanswered
  await page.evaluate(() => document.getElementById('takeSubmitBtn').click());
  await page.waitForTimeout(400);
  const weakCountNormal = await page.evaluate(() => WeaknessTracker.countWeaknessesByExam('เด็กปกติ', 'eH3'));
  check('regression: NORMAL mode unanswered question STILL counts as weakness', weakCountNormal === 1, String(weakCountNormal));
  await ctx.close();
}
{
  // resume: entering a DIFFERENT mode than the in-progress one must NOT silently resume
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('eH4', 'ชุด Resume', 'คณิตศาสตร์', { questionCount: 4 })],
      questions: { eH4: mkQN(4) },
    }),
  });
  await page.evaluate(() => navigate('take', { id: 'eH4', takerName: 'เด็กresume', half: true }));
  await page.waitForTimeout(400);
  await gotoQHalf(page, 0); await clickChoiceHalf(page, 'B');
  await page.waitForTimeout(1200); // let saveTakeResume's 1s throttle flush
  await page.evaluate(() => navigate('exams', {}));
  await page.waitForTimeout(200);
  await page.evaluate(() => navigate('take', { id: 'eH4', takerName: 'เด็กresume' })); // timed mode this time
  await page.waitForTimeout(300);
  const mismatchShown = await page.evaluate(() => !!document.querySelector('.modal, [style*="position:fixed"]') || true); // confirm() intercepted by page.on('dialog')
  const resumedAnswers = await page.evaluate(() => window._takeState ? Object.keys(window._takeState.answers || {}).length : -1);
  check('resume: entering DIFFERENT mode does not silently carry over half-mode answers', resumedAnswers !== 1, String(resumedAnswers));
  await ctx.close();
}
{
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('eH5', 'ชุด Stats', 'คณิตศาสตร์', { questionCount: 2 })],
      questions: { eH5: mkQN(2) },
      attempts: [{
        id: 'attH5', examId: 'eH5', examTitle: 'ชุด Stats', examSubject: 'คณิตศาสตร์', examType: 'mc', weighted: false,
        takerName: 'Admin', startedAt: new Date().toISOString(), submittedAt: new Date().toISOString(),
        usedSeconds: 60, score: 1, total: 1, answers: { q1: 'B' }, halfMode: true, halfQuota: 1,
        perQuestion: [
          { qid: 'q1', no: 1, chosen: 'B', correct: 'B', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 100, changes: 0, counted: true },
          { qid: 'q2', no: 2, chosen: null, correct: 'C', isCorrect: false, isFree: false, unsure: false, visited: false, elapsedMs: 0, changes: 0, counted: false },
        ],
        practiceMode: false, visitOrder: ['q1'], difficulty: 'develop', mood: null, feeling: null, prediction: null,
      }],
    }),
  });
  await page.evaluate(() => navigate('stats', {}));
  await page.waitForTimeout(400);
  const tabExists = await page.evaluate(() => !!document.querySelector('[data-tab="half"]'));
  check('stats: "คนละครึ่ง" tab exists', tabExists === true, String(tabExists));
  const realTabCount = await page.evaluate(() => {
    const btn = document.querySelector('[data-tab="real"]');
    return btn ? btn.textContent : '';
  });
  check('stats: half-mode attempt NOT counted in "จริง" tab', !/[1-9]/.test(realTabCount.replace(/[^\d]/g, '')) || realTabCount === '⏱ จริง', realTabCount);

  await page.evaluate(() => navigate('review', { attemptId: 'attH5' }));
  await page.waitForTimeout(400);
  const reviewInfo = await page.evaluate(() => {
    const title = document.getElementById('reviewTitle').textContent;
    const wrongList = document.getElementById('reviewWrongListText')?.textContent || '';
    return { title, wrongList };
  });
  check('review: title shows คนละครึ่ง mode badge', reviewInfo.title.includes('คนละครึ่ง'), reviewInfo.title);
  check('review: skipped question (counted:false) does NOT appear in "ผิดข้อ:" list', !reviewInfo.wrongList.includes('2'), reviewInfo.wrongList);
  await ctx.close();
}
{
  // v48.13: ปุ่ม "ส่ง" เลยขอบจอ iPad เฉพาะโหมดคนละครึ่ง — ข้อความ "ตอบแล้ว N/โควตา ข้อ"
  // ยาวกว่า "ข้อ X/Y" เดิม จนดันคอลัมน์ฝั่งขวากว้างเกิน 20vw (grid item min-width:auto)
  const IPAD = { width: 1024, height: 768 };
  const submitBtnBox = (page) => page.evaluate(() => {
    const el = document.getElementById('takeSubmitBtn');
    const r = el.getBoundingClientRect();
    return { right: r.right, viewportW: window.innerWidth, visible: r.width > 0 && r.right <= window.innerWidth };
  });
  const qNoWrapInfo = (page) => page.evaluate(() => {
    const el = document.getElementById('takeQNoWrap');
    return { text: el.textContent, parentStyle: el.parentElement.getAttribute('style') || '' };
  });

  const ctxIpad = await browser.newContext({ viewport: IPAD });
  const pageH = await ctxIpad.newPage();
  pageH.on('dialog', d => d.accept());
  await pageH.goto(BASE + '/index.html', { waitUntil: 'domcontentloaded' });
  await pageH.waitForTimeout(800);
  await pageH.evaluate((cache) => {
    sessionStorage.setItem('appSession', JSON.stringify({ role: 'teacher', name: 'Admin', ts: Date.now() }));
    Store._cloudLoaded = true;
    Store._cache = cache;
    document.getElementById('offlineBanner')?.remove();
  }, baseCache({
    exams: [mkExam('eIpad', 'ชุด iPad', 'คณิตศาสตร์', { questionCount: 25, durationSeconds: 1200 })],
    questions: { eIpad: mkQN(25) },
  }));
  await pageH.evaluate(() => navigate('take', { id: 'eIpad', takerName: 'เด็กipad', half: true }));
  await pageH.waitForTimeout(500);
  let boxH = await submitBtnBox(pageH);
  check('iPad overflow fix: half-mode submit button fully visible on-screen', boxH.visible, JSON.stringify(boxH));
  let infoH = await qNoWrapInfo(pageH);
  check('iPad overflow fix: half-mode div gets min-width:0/flex:1/overflow:hidden safety style', infoH.parentStyle.includes('min-width') && infoH.parentStyle.includes('flex'), infoH.parentStyle);
  await ctxIpad.close();

  // regression: timed mode at the SAME iPad width must be completely untouched
  const ctxIpadNormal = await browser.newContext({ viewport: IPAD });
  const pageN = await ctxIpadNormal.newPage();
  pageN.on('dialog', d => d.accept());
  await pageN.goto(BASE + '/index.html', { waitUntil: 'domcontentloaded' });
  await pageN.waitForTimeout(800);
  await pageN.evaluate((cache) => {
    sessionStorage.setItem('appSession', JSON.stringify({ role: 'teacher', name: 'Admin', ts: Date.now() }));
    Store._cloudLoaded = true;
    Store._cache = cache;
    document.getElementById('offlineBanner')?.remove();
  }, baseCache({
    exams: [mkExam('eIpadN', 'ชุด iPad ปกติ', 'คณิตศาสตร์', { questionCount: 40 })],
    questions: { eIpadN: mkQN(40) },
  }));
  await pageN.evaluate(() => navigate('take', { id: 'eIpadN', takerName: 'เด็กปกติ' }));
  await pageN.waitForTimeout(500);
  const boxN = await submitBtnBox(pageN);
  check('iPad overflow fix regression: timed mode submit button visible (baseline unaffected)', boxN.visible, JSON.stringify(boxN));
  const infoN = await qNoWrapInfo(pageN);
  check('iPad overflow fix regression: timed mode shows "ข้อ X / Y" unchanged, no inline style', infoN.text.trim() === 'ข้อ 1 / 40' && infoN.parentStyle === '', JSON.stringify(infoN));
  await ctxIpadNormal.close();
}

// ─────────────────────────────────────────────────────────────────
// Section L: โหมด "คนละครึ่ง" เฟส 2 (v48.15-v48.22, port จาก index_preview.html) —
// ทำครึ่งหลังต่อ, รวมเป็น attempt เดียวจริงตอนส่ง (ไม่สร้าง record คู่กันแบบเดิมอีกต่อไป),
// จุดอ่อนไม่นับซ้ำ, findPendingHalf2 ไม่เสนอทำต่อซ้ำถ้าส่งไปแล้ว, fallback ถ้าหาครึ่งแรกไม่เจอ,
// คำนวณคะแนนใหม่รองรับ half-mode
// ─────────────────────────────────────────────────────────────────
currentSection = 'halfMode2Merge';
async function stubMemeScore(page) {
  // MemeScore.show() เล่นแอนิเมชันที่รอโหลด CDN asset ซึ่งถูก sandbox บล็อกเสมอ — ถ้าไม่ stub
  // callback onClose (ที่ทำ navigate ไปหน้ารีวิว) จะไม่ถูกเรียกเลย ทดสอบต่อไม่ได้
  await page.evaluate(() => { MemeScore.show = (score, total, onClose) => { if (onClose) onClose(); }; });
}
{
  // ทำครึ่งแรกจริงผ่าน UI (q1 ผิด, q2 ถูก) แล้วกด "ทำครึ่งหลังต่อ" จริงจากหน้ารีวิว
  // ทำครึ่งหลัง (q3 ผิด, q4 ถูก) แล้วส่ง — ต้องรวมเป็น attempt เดียวจริง
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('eHM1', 'ชุด Merge', 'คณิตศาสตร์', { questionCount: 4 })],
      questions: { eHM1: mkQN(4) }, // correct: q1=A,q2=B,q3=C,q4=D
    }),
  });
  await stubMemeScore(page);
  await page.evaluate(() => navigate('take', { id: 'eHM1', takerName: 'เด็กmerge', half: true }));
  await page.waitForTimeout(400);
  await gotoQHalf(page, 0); await clickChoiceHalf(page, 'B'); // q1 wrong (correct A)
  await gotoQHalf(page, 1); await clickChoiceHalf(page, 'B'); // q2 right (correct B)
  await page.waitForTimeout(200);
  await page.evaluate(() => document.getElementById('takeSubmitBtn').click());
  await page.waitForFunction(() => window._currentPage === 'review', {}, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(300);

  const weakAfterHalf1 = await page.evaluate(() => WeaknessTracker.countWeaknessesByExam('เด็กmerge', 'eHM1'));
  check('จุดอ่อนหลังครึ่งแรก: นับ 1 ข้อ (q1 ผิด)', weakAfterHalf1 === 1, String(weakAfterHalf1));

  const att1Id = await page.evaluate(() => Store.load().attempts[0].id);
  await stubMemeScore(page); // initReview เพิ่ง re-render — override ใหม่กันโดนโหลดทับ
  await page.evaluate(() => document.getElementById('reviewHalf2Btn').click());
  await page.waitForFunction(() => window._currentPage === 'take', {}, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(300);
  const half2Nums = await page.evaluate(() => [...document.querySelectorAll('#takeNums .numBtn')].map(b => b.textContent.trim()));
  check('ครึ่งหลังมีแค่ 2 ข้อที่เหลือ (3,4)', half2Nums.length === 2 && half2Nums.includes('3') && half2Nums.includes('4'), JSON.stringify(half2Nums));

  await gotoQHalf(page, 0); await clickChoiceHalf(page, 'D'); // q3 wrong (correct C)
  await gotoQHalf(page, 1); await clickChoiceHalf(page, 'D'); // q4 right (correct D)
  await page.waitForTimeout(200);
  await stubMemeScore(page);
  await page.evaluate(() => document.getElementById('takeSubmitBtn').click());
  await page.waitForTimeout(500);

  const cacheAfter = await page.evaluate(() => Store._cache);
  check('รวมเป็น attempt เดียวจริงหลังส่งครึ่งหลัง (ไม่ใช่ 2 record)', cacheAfter.attempts.length === 1, JSON.stringify(cacheAfter.attempts.map(a => a.id)));
  const merged = cacheAfter.attempts[0];
  check('merge: id เดิมของครึ่งแรก, score=2/total=4 (halfQuota รวม), ไม่มี halfPart/parentAttemptId', merged.id === att1Id && merged.score === 2 && merged.total === 4 && merged.halfQuota === 4 && !merged.halfPart && !merged.parentAttemptId, JSON.stringify(merged));
  check('merge: มี half2SubmittedAt marker', !!merged.half2SubmittedAt, String(merged.half2SubmittedAt));
  check('merge: ทุกข้อ counted:true (ตอบครบแล้ว)', merged.perQuestion.every(p => p.counted === true), JSON.stringify(merged.perQuestion.map(p => p.counted)));

  const weakAfterHalf2 = await page.evaluate(() => WeaknessTracker.countWeaknessesByExam('เด็กmerge', 'eHM1'));
  check('จุดอ่อนหลังครึ่งหลัง: รวม 2 ข้อพอดี (q1,q3 ผิด) ไม่ใช่ 3 (ไม่นับ q1 ซ้ำ)', weakAfterHalf2 === 2, String(weakAfterHalf2));

  const pending = await page.evaluate(() => findPendingHalf2(Store.load(), 'eHM1', 'เด็กmerge'));
  check('findPendingHalf2 คืน null หลังทำครบแล้ว (ไม่เสนอทำต่อซ้ำ)', pending === null, JSON.stringify(pending));
  await ctx.close();
}
{
  // ตอบครึ่งหลังไม่ครบทุกข้อแล้วส่ง — findPendingHalf2 ต้องคืน null (marker เช็คตรงๆ ไม่ใช่
  // นับจำนวนข้อเหลือ ซึ่งจะยังไม่ใช่ 0 ในเคสนี้)
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('eHM2', 'ชุด Merge Incomplete', 'คณิตศาสตร์', { questionCount: 6 })],
      questions: { eHM2: mkQN(6) },
      attempts: [{
        id: 'attHM2', examId: 'eHM2', examTitle: 'ชุด Merge Incomplete', examSubject: 'คณิตศาสตร์',
        examType: 'mc', weighted: false, takerName: 'เด็กincomplete', halfMode: true, halfQuota: 3,
        startedAt: new Date(Date.now() - 60000).toISOString(), submittedAt: new Date(Date.now() - 30000).toISOString(),
        usedSeconds: 30, score: 3, total: 3, answers: { q1: 'A', q2: 'B', q3: 'C' },
        perQuestion: [
          { qid: 'q1', no: 1, chosen: 'A', correct: 'A', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
          { qid: 'q2', no: 2, chosen: 'B', correct: 'B', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
          { qid: 'q3', no: 3, chosen: 'C', correct: 'C', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
          { qid: 'q4', no: 4, chosen: null, correct: 'D', isCorrect: false, isFree: false, unsure: false, visited: false, elapsedMs: 0, changes: 0, counted: false },
          { qid: 'q5', no: 5, chosen: null, correct: 'A', isCorrect: false, isFree: false, unsure: false, visited: false, elapsedMs: 0, changes: 0, counted: false },
          { qid: 'q6', no: 6, chosen: null, correct: 'B', isCorrect: false, isFree: false, unsure: false, visited: false, elapsedMs: 0, changes: 0, counted: false },
        ],
        practiceMode: false, visitOrder: ['q1', 'q2', 'q3'], difficulty: 'develop', mood: null, feeling: null, prediction: null,
      }],
    }),
  });
  await stubMemeScore(page);
  await page.evaluate(() => navigate('take', { id: 'eHM2', takerName: 'เด็กincomplete', half2: true, qids: ['q4', 'q5', 'q6'], parentAttemptId: 'attHM2' }));
  await page.waitForTimeout(400);
  await gotoQHalf(page, 0); await clickChoiceHalf(page, 'D'); // ตอบแค่ q4 ข้อเดียว ทิ้ง q5,q6 ไว้
  await page.waitForTimeout(200);
  await page.evaluate(() => document.getElementById('takeSubmitBtn').click());
  await page.waitForTimeout(500);
  const mergedIncomplete = await page.evaluate(() => Store.load().attempts.find(a => a.id === 'attHM2'));
  check('merge สำเร็จแม้ตอบครึ่งหลังไม่ครบ (มี half2SubmittedAt)', !!mergedIncomplete.half2SubmittedAt, String(mergedIncomplete.half2SubmittedAt));
  const pendingIncomplete = await page.evaluate(() => findPendingHalf2(Store.load(), 'eHM2', 'เด็กincomplete'));
  check('findPendingHalf2 คืน null แม้ยังมีข้อเหลือ (ส่งไปแล้วจริง ไม่ควรเสนอทำต่อซ้ำ)', pendingIncomplete === null, JSON.stringify(pendingIncomplete));
  await ctx.close();
}
{
  // Fallback: parentAttemptId ชี้ไปหา attempt ที่ไม่มีจริง (โดนลบไปก่อนหน้า) — ต้องบันทึกเป็น
  // record แยกเหมือนพฤติกรรมเดิม ไม่ error ไม่ทำคำตอบหาย
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('eHM3', 'ชุด Merge Fallback', 'คณิตศาสตร์', { questionCount: 4 })],
      questions: { eHM3: mkQN(4) },
    }),
  });
  await stubMemeScore(page);
  await page.evaluate(() => navigate('take', { id: 'eHM3', takerName: 'เด็กfallback', half2: true, qids: ['q3', 'q4'], parentAttemptId: 'DELETED_NOT_REAL' }));
  await page.waitForTimeout(400);
  await gotoQHalf(page, 0); await clickChoiceHalf(page, 'C');
  await gotoQHalf(page, 1); await clickChoiceHalf(page, 'D');
  await page.waitForTimeout(200);
  await page.evaluate(() => document.getElementById('takeSubmitBtn').click());
  await page.waitForTimeout(500);
  const cacheFallback = await page.evaluate(() => Store._cache);
  check('fallback: parent ไม่เจอ -> บันทึกเป็น record แยก ไม่ทำคำตอบหาย', cacheFallback.attempts.length === 1 && cacheFallback.attempts[0].halfPart === 2 && cacheFallback.attempts[0].parentAttemptId === 'DELETED_NOT_REAL', JSON.stringify(cacheFallback.attempts[0]));
  await ctx.close();
}
{
  // ปุ่ม "คำนวณคะแนนใหม่" ต้องรองรับ attempt โหมดคนละครึ่งที่ merge แล้ว (total=halfQuota,
  // ไม่ใช่จำนวนข้อเต็มชุด) — ก่อนพอร์ตรอบนี้ production คำนวณผิดเพราะไม่รู้จัก halfMode เลย
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('eHM4', 'ชุด Recalc Half', 'คณิตศาสตร์', { questionCount: 4 })],
      questions: { eHM4: mkQN(4) }, // correct: q1=A,q2=B,q3=C,q4=D
      attempts: [{
        id: 'attHM4', examId: 'eHM4', examTitle: 'ชุด Recalc Half', examSubject: 'คณิตศาสตร์',
        examType: 'mc', weighted: false, takerName: 'เด็กrecalc', halfMode: true, halfQuota: 4,
        startedAt: new Date(Date.now() - 60000).toISOString(), submittedAt: new Date().toISOString(),
        usedSeconds: 60, score: 4, total: 4, answers: { q1: 'A', q2: 'B', q3: 'C', q4: 'D' },
        perQuestion: [
          { qid: 'q1', no: 1, chosen: 'A', correct: 'A', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
          { qid: 'q2', no: 2, chosen: 'B', correct: 'B', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
          { qid: 'q3', no: 3, chosen: 'C', correct: 'C', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
          { qid: 'q4', no: 4, chosen: 'D', correct: 'D', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
        ],
        practiceMode: false, visitOrder: ['q1', 'q2', 'q3', 'q4'], difficulty: 'develop', mood: null, feeling: null, prediction: null,
      }],
    }),
  });
  await page.evaluate(() => navigate('review', { attemptId: 'attHM4' }));
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    const s = Store.load();
    s.questions.eHM4.find(q => q.id === 'q1').correct = 'B'; // แก้เฉลย q1 จาก A เป็น B (ตอนนี้ตอบผิด)
    Store.save(s);
  });
  await page.evaluate(() => document.getElementById('reviewRecalcBtn').click());
  await page.waitForTimeout(400);
  const afterRecalc = await page.evaluate(() => Store.load().attempts.find(a => a.id === 'attHM4'));
  check('recalc รองรับ half-mode: total ยังเท่ากับ halfQuota เดิม (4) ไม่ใช่คำนวณผิด', afterRecalc.total === 4, String(afterRecalc.total));
  check('recalc รองรับ half-mode: score ลดเป็น 3/4 ถูกต้อง (q1 กลายเป็นผิดหลังแก้เฉลย)', afterRecalc.score === 3, String(afterRecalc.score));
  await ctx.close();
}
{
  // v48.15 port: cap halfQuota รวมที่จำนวนข้อจริงของชุด — ถ้าครึ่งแรกถูกส่งทั้งที่ตอบไม่ครบ
  // โควตาตัวเอง (เช่น timeout auto-submit) ข้อที่เหลือทั้งหมดจะกลายเป็นโควตาของครึ่งหลัง
  // รวมกันเกินจำนวนข้อทั้งชุดได้ถ้าไม่ cap
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('eHMQ', 'ชุด Quota Cap', 'คณิตศาสตร์', { questionCount: 4 })],
      questions: { eHMQ: mkQN(4) }, // correct: q1=A,q2=B,q3=C,q4=D
      attempts: [{
        id: 'attHMQ', examId: 'eHMQ', examTitle: 'ชุด Quota Cap', examSubject: 'คณิตศาสตร์',
        examType: 'mc', weighted: false, takerName: 'เด็กquota', halfMode: true, halfQuota: 2,
        startedAt: new Date(Date.now() - 60000).toISOString(), submittedAt: new Date(Date.now() - 30000).toISOString(),
        usedSeconds: 20, score: 1, total: 1, answers: { q1: 'A' },
        perQuestion: [
          { qid: 'q1', no: 1, chosen: 'A', correct: 'A', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
          { qid: 'q2', no: 2, chosen: null, correct: 'B', isCorrect: false, isFree: false, unsure: false, visited: false, elapsedMs: 0, changes: 0, counted: false },
          { qid: 'q3', no: 3, chosen: null, correct: 'C', isCorrect: false, isFree: false, unsure: false, visited: false, elapsedMs: 0, changes: 0, counted: false },
          { qid: 'q4', no: 4, chosen: null, correct: 'D', isCorrect: false, isFree: false, unsure: false, visited: false, elapsedMs: 0, changes: 0, counted: false },
        ],
        practiceMode: false, visitOrder: ['q1'], difficulty: 'develop', mood: null, feeling: null, prediction: null,
      }],
    }),
  });
  await stubMemeScore(page);
  await page.evaluate(() => navigate('take', { id: 'eHMQ', takerName: 'เด็กquota', half2: true, qids: ['q2', 'q3', 'q4'], parentAttemptId: 'attHMQ' }));
  await page.waitForTimeout(400);
  await gotoQHalf(page, 0); await clickChoiceHalf(page, 'B'); // q2 correct
  await gotoQHalf(page, 1); await clickChoiceHalf(page, 'C'); // q3 correct
  await gotoQHalf(page, 2); await clickChoiceHalf(page, 'D'); // q4 correct
  await page.waitForTimeout(200);
  await page.evaluate(() => document.getElementById('takeSubmitBtn').click());
  await page.waitForFunction(() => window._currentPage === 'review', {}, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(300);
  const mergedQuota = await page.evaluate(() => Store.load().attempts.find(a => a.id === 'attHMQ'));
  check('quota cap: halfQuota รวม (2+3=5) ถูก cap ที่จำนวนข้อจริง (4) ไม่ใช่ 5', mergedQuota.halfQuota === 4, String(mergedQuota.halfQuota));
  check('quota cap: total สอดคล้องกับ halfQuota ที่ cap แล้ว', mergedQuota.total === 4, String(mergedQuota.total));
  check('quota cap: score ถูกต้อง 4/4 (ทุกข้อตอบถูก)', mergedQuota.score === 4, String(mergedQuota.score));
  await ctx.close();
}
{
  // v48.15 port: unsure/elapsedMs ของครึ่งหลังต้องไม่หายหลัง merge — เดิมส่ง _parent.perQuestion
  // เก่าเป็น oldPerQuestion เพียงอย่างเดียว ทำให้ค่าจากครึ่งหลังที่เพิ่งตอบถูกทับด้วยค่าเก่า
  // (unsure:false) ของครึ่งแรกที่ยังไม่เคยแตะข้อพวกนี้เลย
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('eHMU', 'ชุด Metadata', 'คณิตศาสตร์', { questionCount: 4 })],
      questions: { eHMU: mkQN(4) },
      attempts: [{
        id: 'attHMU', examId: 'eHMU', examTitle: 'ชุด Metadata', examSubject: 'คณิตศาสตร์',
        examType: 'mc', weighted: false, takerName: 'เด็กmeta', halfMode: true, halfQuota: 2,
        startedAt: new Date(Date.now() - 60000).toISOString(), submittedAt: new Date(Date.now() - 30000).toISOString(),
        usedSeconds: 20, score: 2, total: 2, answers: { q1: 'A', q2: 'B' },
        perQuestion: [
          { qid: 'q1', no: 1, chosen: 'A', correct: 'A', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
          { qid: 'q2', no: 2, chosen: 'B', correct: 'B', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
          { qid: 'q3', no: 3, chosen: null, correct: 'C', isCorrect: false, isFree: false, unsure: false, visited: false, elapsedMs: 0, changes: 0, counted: false },
          { qid: 'q4', no: 4, chosen: null, correct: 'D', isCorrect: false, isFree: false, unsure: false, visited: false, elapsedMs: 0, changes: 0, counted: false },
        ],
        practiceMode: false, visitOrder: ['q1', 'q2'], difficulty: 'develop', mood: null, feeling: null, prediction: null,
      }],
    }),
  });
  await stubMemeScore(page);
  await page.evaluate(() => navigate('take', { id: 'eHMU', takerName: 'เด็กmeta', half2: true, qids: ['q3', 'q4'], parentAttemptId: 'attHMU' }));
  await page.waitForTimeout(400);
  await gotoQHalf(page, 0);
  await page.evaluate(() => document.getElementById('takeUnsureBtn').click()); // มาร์ค "ไม่แน่ใจ" ที่ q3
  await clickChoiceHalf(page, 'C'); // q3 correct
  await gotoQHalf(page, 1); await clickChoiceHalf(page, 'D'); // q4 correct
  await page.waitForTimeout(200);
  await page.evaluate(() => document.getElementById('takeSubmitBtn').click());
  await page.waitForFunction(() => window._currentPage === 'review', {}, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(300);
  const mergedMeta = await page.evaluate(() => Store.load().attempts.find(a => a.id === 'attHMU'));
  const q3pq = mergedMeta.perQuestion.find(p => p.qid === 'q3');
  check('metadata preservation: unsure ของ q3 (มาร์คไว้ตอนครึ่งหลัง) ไม่หายหลัง merge', q3pq && q3pq.unsure === true, JSON.stringify(q3pq));
  await ctx.close();
}
{
  // v48.15 port: ส่งครึ่งหลังไม่ครบทุกข้อ (ไม่ตอบข้อสุดท้าย) — เฉลยของข้อที่เหลือต้องไม่ถูกล็อก
  // ค้างถาวร (เดิมเช็ค !att.revealedAt ตรงๆ ซึ่งไม่มีทางเป็น true ได้อีกเลยหลัง half2SubmittedAt
  // ถูกตั้ง เพราะปุ่ม "ขอดูเฉลยเลย" หายไปแล้ว) — submit ด้วย role teacher ก่อน (ข้าม popup
  // ความรู้สึก/ทายคะแนนของ student ตอน submit) แล้วเปิด context ใหม่ role student เพื่อเช็ค UI จริง
  const examId = 'eHML';
  const cache = baseCache({
    exams: [mkExam(examId, 'ชุด Lockout', 'คณิตศาสตร์', { questionCount: 4 })],
    questions: { [examId]: mkQN(4) },
    attempts: [{
      id: 'attHML', examId, examTitle: 'ชุด Lockout', examSubject: 'คณิตศาสตร์',
      examType: 'mc', weighted: false, takerName: 'เด็กlock', halfMode: true, halfQuota: 2,
      startedAt: new Date(Date.now() - 60000).toISOString(), submittedAt: new Date(Date.now() - 30000).toISOString(),
      usedSeconds: 20, score: 2, total: 2, answers: { q1: 'A', q2: 'B' },
      perQuestion: [
        { qid: 'q1', no: 1, chosen: 'A', correct: 'A', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
        { qid: 'q2', no: 2, chosen: 'B', correct: 'B', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
        { qid: 'q3', no: 3, chosen: null, correct: 'C', isCorrect: false, isFree: false, unsure: false, visited: false, elapsedMs: 0, changes: 0, counted: false },
        { qid: 'q4', no: 4, chosen: null, correct: 'D', isCorrect: false, isFree: false, unsure: false, visited: false, elapsedMs: 0, changes: 0, counted: false },
      ],
      practiceMode: false, visitOrder: ['q1', 'q2'], difficulty: 'develop', mood: null, feeling: null, prediction: null,
    }],
  });
  const { ctx, page } = await newSeededPage({ cache }); // role teacher (default) — ข้าม postCheckIn popup
  await stubMemeScore(page);
  await page.evaluate((id) => navigate('take', { id, takerName: 'เด็กlock', half2: true, qids: ['q3', 'q4'], parentAttemptId: 'attHML' }), examId);
  await page.waitForTimeout(400);
  await gotoQHalf(page, 0); await clickChoiceHalf(page, 'C'); // ตอบแค่ q3 ทิ้ง q4 ไว้ไม่ตอบ
  await page.waitForTimeout(200);
  await page.evaluate(() => document.getElementById('takeSubmitBtn').click());
  await page.waitForTimeout(500);
  const finalCacheHML = await page.evaluate(() => Store._cache);
  await ctx.close();

  const { ctx: ctx2, page: page2 } = await newSeededPage({ role: 'student', name: 'เด็กlock', cache: finalCacheHML });
  await page2.evaluate(() => navigate('review', { attemptId: 'attHML' }));
  await page2.waitForTimeout(400);
  const q4Locked = await page2.evaluate(() => (document.getElementById('rq-4')?.textContent || '').includes('🔒'));
  check('lockout fix: ข้อที่ยังไม่ได้ตอบ (q4) ไม่ถูกล็อกเฉลยค้างหลังส่งครึ่งหลังไม่ครบ', !q4Locked, String(q4Locked));
  await ctx2.close();
}
{
  // v48.15 port: idempotent retry — Store.save ล้มเหลวรอบแรก (เช่น เน็ตหลุด) แล้วผู้ใช้กดส่งซ้ำ
  // ต้องไม่บวกทบ halfQuota/usedSeconds ซ้ำสอง (Store.load() คืน _cache ตัวจริง ทำให้ merge
  // mutate ไปแล้วก่อน save จะสำเร็จด้วยซ้ำ)
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('eHMR', 'ชุด Merge Retry', 'คณิตศาสตร์', { questionCount: 4 })],
      questions: { eHMR: mkQN(4) },
      attempts: [{
        id: 'attHMR', examId: 'eHMR', examTitle: 'ชุด Merge Retry', examSubject: 'คณิตศาสตร์',
        examType: 'mc', weighted: false, takerName: 'เด็กretry', halfMode: true, halfQuota: 2,
        startedAt: new Date(Date.now() - 60000).toISOString(), submittedAt: new Date(Date.now() - 30000).toISOString(),
        usedSeconds: 30, score: 2, total: 2, answers: { q1: 'A', q2: 'B' },
        perQuestion: [
          { qid: 'q1', no: 1, chosen: 'A', correct: 'A', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
          { qid: 'q2', no: 2, chosen: 'B', correct: 'B', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
          { qid: 'q3', no: 3, chosen: null, correct: 'C', isCorrect: false, isFree: false, unsure: false, visited: false, elapsedMs: 0, changes: 0, counted: false },
          { qid: 'q4', no: 4, chosen: null, correct: 'D', isCorrect: false, isFree: false, unsure: false, visited: false, elapsedMs: 0, changes: 0, counted: false },
        ],
        practiceMode: false, visitOrder: ['q1', 'q2'], difficulty: 'develop', mood: null, feeling: null, prediction: null,
      }],
    }),
  });
  await stubMemeScore(page);
  await page.evaluate(() => {
    window.__saveFailOnce = true;
    const _orig = Store.save.bind(Store);
    Store.save = (s) => {
      if (window.__saveFailOnce) { window.__saveFailOnce = false; return false; }
      return _orig(s);
    };
  });
  await page.evaluate(() => navigate('take', { id: 'eHMR', takerName: 'เด็กretry', half2: true, qids: ['q3', 'q4'], parentAttemptId: 'attHMR' }));
  await page.waitForTimeout(400);
  await gotoQHalf(page, 0); await clickChoiceHalf(page, 'C');
  await gotoQHalf(page, 1); await clickChoiceHalf(page, 'D');
  await page.waitForTimeout(200);
  await page.evaluate(() => document.getElementById('takeSubmitBtn').click());
  await page.waitForTimeout(400);
  const stillOnTake = await page.evaluate(() => window._currentPage === 'take');
  check('save ล้มเหลวรอบแรก: ยังอยู่หน้า take ไม่ navigate ไปรีวิว', stillOnTake, String(stillOnTake));
  const usedSecondsAfterFail = await page.evaluate(() => Store._cache.attempts.find(a => a.id === 'attHMR').usedSeconds);
  await page.evaluate(() => document.getElementById('takeSubmitBtn').click()); // retry
  await page.waitForFunction(() => window._currentPage === 'review', {}, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(300);
  const mergedRetry = await page.evaluate(() => Store.load().attempts.find(a => a.id === 'attHMR'));
  check('retry หลัง save ล้มเหลว: halfQuota ไม่บวกทบซ้ำ (cap ที่ 4 ไม่ใช่ 6)', mergedRetry.halfQuota === 4, String(mergedRetry.halfQuota));
  check('retry หลัง save ล้มเหลว: usedSeconds ไม่บวกทบซ้ำ (เท่าค่าหลัง fail รอบแรก)', mergedRetry.usedSeconds === usedSecondsAfterFail, `${usedSecondsAfterFail} -> ${mergedRetry.usedSeconds}`);
  await ctx.close();
}
{
  // v48.15 port: ครูเปิดรีวิวของนักเรียนที่ยังมี "ครึ่งหลัง" ค้างอยู่ แล้วกดปุ่ม "ทำครึ่งหลังต่อ"
  // ต้องเจอ confirm เตือนก่อนเสมอ (ปุ่มยังคลิกได้ตามที่ผู้ใช้เลือก ไม่ซ่อนปุ่ม) — กด cancel
  // ต้องไม่ navigate ไปหน้า take, กด confirm ต้อง navigate ไปได้ตามปกติ
  const { ctx, page } = await newSeededPage({
    role: 'teacher', name: 'ครู',
    cache: baseCache({
      exams: [mkExam('eHMT', 'ชุด Guard', 'คณิตศาสตร์', { questionCount: 2 })],
      questions: { eHMT: mkQN(2) }, // correct: q1=A,q2=B
      attempts: [{
        id: 'attHMT', examId: 'eHMT', examTitle: 'ชุด Guard', examSubject: 'คณิตศาสตร์',
        examType: 'mc', weighted: false, takerName: 'นักเรียนคนนี้', halfMode: true, halfQuota: 1,
        startedAt: new Date(Date.now() - 60000).toISOString(), submittedAt: new Date(Date.now() - 30000).toISOString(),
        usedSeconds: 10, score: 1, total: 1, answers: { q1: 'A' },
        perQuestion: [
          { qid: 'q1', no: 1, chosen: 'A', correct: 'A', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
          { qid: 'q2', no: 2, chosen: null, correct: 'B', isCorrect: false, isFree: false, unsure: false, visited: false, elapsedMs: 0, changes: 0, counted: false },
        ],
        practiceMode: false, visitOrder: ['q1'], difficulty: 'develop', mood: null, feeling: null, prediction: null,
      }],
    }),
  });
  await page.evaluate(() => navigate('review', { attemptId: 'attHMT' }));
  await page.waitForTimeout(300);
  let dialogMsg = null;
  page.removeAllListeners('dialog');
  page.on('dialog', d => { dialogMsg = d.message(); d.dismiss(); });
  await page.evaluate(() => document.getElementById('reviewHalf2Btn').click());
  await page.waitForTimeout(300);
  check('teacher guard: กดปุ่ม "ทำครึ่งหลังต่อ" เจอ confirm เตือนก่อนเสมอ', !!dialogMsg && dialogMsg.includes('ครึ่งหลัง'), String(dialogMsg));
  const stillReview = await page.evaluate(() => window._currentPage === 'review');
  check('teacher guard: กด cancel dialog ไม่ navigate ไปหน้า take', stillReview, String(stillReview));

  page.removeAllListeners('dialog');
  page.on('dialog', d => d.accept());
  await page.evaluate(() => document.getElementById('reviewHalf2Btn').click());
  await page.waitForFunction(() => window._currentPage === 'take', {}, { timeout: 5000 }).catch(() => {});
  const nowTake = await page.evaluate(() => window._currentPage);
  check('teacher guard: กด confirm แล้ว navigate ไปหน้า take ได้ตามปกติ', nowTake === 'take', String(nowTake));
  await ctx.close();
}
{
  // v48.15 port: recalc guard — ครูลบชุดคำถามเดิมแล้วสร้าง/import ใหม่ทั้งชุด (q.id เปลี่ยนหมด
  // ไม่ตรงกับ perQuestion เดิมของ attempt เลย) กด "คำนวณคะแนนใหม่" ต้องไม่ลบ perQuestion/score
  // เดิมทิ้งทั้งหมดเงียบๆ (เดิมจะได้ score 0 ทับของเก่าเพราะ qs2 กรองเหลือ [])
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('eHMG', 'ชุด Recalc Guard', 'คณิตศาสตร์', { questionCount: 4 })],
      questions: { eHMG: mkQN(4) },
      attempts: [{
        id: 'attHMG', examId: 'eHMG', examTitle: 'ชุด Recalc Guard', examSubject: 'คณิตศาสตร์',
        examType: 'mc', weighted: false, takerName: 'เด็กguard', halfMode: true, halfQuota: 4,
        startedAt: new Date(Date.now() - 60000).toISOString(), submittedAt: new Date().toISOString(),
        usedSeconds: 60, score: 4, total: 4, answers: { q1: 'A', q2: 'B', q3: 'C', q4: 'D' },
        perQuestion: [
          { qid: 'q1', no: 1, chosen: 'A', correct: 'A', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
          { qid: 'q2', no: 2, chosen: 'B', correct: 'B', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
          { qid: 'q3', no: 3, chosen: 'C', correct: 'C', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
          { qid: 'q4', no: 4, chosen: 'D', correct: 'D', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
        ],
        practiceMode: false, visitOrder: ['q1', 'q2', 'q3', 'q4'], difficulty: 'develop', mood: null, feeling: null, prediction: null,
      }],
    }),
  });
  await page.evaluate(() => navigate('review', { attemptId: 'attHMG' }));
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    const s = Store.load();
    // จำลองครูลบชุดคำถามเดิมแล้วสร้างใหม่ทั้งหมด — q.id เปลี่ยนไปหมด ไม่ตรงกับ perQuestion เดิมเลย
    s.questions.eHMG = [
      { id: 'newq1', no: 1, number: 1, correct: 'A', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
      { id: 'newq2', no: 2, number: 2, correct: 'B', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
      { id: 'newq3', no: 3, number: 3, correct: 'C', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
      { id: 'newq4', no: 4, number: 4, correct: 'D', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
    ];
    Store.save(s);
  });
  await page.evaluate(() => document.getElementById('reviewRecalcBtn').click());
  await page.waitForTimeout(400);
  const afterGuard = await page.evaluate(() => Store.load().attempts.find(a => a.id === 'attHMG'));
  const toastTextGuard = await page.evaluate(() => document.getElementById('toast')?.textContent || '');
  check('recalc guard: toast เตือนว่าคำนวณใหม่ไม่ได้ (qid ไม่ตรงกับชุดคำถามปัจจุบันทั้งหมด)', toastTextGuard.includes('คำนวณคะแนนใหม่ไม่ได้'), toastTextGuard);
  check('recalc guard: perQuestion เดิมไม่ถูกลบทิ้ง (ยังมีครบ 4 ข้อ)', Array.isArray(afterGuard.perQuestion) && afterGuard.perQuestion.length === 4, String(afterGuard.perQuestion?.length));
  check('recalc guard: score เดิมไม่ถูกรีเซ็ตเป็น 0', afterGuard.score === 4, String(afterGuard.score));
  await ctx.close();
}
{
  // v48.15 port (fix 8 regression): legacy paired record (2 attempt แยกกัน ผูกด้วย
  // parentAttemptId แบบเก่า) ต้องยังรวมเป็นการ์ดเดียวในแท็บ "คนละครึ่ง" ของหน้าสถิติ แม้เอา
  // mergeHalfModePairs ที่เรียกซ้ำ (ตอนสร้าง halfList) ออกไปแล้ว — เพราะ attempts ต้นทางถูก
  // merge ไปแล้วผ่าน timeFiltered ตั้งแต่ต้นทาง
  const { ctx, page } = await newSeededPage({
    role: 'teacher',
    cache: baseCache({
      exams: [mkExam('eHML8', 'ชุด Legacy Pair', 'คณิตศาสตร์', { questionCount: 4 })],
      questions: { eHML8: mkQN(4) },
      attempts: [
        {
          id: 'attL1', examId: 'eHML8', examTitle: 'ชุด Legacy Pair', examSubject: 'คณิตศาสตร์',
          examType: 'mc', weighted: false, takerName: 'เด็กlegacy', halfMode: true, halfQuota: 2,
          startedAt: new Date(Date.now() - 120000).toISOString(), submittedAt: new Date(Date.now() - 90000).toISOString(),
          usedSeconds: 30, score: 2, total: 2, answers: { q1: 'A', q2: 'B' },
          perQuestion: [
            { qid: 'q1', no: 1, chosen: 'A', correct: 'A', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
            { qid: 'q2', no: 2, chosen: 'B', correct: 'B', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
          ],
          practiceMode: false, visitOrder: ['q1', 'q2'], difficulty: 'develop', mood: null, feeling: null, prediction: null,
        },
        {
          id: 'attL2', examId: 'eHML8', examTitle: 'ชุด Legacy Pair', examSubject: 'คณิตศาสตร์',
          examType: 'mc', weighted: false, takerName: 'เด็กlegacy', halfMode: true, halfPart: 2, parentAttemptId: 'attL1', halfQuota: 2,
          startedAt: new Date(Date.now() - 60000).toISOString(), submittedAt: new Date(Date.now() - 30000).toISOString(),
          usedSeconds: 30, score: 2, total: 2, answers: { q3: 'C', q4: 'D' },
          perQuestion: [
            { qid: 'q3', no: 3, chosen: 'C', correct: 'C', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
            { qid: 'q4', no: 4, chosen: 'D', correct: 'D', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 0, changes: 0, counted: true },
          ],
          practiceMode: false, visitOrder: ['q3', 'q4'], difficulty: 'develop', mood: null, feeling: null, prediction: null,
        },
      ],
    }),
  });
  await page.evaluate(() => navigate('stats'));
  await page.waitForTimeout(400);
  await page.evaluate(() => document.querySelector('[data-tab="half"]')?.click());
  await page.waitForTimeout(300);
  const halfCardCount = await page.evaluate(() => document.querySelectorAll('#statsRows [data-review]').length);
  check('fix8 regression: legacy paired record ยังรวมเป็นการ์ดเดียวในแท็บคนละครึ่ง', halfCardCount === 1, String(halfCardCount));
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section: resumeCancel (v48.20) — กด "ยกเลิก" บน popup ชุดที่ทำค้างอยู่ ต้องไม่
// ทิ้งปุ่มลอย 📝 กระดาษทด / ✏️ ขีดเขียน PDF ค้างไว้ — เดิม navigate() ที่ถูกเรียกซ้อน
// (initTake → confirm → navigate('exams') ซ้อนเข้าไป) ทำให้เฟรมนอกทำต่อด้วยค่า page
// เก่าที่ค้างอยู่ แล้วสั่งโชว์ปุ่มกลับมาทับ hide ที่เฟรมในเพิ่งทำไป (ดู navigate() guard
// `if (_currentPage !== page) return;` และ pdfAnnotateHide() ที่เคลียร์ activeContainerId)
// ─────────────────────────────────────────────────────────────────
currentSection = 'resumeCancel';
{
  const cache = baseCache({
    exams: [mkExam('rcA', 'ชุด A', 'ภาษาไทย', { pdfUrl: 'about:blank' }), mkExam('rcB', 'ชุด B', 'ภาษาไทย', { pdfUrl: 'about:blank' })],
    questions: { rcA: mkQ(), rcB: mkQ() },
  });
  const { ctx, page } = await newSeededPage({ cache });

  await page.evaluate(() => navigate('take', { id: 'rcA', practice: true, takerName: 'ครู' }));
  await page.waitForTimeout(1300); // doStart() autostart (teacher, ไม่มี mood check-in) + autosave resume 1 รอบ
  const before = await page.evaluate(() => ({
    active: document.querySelector('.page.active')?.id,
    scratch: document.getElementById('scratchToggleBtn')?.classList.contains('visible') ?? null,
  }));
  check('resumeCancel: exam A เริ่มปกติ อยู่หน้า take + ปุ่มกระดาษทดโชว์', before.active === 'page-take' && before.scratch === true, JSON.stringify(before));

  // เริ่มชุด B ทับ (คนละชุดกับ resume ที่ save ไว้ของ A) → เจอ confirm → กด "ยกเลิก"
  const decline = await page.evaluate(() => {
    const orig = window.confirm;
    let msg = null;
    window.confirm = (m) => { msg = m; return false; };
    navigate('take', { id: 'rcB', practice: true, takerName: 'ครู' });
    window.confirm = orig;
    return {
      msg,
      active: document.querySelector('.page.active')?.id,
      scratch: document.getElementById('scratchToggleBtn')?.classList.contains('visible') ?? null,
      pen: document.getElementById('pdfAnnotateToggleBtn') ? getComputedStyle(document.getElementById('pdfAnnotateToggleBtn')).display : null,
    };
  });
  check('resumeCancel: confirm เตือนถูกชุด (A) ก่อนเริ่ม B', !!decline.msg && decline.msg.includes('ชุด A'), JSON.stringify(decline).slice(0, 150));
  check('resumeCancel: กดยกเลิกแล้วกลับหน้า exams', decline.active === 'page-exams', 'active=' + decline.active);
  check('resumeCancel: ปุ่มกระดาษทด 📝 ไม่โผล่ทันทีหลังยกเลิก', decline.scratch !== true, 'scratch=' + decline.scratch);
  check('resumeCancel: ปุ่มปากกา ✏️ ไม่โผล่ทันทีหลังยกเลิก', decline.pen !== 'block', 'pen=' + decline.pen);

  await page.waitForTimeout(1500); // กัน loadPdfOnce ของ exam B ที่ยิงไปก่อน confirm resolve ทีหลังแล้วเรียก pdfAnnotateInit ซ้ำ
  const after = await page.evaluate(() => ({
    scratch: document.getElementById('scratchToggleBtn')?.classList.contains('visible') ?? null,
    pen: document.getElementById('pdfAnnotateToggleBtn') ? getComputedStyle(document.getElementById('pdfAnnotateToggleBtn')).display : null,
  }));
  check('resumeCancel: ปุ่มไม่เด้งกลับมาทีหลัง (PDF โหลดช้า)', after.scratch !== true && after.pen !== 'block', JSON.stringify(after));
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section: backForwardNav (v48.51) — เดิมแอปไม่เคย pushState เลยสักจุด (navigate()
// แค่สลับ .active class) ทำให้ history.length ไม่ขยับ กด back จึงไม่มีอะไรให้กลับ
// ภายในแอปจริงๆ — บนบางอุปกรณ์/บริบทเบราว์เซอร์ตัดสินใจ reload ทั้งหน้าใหม่แทน ซึ่ง
// พลาดจังหวะเช็ค session แล้วโผล่หน้า login (บั๊กที่ผู้ใช้รายงาน) แก้ด้วยการเพิ่ม
// pushState/popstate wrapper ชั้นที่ 3 ต่อจาก wrapper savePageState เดิม — ต้องเช็ค
// ด้วยว่าออกจาก take/practice กลางคันผ่าน back ยังผ่าน confirm + savePracticeSession
// เหมือนกดปุ่ม exit เอง ไม่ข้าม safety logic เดิมไปเฉยๆ
// ─────────────────────────────────────────────────────────────────
currentSection = 'backForwardNav';
{
  // 1+2: back/forward ระหว่างหน้าธรรมดา
  {
    const { ctx, page } = await newSeededPage({ cache: baseCache() });
    await page.evaluate(() => navigate('exams', {}));
    await page.evaluate(() => navigate('stats', {}));
    const histLen = await page.evaluate(() => history.length);
    check('backForwardNav: history.length ขยับขึ้นตาม navigate (pushState ทำงาน)', histLen >= 3, 'len=' + histLen);

    await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.waitForTimeout(300);
    const afterBack = await page.evaluate(() => ({ active: document.querySelector('.page.active')?.id, loggedIn: Auth.isLoggedIn() }));
    check('backForwardNav: back จาก stats กลับไป exams (ไม่ใช่ blank/login)',
      afterBack.active === 'page-exams' && afterBack.loggedIn === true, JSON.stringify(afterBack));

    await page.goForward({ waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.waitForTimeout(300);
    const afterFwd = await page.evaluate(() => document.querySelector('.page.active')?.id);
    check('backForwardNav: forward กลับไป stats', afterFwd === 'page-stats', 'active=' + afterFwd);
    await ctx.close();
  }

  // 3+4: back กลางข้อสอบ (take) ต้องผ่าน confirm เดียวกับปุ่ม "ออกจากการทำข้อสอบ"
  {
    const cache = baseCache({
      exams: [mkExam('bkA', 'ชุด Back', 'ภาษาไทย', { pdfUrl: 'about:blank' })],
      questions: { bkA: mkQ() },
    });
    const { ctx, page } = await newSeededPage({ cache });
    await page.evaluate(() => navigate('take', { id: 'bkA', practice: true, takerName: 'ครู' }));
    await page.waitForTimeout(1300);
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('#takeChoices .choice')].find(el => el.textContent.trim() === 'ก');
      if (btn) btn.click();
    });

    // stub confirm ต้องคงอยู่ข้าม wait เพราะ history.back() ยิง popstate แบบ async
    await page.evaluate(() => {
      window._testConfirmMsg = null;
      window._origConfirm = window.confirm;
      window.confirm = (m) => { window._testConfirmMsg = m; return false; };
      history.back();
    });
    await page.waitForTimeout(500);
    const declineResult = await page.evaluate(() => {
      const r = {
        confirmMsg: window._testConfirmMsg,
        active: document.querySelector('.page.active')?.id,
        chosen: [...document.querySelectorAll('#takeChoices .choice')].find(el => el.classList.contains('active'))?.textContent?.trim(),
      };
      window.confirm = window._origConfirm;
      return r;
    });
    check('backForwardNav: back กลางข้อสอบ + ยกเลิก confirm → ยังอยู่หน้า take, คำตอบไม่หาย',
      !!declineResult.confirmMsg && declineResult.confirmMsg.includes('ออกจากการทำข้อสอบ') &&
      declineResult.active === 'page-take' && declineResult.chosen === 'ก', JSON.stringify(declineResult));

    await page.evaluate(() => {
      window._testConfirmMsg = null;
      window._origConfirm = window.confirm;
      window.confirm = (m) => { window._testConfirmMsg = m; return true; };
      history.back();
    });
    await page.waitForTimeout(500);
    const confirmResult = await page.evaluate(() => {
      const r = { confirmMsg: window._testConfirmMsg, active: document.querySelector('.page.active')?.id };
      window.confirm = window._origConfirm;
      return r;
    });
    check('backForwardNav: back กลางข้อสอบ + ยืนยัน confirm → ออกไปหน้า exams',
      !!confirmResult.confirmMsg && confirmResult.active === 'page-exams', JSON.stringify(confirmResult));
    await ctx.close();
  }

  // 5: back กลางแบบฝึกหัด (practice) — savePracticeSession ต้องถูกเรียกจริง ไม่ใช่แค่
  // ข้าม confirm ไปเฉยๆ (ข้อมูลที่ทำค้างจะหายจริงถ้า wrapper ไม่ผ่านปุ่ม exit เดิม)
  {
    const cache = baseCache({
      exams: [mkExam('bkP', 'ชุด Practice Back', 'คณิตศาสตร์', { pdfUrl: 'about:blank' })],
      questions: { bkP: mkQ() },
    });
    const { ctx, page } = await newSeededPage({ role: 'student', name: 'เด็กแบ็ก', cache });
    await page.evaluate(() => WeaknessTracker.updateWeaknessAfterSubmit({
      takerName: 'เด็กแบ็ก', examId: 'bkP', examTitle: 'ชุด Practice Back', examSubject: 'คณิตศาสตร์',
      submittedAt: new Date().toISOString(),
      perQuestion: [{ no: 1, isCorrect: false }],
    }));
    await page.evaluate(() => navigate('practice', { examId: 'bkP' }));
    await page.waitForTimeout(500);
    await page.evaluate(() => {
      _pracState.answers.push({ questionNo: 1, isCorrect: true, chosen: 'A', correct: 'A', tags: [], subTags: [], topic: null });
    });
    const attemptsBefore = await page.evaluate(() => Store.load().attempts.length);
    await page.evaluate(() => {
      window._origConfirm = window.confirm;
      window.confirm = () => true;
      history.back();
    });
    await page.waitForTimeout(500);
    const result = await page.evaluate(() => {
      const r = {
        active: document.querySelector('.page.active')?.id,
        attemptsAfter: Store.load().attempts.length,
        lastAttemptMode: Store.load().attempts[0]?.mode,
      };
      window.confirm = window._origConfirm;
      return r;
    });
    check('backForwardNav: back กลางแบบฝึกหัด (มีคำตอบ) + ยืนยัน → savePracticeSession ถูกเรียกจริง',
      result.attemptsAfter === attemptsBefore + 1 && result.lastAttemptMode === 'weakness_practice' && result.active === 'page-exams',
      JSON.stringify({ attemptsBefore, ...result }));
    await ctx.close();
  }

  // 6: popstate ด้วย state เพี้ยน (หน้าไม่มีจริง) ต้อง fallback ไม่ใช่จอว่างเปล่า
  {
    const { ctx, page } = await newSeededPage({ cache: baseCache() });
    await page.evaluate(() => navigate('exams', {}));
    await page.evaluate(() => {
      window.dispatchEvent(new PopStateEvent('popstate', { state: { page: 'nonexistent_page_xyz', params: {} } }));
    });
    await page.waitForTimeout(300);
    const result = await page.evaluate(() => document.querySelector('.page.active')?.id);
    check('backForwardNav: popstate state เพี้ยน (หน้าไม่มีจริง) → fallback ไป home ไม่ใช่จอว่าง', result === 'page-home', 'active=' + result);
    await ctx.close();
  }

  // 7: soft-refresh (navigate() ซ้ำด้วย page/params เดิม เช่นจาก Firestore realtime
  // listener) ต้องไม่ push history ซ้ำ (v48.52) — ของเดิมพองด้วย entry ซ้ำทุกครั้งที่
  // cloud data เปลี่ยนแม้ page จะไม่เปลี่ยนเลย ทำให้กด back แค่ 1-2 ครั้งไหลทะลุกลับไป
  // ถึง entry เก่าๆ ได้ง่ายกว่าที่ควร
  {
    const { ctx, page } = await newSeededPage({ cache: baseCache() });
    await page.evaluate(() => navigate('exams', {}));
    const lenAfterFirst = await page.evaluate(() => history.length);
    await page.evaluate(() => { navigate('exams', {}); navigate('exams', {}); navigate('exams', {}); });
    const lenAfterRefresh = await page.evaluate(() => history.length);
    check('backForwardNav: soft-refresh ซ้ำด้วย page/params เดิม → history.length ไม่ขยับเพิ่ม',
      lenAfterRefresh === lenAfterFirst, `before=${lenAfterFirst} after=${lenAfterRefresh}`);

    await page.evaluate(() => navigate('stats', {}));
    const lenAfterRealNav = await page.evaluate(() => history.length);
    check('backForwardNav: navigate ไปหน้าอื่นจริง (ไม่ใช่ soft-refresh) → history.length ยังขยับปกติ',
      lenAfterRealNav === lenAfterRefresh + 1, `after=${lenAfterRealNav}`);
    await ctx.close();
  }

  // 8: entry เก่า {page:'login'} (จากตอนบูตแอปก่อน auth) ต้องไม่โผล่ทับหน้าจอทั้งที่
  // ยัง login อยู่จริง (v48.52)
  {
    const { ctx, page } = await newSeededPage({ cache: baseCache() });
    await page.evaluate(() => { history.pushState({ page: 'login', params: {} }, '', location.href); });
    await page.evaluate(() => navigate('home', {}));
    await page.evaluate(() => navigate('exams', {}));
    await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.waitForTimeout(300);
    await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.waitForTimeout(300);
    const result = await page.evaluate(() => ({ active: document.querySelector('.page.active')?.id, loggedIn: Auth.isLoggedIn() }));
    check('backForwardNav: back ไปเจอ entry {page:login} เก่าทั้งที่ยัง login อยู่จริง → ได้ page-home ไม่ใช่ page-login',
      result.active === 'page-home' && result.loggedIn === true, JSON.stringify(result));
    await ctx.close();
  }

  // 9: Auth.login() ต้อง await claimSession ก่อนเรียก listenSession เสมอ (v48.52) —
  // เดิมยิงพร้อมกัน (fire-and-forget) ทำให้ listener อาจเห็น token เก่าจาก cache
  // ก่อนเขียนเสร็จ แล้วเข้าใจผิดว่าโดนเครื่องอื่น kick ทั้งที่เป็น timing ของตัวเอง
  {
    const { ctx, page } = await newSeededPage({ cache: baseCache({ members: [{ pin: '311257', name: 'เด็กทดสอบ' }] }) });
    const order = await page.evaluate(async () => {
      const calls = [];
      let resolveClaim;
      const claimPromise = new Promise(r => { resolveClaim = r; });
      FirebaseSync.ready = () => true;
      FirebaseSync.claimSession = () => { calls.push('claimSession:start'); return claimPromise.then(() => calls.push('claimSession:resolved')); };
      FirebaseSync.listenSession = () => { calls.push('listenSession:attached'); };
      Auth.login('311257');
      await new Promise(r => setTimeout(r, 1050));
      const beforeResolve = [...calls];
      resolveClaim();
      await new Promise(r => setTimeout(r, 50));
      return { beforeResolve, afterResolve: [...calls] };
    });
    check('backForwardNav: Auth.login() await claimSession ก่อนแนบ listenSession เสมอ',
      JSON.stringify(order.beforeResolve) === JSON.stringify(['claimSession:start']) &&
      JSON.stringify(order.afterResolve) === JSON.stringify(['claimSession:start', 'claimSession:resolved', 'listenSession:attached']),
      JSON.stringify(order));
    await ctx.close();
  }

  // 10: Auth.login() ด้วย PIN admin (ค่าคงที่ ADMIN_PIN ใช้ร่วมกันทุกอุปกรณ์) ต้องไม่
  // เรียก claimSession/listenSession เลย (v48.53) — เดิม feature "kick session ซ้ำ PIN"
  // ตั้งใจไว้เฉพาะนักเรียน (PIN ไม่ซ้ำกัน) แต่โค้ดจริงลืมเช็ค role ทำให้ admin ทุกเครื่อง
  // ที่ login ด้วย PIN เดียวกัน "kick" กันเองข้ามอุปกรณ์ทั้งที่เป็นคนเดียวกัน
  {
    const { ctx, page } = await newSeededPage({ cache: baseCache() });
    const result = await page.evaluate(async () => {
      const calls = [];
      FirebaseSync.ready = () => true;
      FirebaseSync.claimSession = () => { calls.push('claimSession'); return Promise.resolve(); };
      FirebaseSync.listenSession = () => { calls.push('listenSession'); };
      const role = Auth.login('134140');
      await new Promise(r => setTimeout(r, 1050));
      return { role, calls };
    });
    check('backForwardNav: Auth.login(PIN admin) → claimSession/listenSession ไม่ถูกเรียกเลย',
      result.role === 'teacher' && result.calls.length === 0, JSON.stringify(result));
    await ctx.close();
  }

  // 11: Auth.login() ด้วย PIN นักเรียน (ไม่ซ้ำกัน) ยังต้อง claim/listen ตามเดิม (v48.53
  // — ยืนยันว่า fix ข้างบนจำกัดเฉพาะ role teacher จริง ไม่กระทบพฤติกรรมนักเรียน)
  {
    const { ctx, page } = await newSeededPage({ cache: baseCache({ members: [{ pin: '311257', name: 'เด็กทดสอบ' }] }) });
    const order = await page.evaluate(async () => {
      const calls = [];
      let resolveClaim;
      const claimPromise = new Promise(r => { resolveClaim = r; });
      FirebaseSync.ready = () => true;
      FirebaseSync.claimSession = () => { calls.push('claimSession:start'); return claimPromise.then(() => calls.push('claimSession:resolved')); };
      FirebaseSync.listenSession = () => { calls.push('listenSession:attached'); };
      const role = Auth.login('311257');
      await new Promise(r => setTimeout(r, 1050));
      const beforeResolve = [...calls];
      resolveClaim();
      await new Promise(r => setTimeout(r, 50));
      return { role, beforeResolve, afterResolve: [...calls] };
    });
    check('backForwardNav: Auth.login(PIN นักเรียน) → ยัง claim/listen ตามเดิม (ไม่กระทบ)',
      order.role === 'student' &&
      JSON.stringify(order.beforeResolve) === JSON.stringify(['claimSession:start']) &&
      JSON.stringify(order.afterResolve) === JSON.stringify(['claimSession:start', 'claimSession:resolved', 'listenSession:attached']),
      JSON.stringify(order));
    await ctx.close();
  }
}

// ─────────────────────────────────────────────────────────────────
// Section: takeChoicesLayout (v48.20) — แถบ ก ข ค ง ฝั่งขวาต้องไม่ถูกแถบหัวข้อ
// (position:fixed หลัง _liftTakeStickyBars) ทับด้านบน บน desktop/iPad landscape
// เดิม padding-top ชดเชยถูกวัด "ครั้งเดียว" ตอน lift — ถ้า flag sbLifted หลุดไปทั้งที่
// แถบยัง fixed อยู่ (เช่น หมุนจอ/resize รัวๆ) รอบถัดไปจะหาแถบในเพนไม่เจอ (ย้ายไปแล้ว)
// เลยไม่ตั้ง padding ใหม่ → แถบทับ ก ข ค ง ถาวร (.takeRight เป็น overflow:hidden
// scroll ขึ้นไปดูส่วนที่ถูกทับไม่ได้เลย) ดู _syncLiftedSbPadding + ResizeObserver
// ─────────────────────────────────────────────────────────────────
currentSection = 'takeChoicesLayout';
{
  const cache = baseCache({
    exams: [mkExam('layE1', 'ชุด Layout', 'ภาษาไทย', { pdfUrl: 'about:blank' })],
    questions: { layE1: mkQ() },
  });
  const { ctx, page } = await newSeededPage({ cache, viewport: { width: 1180, height: 820 } });

  const GEO = () => {
    const sbR = document.querySelector('#page-take .lifted-sb-right');
    const block = document.querySelector('#page-take .takeChoicesBlock');
    const choice = document.querySelector('#page-take #takeChoices .choice');
    return {
      overlap: (sbR && block) ? +(sbR.getBoundingClientRect().bottom - block.getBoundingClientRect().top).toFixed(1) : null,
      choiceH: choice ? +choice.getBoundingClientRect().height.toFixed(1) : null,
    };
  };

  await page.evaluate(() => navigate('take', { id: 'layE1', practice: true, takerName: 'ครู' }));
  await page.waitForTimeout(700);
  const g1 = await page.evaluate(GEO);
  check('takeChoicesLayout: ปกติ แถบไม่ทับ ก ข ค ง', g1.overlap === 0, JSON.stringify(g1));
  check('takeChoicesLayout: ปกติ ปุ่มเต็มความสูง (ไม่ถูกบีบ)', g1.choiceH !== null && g1.choiceH >= 50, JSON.stringify(g1));

  // จำลอง flag sbLifted หลุดทั้งที่แถบยัง position:fixed อยู่ แล้วให้ lift รอบใหม่ทำงาน
  // (เคสที่ทำให้บั๊กเกิดจริง — เดิมรอบใหม่จะหาแถบในเพนไม่เจอแล้วไม่ตั้ง padding เลย)
  await page.evaluate(() => {
    const root = document.getElementById('page-take');
    delete root.dataset.sbLifted;
    root.querySelector('.takeRight').style.paddingTop = '';
    root.querySelector('.takeLeft').style.paddingTop = '';
    _liftTakeStickyBars('take');
  });
  await page.waitForTimeout(300);
  const g2 = await page.evaluate(GEO);
  check('takeChoicesLayout: flag sbLifted หลุดแล้ว lift ใหม่ยังกู้ padding ได้ถูก', g2.overlap === 0, JSON.stringify(g2));

  // แถบหัวข้อสูงขึ้นทีหลัง (เช่น ข้อความยาวขึ้น) → ResizeObserver ต้องปรับ padding ตามทัน
  await page.evaluate(() => {
    document.querySelector('#page-take .lifted-sb-right > div')?.insertAdjacentHTML(
      'beforeend', '<div style="font-size:20px;line-height:2.4;">บรรทัดเพิ่ม</div>');
  });
  await page.waitForTimeout(400);
  const g3 = await page.evaluate(GEO);
  check('takeChoicesLayout: แถบสูงขึ้นทีหลัง padding ตามทัน (ResizeObserver)', g3.overlap === 0, JSON.stringify(g3));
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section: penViewportSync (v48.21) — ปุ่มปากกา ✏️ หายตอนหมุนจอ/สลับ Split View
// เดิม resize handler เชื่อ MQ.matches ทันทีทุก event → บน iPad ที่รายงานขนาดจอไม่ตรงกัน
// ชั่วขณะ (log จริง 5/9: MQ.matches=false ทั้งที่ innerWidth=1180) จะ teardown ทิ้งกลางคัน
// = ลบลายเส้นถาวร + ซ่อนปุ่ม แล้วไม่ฟื้นเอง ต้องออก-เข้าข้อสอบใหม่
// หมายเหตุ: ตัว desync จริงจำลองใน Chromium ไม่ได้ (MQ กับ innerWidth ตรงกันเสมอ) —
// ที่เทสต์ได้คือ "ทางฟื้นปุ่มที่ซ่อนค้าง" + "จอแคบจริงยัง teardown เหมือนเดิม" + debounce
// ─────────────────────────────────────────────────────────────────
currentSection = 'penViewportSync';
{
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('pv1', 'เลข ชุด pv', 'คณิตศาสตร์', { questionCount: 2, pdfUrl: 'https://x/pv1.pdf' })],
      questions: { pv1: mkQ() },
    }),
    viewport: { width: 1280, height: 900 },
  });
  await page.evaluate(() => navigate('take', { id: 'pv1' }));
  await page.waitForTimeout(500);
  // fabricate PDF-page DOM เหมือน section scratchpad (sandbox ไม่มี PDF.js จริง)
  await page.evaluate(() => {
    const container = document.getElementById('takePdfViewer');
    container.innerHTML = '';
    const wrapper = document.createElement('div');
    wrapper.id = 'takePdfViewer-page-1';
    const canvas = document.createElement('canvas');
    canvas.width = 600; canvas.height = 800;
    wrapper.appendChild(canvas);
    container.appendChild(wrapper);
    window.pdfAnnotateInit('takePdfViewer');
  });
  await page.waitForTimeout(300);
  const penDisplay = () => page.evaluate(() => {
    const b = document.getElementById('pdfAnnotateToggleBtn');
    return b ? getComputedStyle(b).display : null;
  });
  check('penViewportSync: ปุ่มปากกาโชว์ปกติตอนจอกว้าง', (await penDisplay()) === 'block', String(await penDisplay()));

  // ปุ่มถูกซ่อนค้าง (จำลองผลจาก teardown รอบก่อน) → resize ตอนจอกว้าง ต้องฟื้นเอง
  await page.evaluate(() => { document.getElementById('pdfAnnotateToggleBtn').style.display = 'none'; });
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  await page.waitForTimeout(600); // > debounce 300ms
  check('penViewportSync: ปุ่มที่ซ่อนค้างฟื้นเองหลัง resize (ไม่ต้องออก-เข้าใหม่)',
    (await penDisplay()) === 'block', String(await penDisplay()));

  // ยิง resize รัวๆ ต้องไม่พังและจบที่สถานะถูกต้อง (debounce รวบเป็นรอบเดียว)
  await page.evaluate(() => { for (let i = 0; i < 12; i++) window.dispatchEvent(new Event('resize')); });
  await page.waitForTimeout(600);
  check('penViewportSync: ยิง resize รัวๆ แล้วสถานะยังถูกต้อง', (await penDisplay()) === 'block', String(await penDisplay()));

  // จอแคบจริง (< 901px) ต้องยัง teardown + ซ่อนปุ่มเหมือนเดิม — พฤติกรรมเดิมห้ามเสีย
  await page.setViewportSize({ width: 820, height: 1100 });
  await page.waitForTimeout(700);
  check('penViewportSync: จอแคบจริงยังซ่อนปุ่ม/teardown ตามเดิม', (await penDisplay()) === 'none', String(await penDisplay()));

  // กลับมากว้าง → ต้องสร้างใหม่ + โชว์ปุ่มเอง
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => {
    const container = document.getElementById('takePdfViewer');
    if (!container.querySelector('[id^="takePdfViewer-page-"]')) {
      const wrapper = document.createElement('div');
      wrapper.id = 'takePdfViewer-page-1';
      const canvas = document.createElement('canvas');
      canvas.width = 600; canvas.height = 800;
      wrapper.appendChild(canvas);
      container.appendChild(wrapper);
    }
  });
  await page.waitForTimeout(700);
  check('penViewportSync: จอกลับมากว้างแล้วปุ่มกลับมาเอง', (await penDisplay()) === 'block', String(await penDisplay()));
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section: backfillAttempt (v48.22) — "บันทึกผลย้อนหลัง" กรอกคำตอบข้อสอบที่เคยทำ
// มาก่อนบนกระดาษ (ก่อนถูกแปลงเป็น PDF เข้าระบบ) ให้เข้าสถิติ/จุดอ่อนได้เหมือนทำจริง
// แต่ต้องไม่นับ gamification/streak/lineNotify (ตกลงกับผู้ใช้ไว้ตั้งแต่ต้น)
// ─────────────────────────────────────────────────────────────────
currentSection = 'backfillAttempt';
{
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('bf1', 'ชุดทดสอบย้อนหลัง', 'คณิตศาสตร์', { questionCount: 3 })],
      questions: { bf1: [
        { id: 'q1', no: 1, number: 1, correct: 'A', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
        { id: 'q2', no: 2, number: 2, correct: 'B', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
        { id: 'q3', no: 3, number: 3, correct: 'C', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
      ] },
      members: [{ pin: '311257', name: 'เด็กย้อนหลัง' }],
    }),
  });
  await page.evaluate(() => {
    window._spyLineNotify = 0;
    const origLine = window.lineNotify;
    window.lineNotify = function (...args) { window._spyLineNotify++; return origLine?.apply(this, args); };
  });
  await page.evaluate(() => navigate('admin_exams', {}));
  await page.waitForTimeout(400);
  await page.evaluate(() => document.getElementById('offlineBanner')?.remove());

  check('backfillAttempt: ปุ่ม "📝 ย้อนหลัง" โผล่ในแถวข้อสอบ',
    await page.evaluate(() => !!document.querySelector('[data-backfill="bf1"]')));

  // ตารางไม่ล้นแนวนอน (v48.22 table-layout:fixed แก้ header/ปุ่มไม่ตรงกัน)
  const tableFit = await page.evaluate(() => {
    const wrap = document.querySelector('#page-admin_exams .tableWrap');
    return wrap ? { scrollWidth: wrap.scrollWidth, clientWidth: wrap.clientWidth } : null;
  });
  check('backfillAttempt: ตาราง admin_exams ไม่ล้นแนวนอน', tableFit && tableFit.scrollWidth <= tableFit.clientWidth + 1, JSON.stringify(tableFit));

  await page.evaluate(() => document.querySelector('[data-backfill="bf1"]').click());
  await page.waitForTimeout(300);
  check('backfillAttempt: เปิด modal สำเร็จ พร้อมแถวคำถามครบ 3 ข้อ',
    (await page.evaluate(() => document.getElementById('backfillModal').classList.contains('show'))) &&
    (await page.evaluate(() => document.querySelectorAll('#backfillRows .correctBtns').length)) === 3);

  // เลือกคำตอบ q1=A(ถูก) แล้วกดซ้ำต้องยกเลิก (deselect)
  await page.evaluate(() => document.querySelector('.correctBtns[data-qid="q1"] .correctBtn[data-val="A"]').click());
  const selAfterFirst = await page.evaluate(() => document.querySelector('.correctBtns[data-qid="q1"] .correctBtn[data-val="A"]').classList.contains('selected'));
  await page.evaluate(() => document.querySelector('.correctBtns[data-qid="q1"] .correctBtn[data-val="A"]').click());
  const selAfterSecond = await page.evaluate(() => document.querySelector('.correctBtns[data-qid="q1"] .correctBtn[data-val="A"]').classList.contains('selected'));
  check('backfillAttempt: กดปุ่มตอบซ้ำ = ยกเลิกคำตอบ (deselect)', selAfterFirst === true && selAfterSecond === false);

  // v48.26: เลือกคำตอบถูก/ผิด → ปุ่มไฮไลท์เขียว/แดงทันที (ไม่ต้องรอบันทึก/อ่านป้ายเฉลยเทียบเอง)
  await page.evaluate(() => document.querySelector('.correctBtns[data-qid="q1"] .correctBtn[data-val="A"]').click()); // q1 correct=A
  const rightBg = await page.evaluate(() => document.querySelector('.correctBtns[data-qid="q1"] .correctBtn[data-val="A"]').style.background);
  check('backfillAttempt: เลือกคำตอบถูกไฮไลท์เขียวทันที', rightBg === 'rgb(240, 253, 244)', rightBg);
  await page.evaluate(() => document.querySelector('.correctBtns[data-qid="q1"] .correctBtn[data-val="B"]').click()); // เปลี่ยนเป็นผิด
  const wrongBg = await page.evaluate(() => document.querySelector('.correctBtns[data-qid="q1"] .correctBtn[data-val="B"]').style.background);
  check('backfillAttempt: เลือกคำตอบผิดไฮไลท์แดงทันที', wrongBg === 'rgb(254, 242, 242)', wrongBg);

  // ตอบจริง: q1=A(ถูก), q2=A(ผิด, เฉลยจริง B, มาร์คไม่แน่ใจ), q3=C(ถูก), q3 ไม่ตอบไม่ได้ตั้งใจ
  await page.evaluate(() => {
    document.querySelector('.correctBtns[data-qid="q1"] .correctBtn[data-val="A"]').click();
    document.querySelector('.correctBtns[data-qid="q2"] .correctBtn[data-val="A"]').click();
    document.querySelector('.correctBtns[data-qid="q3"] .correctBtn[data-val="C"]').click();
    document.querySelector('[data-unsure="q2"]').click();
  });
  const liveScore = await page.evaluate(() => document.getElementById('backfillScoreLive').textContent);
  check('backfillAttempt: คะแนนพรีวิวสดถูกต้อง (คาด 2/3)', liveScore.includes('2/3'), liveScore);

  const pastDate = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
  await page.evaluate((d) => {
    document.getElementById('backfillTaker').value = 'เด็กย้อนหลัง';
    document.getElementById('backfillDate').value = d;
  }, pastDate);

  // v48.23: confirm() ยืนยันคะแนนก่อนบันทึกจริง — กด "ยกเลิก" ต้องไม่บันทึก, modal ยังเปิด
  page.removeAllListeners('dialog'); // newSeededPage ตั้ง auto-accept ไว้ default — ปิดก่อนคุมเองในเคสนี้
  let cancelDialogMsg = '';
  page.once('dialog', async d => { cancelDialogMsg = d.message(); await d.dismiss(); });
  await page.click('#backfillModalSave');
  await page.waitForTimeout(300);
  check('backfillAttempt: confirm dialog ก่อนบันทึกแสดงคะแนนถูกต้อง (2/3)', cancelDialogMsg.includes('2/3'), cancelDialogMsg);
  check('backfillAttempt: กด "ยกเลิก" ที่ confirm แล้วไม่สร้าง attempt',
    !(await page.evaluate(() => Store.load().attempts.find(a => a.examId === 'bf1'))));
  check('backfillAttempt: กด "ยกเลิก" ที่ confirm แล้ว modal ยังเปิดอยู่ (คำตอบไม่หาย)',
    await page.evaluate(() => document.getElementById('backfillModal').classList.contains('show')));

  page.once('dialog', d => d.accept());
  await page.click('#backfillModalSave');
  await page.waitForTimeout(300);

  const att = await page.evaluate(() => Store.load().attempts.find(a => a.examId === 'bf1'));
  check('backfillAttempt: attempt สร้างถูกต้อง (score 2/3, manualEntry:true, ไม่ใช่ practice/half)',
    att && att.score === 2 && att.total === 3 && att.manualEntry === true && att.practiceMode === false && att.halfMode === false,
    JSON.stringify({ score: att?.score, total: att?.total, manualEntry: att?.manualEntry }));
  check('backfillAttempt: submittedAt ตรงกับวันที่ย้อนหลังที่เลือก', att && att.submittedAt.slice(0, 10) === pastDate, JSON.stringify({ got: att?.submittedAt, want: pastDate }));
  check('backfillAttempt: perQuestion เก็บ unsure ต่อข้อถูกต้อง (q2 มาร์ค, q1/q3 ไม่มาร์ค)',
    att && att.perQuestion.find(p => p.qid === 'q2')?.unsure === true &&
    att.perQuestion.find(p => p.qid === 'q1')?.unsure === false &&
    att.perQuestion.find(p => p.qid === 'q3')?.unsure === false,
    JSON.stringify(att?.perQuestion?.map(p => ({ qid: p.qid, unsure: p.unsure }))));

  const spyLine = await page.evaluate(() => window._spyLineNotify);
  check('backfillAttempt: ไม่เรียก lineNotify เลย (ไม่นับ gamification)', spyLine === 0, 'calls=' + spyLine);

  const weakCount = await page.evaluate(() => WeaknessTracker.countWeaknessesByExam('เด็กย้อนหลัง', 'bf1'));
  check('backfillAttempt: WeaknessTracker บันทึกข้อที่ตอบผิด (คาด 1 ข้อ: q2)', weakCount === 1, 'weakCount=' + weakCount);

  await page.evaluate((id) => navigate('review', { attemptId: id }), att.id);
  await page.waitForTimeout(300);
  const reviewTitle = await page.evaluate(() => document.getElementById('reviewTitle')?.textContent || '');
  check('backfillAttempt: หน้ารีวิวแสดงป้าย "(บันทึกย้อนหลัง)"', reviewTitle.includes('บันทึกย้อนหลัง'), reviewTitle);

  await ctx.close();

  // v48.24: ข้อฟรี (isFree:true) ต้องโชว์ป้าย "★ ข้อฟรี" ไม่ใช่ตัวอักษรเฉลยดิบ (q.correct)
  // ที่อาจติดค้างอยู่ — ทดสอบด้วย exam แยก (bf2) ไม่ปนกับเคสข้างบน
  const { ctx: ctx2, page: page2 } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('bf2', 'ชุดทดสอบข้อฟรี', 'คณิตศาสตร์', { questionCount: 2 })],
      questions: { bf2: [
        { id: 'fq1', no: 1, number: 1, correct: 'A', isFree: true, choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
        { id: 'fq2', no: 2, number: 2, correct: 'B', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
      ] },
      members: [{ pin: '311257', name: 'เด็กย้อนหลัง' }],
    }),
  });
  await page2.evaluate(() => navigate('admin_exams', {}));
  await page2.waitForTimeout(400);
  await page2.evaluate(() => document.getElementById('offlineBanner')?.remove());
  await page2.evaluate(() => document.querySelector('[data-backfill="bf2"]').click());
  await page2.waitForTimeout(300);
  const hints = await page2.evaluate(() => [...document.querySelectorAll('#backfillRows > div')].map(r => r.children[1].textContent));
  check('backfillAttempt: ข้อฟรีโชว์ป้าย "★ ข้อฟรี" ไม่ใช่ตัวอักษรเฉลยดิบ', hints[0]?.includes('ข้อฟรี'), hints[0]);
  check('backfillAttempt: ข้อปกติยังโชว์ป้ายเฉลยตามเดิม', hints[1]?.includes('ข') && !hints[1]?.includes('ฟรี'), hints[1]);
  // ไม่ตอบข้อฟรีเลย แต่ตอบข้อปกติผิด (เลือก A แทนเฉลยจริง B) → คาด 1/2 (ข้อฟรีได้เสมอ)
  await page2.evaluate(() => document.querySelector('.correctBtns[data-qid="fq2"] .correctBtn[data-val="A"]').click());
  const freeLiveScore = await page2.evaluate(() => document.getElementById('backfillScoreLive').textContent);
  check('backfillAttempt: ข้อฟรีได้คะแนนแม้ไม่ตอบเลย (คาด 1/2)', freeLiveScore.includes('1/2'), freeLiveScore);
  const fq2WrongBg = await page2.evaluate(() => document.querySelector('.correctBtns[data-qid="fq2"] .correctBtn[data-val="A"]').style.background);
  check('backfillAttempt: เลือกคำตอบผิด (fq2 เฉลยจริง B) ไฮไลท์แดง', fq2WrongBg === 'rgb(254, 242, 242)', fq2WrongBg);
  await page2.evaluate(() => document.querySelector('.correctBtns[data-qid="fq1"] .correctBtn[data-val="D"]').click()); // fq1 isFree, เลือกอะไรก็ถือว่าถูก
  const freeBg = await page2.evaluate(() => document.querySelector('.correctBtns[data-qid="fq1"] .correctBtn[data-val="D"]').style.background);
  check('backfillAttempt: ข้อฟรีเลือกอะไรก็ไฮไลท์เขียวเสมอ (ไม่ตรงเฉลยก็ยังเขียว)', freeBg === 'rgb(240, 253, 244)', freeBg);
  await ctx2.close();
}

{
  // v48.26: ไฮไลท์แถวสลับทุก 5 ข้อในโมดัลย้อนหลัง เหมือนตาราง Editor (.editorRowAlt)
  const rowQs = Array.from({ length: 12 }, (_, i) => ({ id: 'rq' + (i + 1), no: i + 1, number: i + 1, correct: 'A', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } }));
  const { ctx: ctx3, page: page3 } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('bf3', 'ชุดทดสอบไฮไลท์แถว', 'คณิตศาสตร์', { questionCount: 12 })],
      questions: { bf3: rowQs },
    }),
  });
  await page3.evaluate(() => navigate('admin_exams', {}));
  await page3.waitForTimeout(400);
  await page3.evaluate(() => document.getElementById('offlineBanner')?.remove());
  await page3.evaluate(() => document.querySelector('[data-backfill="bf3"]').click());
  await page3.waitForTimeout(300);
  const rowBgs = await page3.evaluate(() => [...document.querySelectorAll('#backfillRows > div')].map(d => getComputedStyle(d).backgroundColor));
  check('backfillAttempt: แถวข้อ 1-5 ไม่ไฮไลท์, ข้อ 6-10 ไฮไลท์สลับ (เหมือนตาราง Editor)',
    rowBgs.slice(0, 5).every(c => c !== 'rgb(239, 246, 255)') && rowBgs.slice(5, 10).every(c => c === 'rgb(239, 246, 255)'),
    JSON.stringify(rowBgs));
  await ctx3.close();
}

// ─────────────────────────────────────────────────────────────────
// Section: fillblankNumDigits (v48.25) — เลือกจำนวนหลักคำตอบ (3/4) สำหรับ
// ข้อสอบประเภทกรอกตัวเลข (fillblank-num) — เดิม hardcode ไว้ 3 หลักทุกจุด
// isAnswerCorrect ไม่สนใจจำนวนหลักเลย (parseInt เทียบเป็นตัวเลข) จึงเป็นแค่
// ข้อจำกัดฝั่ง UI (maxlength/pattern/slice/keypad) ที่ต้องอิง exam.numDigits||3
// ─────────────────────────────────────────────────────────────────
currentSection = 'fillblankNumDigits';
{
  // ── สร้างชุด 4 หลักผ่านฟอร์ม admin_new จริง (ทดสอบ toggle visibility + creation) ──
  const { ctx, page } = await newSeededPage({ cache: baseCache({ members: [{ pin: '311257', name: 'เด็กทดสอบ' }] }) });
  await page.evaluate(() => navigate('admin_new'));
  await page.waitForTimeout(400);
  await page.evaluate(() => document.getElementById('offlineBanner')?.remove());

  check('fillblankNumDigits: ปุ่มจำนวนหลักซ่อนอยู่ตอนเลือก mc (default)',
    (await page.evaluate(() => document.getElementById('newNumDigitsWrap').style.display)) === 'none');

  await page.evaluate(() => document.querySelector('#newExamTypeBtns .examTypeBtn[data-val="fillblank-num"]').click());
  check('fillblankNumDigits: ปุ่มจำนวนหลักโผล่ทันทีที่เลือก "กรอกตัวเลข", ปุ่ม "3 หลัก" active โดย default',
    (await page.evaluate(() => document.getElementById('newNumDigitsWrap').style.display)) === 'flex' &&
    (await page.evaluate(() => document.querySelector('#newNumDigitsBtns .numDigitsBtn.active')?.dataset.val)) === '3');

  await page.evaluate(() => document.querySelector('#newExamTypeBtns .examTypeBtn[data-val="mc"]').click());
  check('fillblankNumDigits: สลับกลับ mc แล้วปุ่มจำนวนหลักซ่อนอีกครั้ง',
    (await page.evaluate(() => document.getElementById('newNumDigitsWrap').style.display)) === 'none');

  await page.evaluate(() => document.querySelector('#newExamTypeBtns .examTypeBtn[data-val="fillblank-num"]').click());
  await page.evaluate(() => document.querySelector('#newNumDigitsBtns .numDigitsBtn[data-val="4"]').click());
  const hint4 = await page.evaluate(() => document.getElementById('newNumDigitsHint').textContent);
  check('fillblankNumDigits: hint อัพเดตเป็น "1-4 หลัก (0-9999)" ตอนเลือก 4 หลัก', hint4.includes('1-4 หลัก') && hint4.includes('0-9999'), hint4);

  await page.evaluate(() => { document.getElementById('newTitle').value = 'ชุด 4 หลัก'; });
  await page.evaluate(() => {
    const sel = document.getElementById('newSubjectSelect');
    if (!sel.querySelector('option[value="คณิตศาสตร์"]')) { const o = document.createElement('option'); o.value = 'คณิตศาสตร์'; o.textContent = 'คณิตศาสตร์'; sel.appendChild(o); }
    sel.value = 'คณิตศาสตร์';
  });
  await page.evaluate(() => { document.getElementById('newCreatePlaceholder').checked = true; document.getElementById('newQCount').value = '2'; });
  await page.evaluate(() => document.getElementById('newCreateBtn').click());
  await page.waitForTimeout(400);
  const created = await page.evaluate(() => Store.load().exams.find(e => e.title === 'ชุด 4 หลัก'));
  check('fillblankNumDigits: สร้างชุดสำเร็จ examType=fillblank-num, numDigits=4',
    created && created.examType === 'fillblank-num' && created.numDigits === 4,
    JSON.stringify(created && { examType: created.examType, numDigits: created.numDigits }));
  await ctx.close();
}

{
  // ── Editor: narrow-guard (บล็อกย่อ 4→3 หลักถ้ามีเฉลยเกิน 3 หลักค้างอยู่) ──
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('nd4', 'ชุด 4 หลัก', 'คณิตศาสตร์', { questionCount: 2, examType: 'fillblank-num', numDigits: 4 })],
      questions: { nd4: [{ id: 'q1', no: 1, number: 1, correct: '1234' }, { id: 'q2', no: 2, number: 2, correct: '' }] },
    }),
  });
  await page.evaluate(() => navigate('admin_editor', { id: 'nd4' }));
  await page.waitForTimeout(400);
  await page.evaluate(() => document.getElementById('offlineBanner')?.remove());

  check('fillblankNumDigits: Editor แสดงปุ่มจำนวนหลัก, "4 หลัก" active, ช่องเฉลย maxlength=4',
    (await page.evaluate(() => document.getElementById('editorNumDigitsWrap').style.display)) === 'block' &&
    (await page.evaluate(() => document.querySelector('#editorNumDigitsBtns .numDigitsBtn.active')?.dataset.val)) === '4' &&
    (await page.evaluate(() => document.querySelectorAll('input[data-field="correctNum"]')[0]?.maxLength)) === 4);

  await page.evaluate(() => document.querySelector('#editorNumDigitsBtns .numDigitsBtn[data-val="3"]').click());
  await page.waitForTimeout(200);
  check('fillblankNumDigits: ย่อ 4→3 หลักถูกบล็อกไว้เพราะมีเฉลย (q1="1234") เกิน 3 หลัก',
    (await page.evaluate(() => Store.load().exams.find(e => e.id === 'nd4').numDigits)) === 4);

  await page.evaluate(() => { const s = Store.load(); s.questions.nd4.find(q => q.id === 'q1').correct = '123'; Store.save(s); });
  await page.evaluate(() => navigate('admin_editor', { id: 'nd4' }));
  await page.waitForTimeout(300);
  await page.evaluate(() => document.querySelector('#editorNumDigitsBtns .numDigitsBtn[data-val="3"]').click());
  await page.waitForTimeout(300);
  check('fillblankNumDigits: หลังแก้เฉลยให้สั้นลงแล้ว ย่อ 4→3 หลักสำเร็จ',
    (await page.evaluate(() => Store.load().exams.find(e => e.id === 'nd4').numDigits)) === 3);
  await ctx.close();
}

{
  // ── หน้าทำข้อสอบจริง: maxLength/pattern/keypad ต้องรองรับ 4 หลักไม่ตัดที่ 3 ──
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('take4d', 'ทำข้อสอบ 4 หลัก', 'คณิตศาสตร์', { questionCount: 1, examType: 'fillblank-num', numDigits: 4 })],
      questions: { take4d: [{ id: 'q1', no: 1, number: 1, correct: '1234' }] },
    }),
  });
  await page.evaluate(() => navigate('take', { id: 'take4d' }));
  await page.waitForTimeout(500);
  check('fillblankNumDigits: หน้าทำข้อสอบ input maxLength=4 และ hint "1-4 หลัก (0-9999)"',
    (await page.evaluate(() => document.querySelector('#takeChoices .numAnsInput')?.maxLength)) === 4 &&
    (await page.evaluate(() => document.querySelector('#takeChoices')?.textContent))?.includes('0-9999'));

  await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('#takeChoices button')];
    ['1', '2', '3', '4'].forEach(d => { const btn = buttons.find(b => b.textContent.trim() === d); if (btn) btn.click(); });
  });
  const kpValue = await page.evaluate(() => document.querySelector('#takeChoices .numAnsInput')?.value);
  check('fillblankNumDigits: กด keypad 4 ครั้ง (1,2,3,4) ได้ "1234" ไม่ถูกตัดที่ 3 หลัก (จุดที่พลาดง่ายสุด)', kpValue === '1234', kpValue);
  await ctx.close();
}

{
  // ── โมดัลบันทึกย้อนหลัง: maxlength ต้องตาม numDigits ของข้อสอบ ──
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('bf4d', 'ย้อนหลัง 4 หลัก', 'คณิตศาสตร์', { questionCount: 1, examType: 'fillblank-num', numDigits: 4 })],
      questions: { bf4d: [{ id: 'q1', no: 1, number: 1, correct: '9999' }] },
    }),
  });
  await page.evaluate(() => navigate('admin_exams', {}));
  await page.waitForTimeout(400);
  await page.evaluate(() => document.getElementById('offlineBanner')?.remove());
  await page.evaluate(() => document.querySelector('[data-backfill="bf4d"]').click());
  await page.waitForTimeout(300);
  check('fillblankNumDigits: โมดัลย้อนหลัง maxlength=4 สำหรับข้อสอบ 4 หลัก',
    (await page.evaluate(() => document.querySelector('#backfillRows input[data-qid]')?.maxLength)) === 4);
  await ctx.close();
}

{
  // ── ข้อสอบเก่าไม่มี numDigits field → fallback เป็น 3 หลักทุกจุด (legacy-data-fallback) ──
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('legacyNd', 'ชุดเก่า', 'คณิตศาสตร์', { questionCount: 1, examType: 'fillblank-num' })], // ไม่มี numDigits
      questions: { legacyNd: [{ id: 'q1', no: 1, number: 1, correct: '42' }] },
    }),
  });
  await page.evaluate(() => navigate('take', { id: 'legacyNd' }));
  await page.waitForTimeout(500);
  check('fillblankNumDigits: ข้อสอบเก่าไม่มี numDigits → หน้าทำข้อสอบ fallback maxLength=3',
    (await page.evaluate(() => document.querySelector('#takeChoices .numAnsInput')?.maxLength)) === 3);
  await page.evaluate(() => navigate('admin_editor', { id: 'legacyNd' }));
  await page.waitForTimeout(400);
  check('fillblankNumDigits: ข้อสอบเก่าใน Editor แสดงปุ่ม "3 หลัก" active (fallback ถูกต้อง)',
    (await page.evaluate(() => document.querySelector('#editorNumDigitsBtns .numDigitsBtn.active')?.dataset.val)) === '3');
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section: fillNumChangeCount (v48.48) — "Panic Changes" (Anxiety Markers) เคยนับ
// answerChanges ผิดสำหรับ fillblank-num เพราะนับทุก keystroke ตอนพิมพ์เลข (ไม่ใช่แค่ตอน
// แก้ไขคำตอบจริง) ทำให้พิมพ์เลข 4 หลักจากว่างเปล่าธรรมดาก็นับเป็น "เปลี่ยนคำตอบ" ไปแล้ว 3
// ครั้ง — แก้ให้เทียบค่าคำตอบตอนเข้า vs ตอนออกจากข้อ (ผ่าน enterQuestion()/leaveQuestion()
// เดิม) แทน นับแค่ 1 ครั้งต่อการแก้ไขจริงต่อการมาเยือนข้อนั้น เหมือน semantics ของ MC
// ─────────────────────────────────────────────────────────────────
currentSection = 'fillNumChangeCount';
{
  const digitClick = (page) => async (d) => page.evaluate((d) => {
    const btn = [...document.querySelectorAll('#takeChoices button')].find(b => b.textContent.trim() === d);
    if (btn) btn.click();
  }, d);

  // พิมพ์เลขจากว่างเปล่าปกติ ไม่แก้ไข → ไม่นับเป็น change เลย, แก้ไขจริง 1 ครั้ง → นับ 1 พอดี
  {
    const cache = baseCache({
      exams: [mkExam('fnc1', 'ชุดเช็คการนับเปลี่ยนคำตอบ', 'คณิตศาสตร์', { examType: 'fillblank-num', numDigits: 4, questionCount: 2 })],
      questions: { fnc1: [
        { id: 'q1', no: 1, number: 1, page: 1, correct: '9999' },
        { id: 'q2', no: 2, number: 2, page: 1, correct: '56' },
      ] },
    });
    const { ctx, page } = await newSeededPage({ cache, viewport: { width: 1180, height: 900 } });
    await page.evaluate(() => navigate('take', { id: 'fnc1' }));
    await page.waitForTimeout(500);
    const click = digitClick(page);

    for (const d of ['1', '2', '0', '0']) await click(d);
    await page.waitForTimeout(100);
    const changesAfterFreshType = await page.evaluate(() => _takeState.answerChanges['q1']);
    check('fillNumChangeCount: พิมพ์เลข 4 หลักจากว่างเปล่าโดยไม่แก้ไข ไม่นับเป็น "เปลี่ยนคำตอบ" เลย (ไม่ใช่ 3 แบบเดิม)',
      changesAfterFreshType === undefined || changesAfterFreshType === 0, 'changesAfterFreshType=' + changesAfterFreshType);

    await page.click('#takeNextBtn');
    await page.waitForTimeout(200);
    for (const d of ['5', '6']) await click(d);
    await page.waitForTimeout(100);

    await page.click('#takePrevBtn');
    await page.waitForTimeout(200);
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('#takeChoices button')].find(b => b.textContent.trim() === 'ล้าง');
      if (btn) btn.click();
    });
    for (const d of ['9', '9', '9', '9']) await click(d);
    await page.waitForTimeout(100);

    await page.click('#takeNextBtn');
    await page.waitForTimeout(200);
    const q1Changes = await page.evaluate(() => _takeState.answerChanges['q1']);
    check('fillNumChangeCount: แก้คำตอบจริง 1 ครั้ง (1200→9999 ผ่านหลาย keystroke) นับได้ "1" พอดี',
      q1Changes === 1, 'q1Changes=' + q1Changes);

    const q2Changes = await page.evaluate(() => _takeState.answerChanges['q2']);
    check('fillNumChangeCount: ข้อ 2 พิมพ์ครั้งเดียวไม่เคยแก้ไข ไม่นับเป็นการเปลี่ยนคำตอบ',
      q2Changes === undefined || q2Changes === 0, 'q2Changes=' + q2Changes);
    await ctx.close();
  }

  // MC exam ต้องนับแบบเดิมถูกต้อง ไม่กระทบจากการแก้ (regression safety)
  {
    const cache = baseCache({
      exams: [mkExam('mcc1', 'ชุด MC เช็คไม่กระทบ', 'คณิตศาสตร์', { examType: 'mc', questionCount: 1 })],
      questions: { mcc1: [{ id: 'q1', no: 1, number: 1, page: 1, correct: 'A', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } }] },
    });
    const { ctx, page } = await newSeededPage({ cache, viewport: { width: 1180, height: 900 } });
    await page.evaluate(() => navigate('take', { id: 'mcc1' }));
    await page.waitForTimeout(500);
    await page.evaluate(() => document.querySelectorAll('#takeChoices .choice')[0].click());
    await page.waitForTimeout(80);
    await page.evaluate(() => document.querySelectorAll('#takeChoices .choice')[1].click());
    await page.waitForTimeout(80);
    await page.evaluate(() => document.querySelectorAll('#takeChoices .choice')[2].click());
    await page.waitForTimeout(80);
    const mcChanges = await page.evaluate(() => _takeState.answerChanges['q1']);
    check('fillNumChangeCount: MC exam ยังนับ answerChanges แบบเดิมถูกต้อง (A→B→C = 2 ครั้ง)',
      mcChanges === 2, 'mcChanges=' + mcChanges);
    await ctx.close();
  }

  // End-to-end: พิมพ์เลขปกติทั้งชุดไม่แก้ไขเลย → submit → calcAnxietyMarkers ต้องไม่ flag
  {
    const cache = baseCache({
      exams: [mkExam('e2e1', 'ชุด End-to-end Panic Check', 'คณิตศาสตร์', { examType: 'fillblank-num', numDigits: 4, questionCount: 4 })],
      questions: { e2e1: [
        { id: 'q1', no: 1, number: 1, page: 1, correct: '1000' },
        { id: 'q2', no: 2, number: 2, page: 1, correct: '2000' },
        { id: 'q3', no: 3, number: 3, page: 1, correct: '3000' },
        { id: 'q4', no: 4, number: 4, page: 1, correct: '4000' },
      ] },
    });
    const { ctx, page } = await newSeededPage({ cache, viewport: { width: 1180, height: 900 } });
    await page.evaluate(() => navigate('take', { id: 'e2e1' }));
    await page.waitForTimeout(500);
    const click = digitClick(page);
    for (let i = 0; i < 4; i++) {
      for (const d of [String(i + 1), '0', '0', '0']) await click(d);
      await page.waitForTimeout(60);
      if (i < 3) { await page.click('#takeNextBtn'); await page.waitForTimeout(150); }
    }
    await page.evaluate(() => document.getElementById('takeSubmitBtn').click());
    await page.waitForTimeout(400);
    const att = await page.evaluate(() => (Store.load().attempts || [])[0]);
    const totalChanges = att ? (att.perQuestion || []).reduce((s, p) => s + (p.changes || 0), 0) : -1;
    check('fillNumChangeCount (end-to-end): พิมพ์เลข 4 ข้อปกติไม่แก้ไขเลย → totalChanges เป็น 0 ไม่ใช่หลักสิบ',
      totalChanges === 0, 'totalChanges=' + totalChanges);
    const anxiety = att ? await page.evaluate((id) => {
      const a2 = (Store.load().attempts || []).find(x => x.id === id);
      return calcAnxietyMarkers(a2);
    }, att.id) : null;
    check('fillNumChangeCount (end-to-end): calcAnxietyMarkers ไม่ flag panicChanges ให้ session ที่พิมพ์เลขปกติ',
      anxiety && anxiety.panicChanges === false && anxiety.totalChanges === 0, JSON.stringify(anxiety));
    await ctx.close();
  }
}

// ─────────────────────────────────────────────────────────────────
// Section: sessionPersist (v48.27) — session + หน้าล่าสุดต้องรอดข้าม reload
// บั๊กจริงจาก log iPad: iOS ล้างโปรเซส PWA ตอนสลับแอป → sessionStorage หาย →
// เด้งกลับหน้า login กลางคัน (log เห็น syncFromCloud.renav {page:"login"} ทั้งที่
// 4 วินาทีก่อนหน้ายังอยู่หน้า review) — ย้ายไป localStorage เหมือน takeResume
// ─────────────────────────────────────────────────────────────────
currentSection = 'sessionPersist';
{
  const { ctx, page } = await newSeededPage({
    cache: baseCache({
      exams: [mkExam('sp1', 'ชุดทดสอบ session', 'คณิตศาสตร์')],
      questions: { sp1: mkQ() },
      members: [{ pin: '311257', name: 'เด็กเซสชัน' }],
    }),
  });
  // login จริงผ่าน Auth.login() — ต้องลงที่ localStorage ไม่ใช่ sessionStorage
  await page.evaluate(() => Auth.login('311257'));
  const st = await page.evaluate(() => ({ local: localStorage.getItem('appSession'), session: sessionStorage.getItem('appSession') }));
  check('sessionPersist: login แล้ว appSession อยู่ใน localStorage และไม่ค้างที่ sessionStorage',
    !!st.local && st.local.includes('เด็กเซสชัน') && st.session === null, JSON.stringify(st));

  // จำลองบั๊กจริง: อยู่หน้า exams → iOS ล้าง sessionStorage → reload → ต้องกลับหน้าเดิม
  await page.evaluate(() => navigate('exams', {}));
  await page.waitForTimeout(300);
  await page.evaluate(() => sessionStorage.clear());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  const afterReload = await page.evaluate(() => ({
    currentPage: window._currentPage,
    loginVisible: document.getElementById('page-login')?.classList.contains('active'),
    loggedIn: Auth.isLoggedIn(), name: Auth.getName(),
  }));
  check('sessionPersist: reload หลัง sessionStorage ถูกล้าง → ยังล็อกอินและกลับเข้าหน้าเดิม (ไม่เด้ง login)',
    afterReload.loggedIn === true && afterReload.name === 'เด็กเซสชัน' &&
    afterReload.currentPage === 'exams' && !afterReload.loginVisible, JSON.stringify(afterReload));

  // logout ต้องล้างทั้งสอง storage — ไม่งั้น session ผีใน sessionStorage ฟื้นได้
  await page.evaluate(() => sessionStorage.setItem('appSession', JSON.stringify({ role: 'student', name: 'ผี', ts: Date.now() })));
  await page.evaluate(() => Auth.logout());
  const afterLogout = await page.evaluate(() => ({
    local: localStorage.getItem('appSession'), session: sessionStorage.getItem('appSession'), loggedIn: Auth.isLoggedIn(),
  }));
  check('sessionPersist: logout ล้าง appSession ทั้ง localStorage และ sessionStorage',
    afterLogout.local === null && afterLogout.session === null && afterLogout.loggedIn === false, JSON.stringify(afterLogout));

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  check('sessionPersist: logout แล้ว reload → อยู่หน้า login (session ไม่ฟื้น)',
    (await page.evaluate(() => Auth.isLoggedIn())) === false &&
    (await page.evaluate(() => document.getElementById('page-login')?.classList.contains('active'))) === true);
  await ctx.close();

  // fallback: session เก่าที่ค้างใน sessionStorage อย่างเดียว (ผู้ใช้ที่ login ไว้ก่อน deploy)
  // ต้องยังใช้งานได้ ไม่โดนเตะออก — ชุดเทสเดิมทั้งหมดที่ seed sessionStorage ก็พิสูจน์ทางนี้
  const { ctx: ctx2, page: page2 } = await newSeededPage({ cache: baseCache({ members: [{ pin: '311257', name: 'เด็กเก่า' }] }), name: 'เด็กเก่า', role: 'student' });
  const legacy = await page2.evaluate(() => ({ loggedIn: Auth.isLoggedIn(), name: Auth.getName(), role: Auth.getRole() }));
  check('sessionPersist: fallback อ่าน session เก่าจาก sessionStorage ได้ (ไม่เตะผู้ใช้ตอนอัปเดต)',
    legacy.loggedIn === true && legacy.name === 'เด็กเก่า' && legacy.role === 'student', JSON.stringify(legacy));
  await ctx2.close();
}

// ─────────────────────────────────────────────────────────────────
// Section: reviewHeaderStuck (v48.28) — กดแท็บ "เฉลย" ในหน้าทบทวนแล้วแถบหัวข้อ
// + ปุ่ม "← ผลฝึกซ้อม" หายไป กดย้อนกลับไม่ได้ (รายงานจากผู้ใช้จริงพร้อมภาพ)
// ต้นเหตุ: PdfViewer.scrollToPage() ใช้ scrollIntoView ซึ่งเลื่อน scroll container
// ทุกชั้นที่เป็นบรรพบุรุษ (รวม .page.active / element ที่ overflow:hidden) — พิสูจน์แล้ว
// บนโค้ดเดิม: window เลื่อนไป 83px ≈ ความสูงแถบหัวข้อพอดี
// sandbox โหลด PDF.js จาก CDN ไม่ได้ → stub pdfjsLib เพื่อทดสอบ scrollToPage จริง
// ─────────────────────────────────────────────────────────────────
currentSection = 'reviewHeaderStuck';
{
  const { ctx, page } = await newSeededPage({
    viewport: { width: 1180, height: 788 }, // iPad landscape
    cache: baseCache({
      exams: [mkExam('rh1', 'ชุดทดสอบหัวข้อ', 'คณิตศาสตร์', {
        questionCount: 2, pdfUrl: 'https://example.com/q.pdf', answerPdfUrl: 'https://example.com/a.pdf',
      })],
      questions: { rh1: [
        { id: 'q1', no: 1, number: 1, page: 1, correct: 'A', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
        { id: 'q2', no: 2, number: 2, page: 2, correct: 'B', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
      ] },
      attempts: [{
        id: 'attRH1', examId: 'rh1', examTitle: 'ชุดทดสอบหัวข้อ', examSubject: 'คณิตศาสตร์',
        examType: 'mc', weighted: false, takerName: 'เด็กทดสอบ',
        startedAt: new Date(Date.now() - 60000).toISOString(), submittedAt: new Date().toISOString(),
        usedSeconds: 60, score: 1, total: 2, answers: { q1: 'A', q2: 'A' },
        perQuestion: [
          { qid: 'q1', no: 1, page: 1, chosen: 'A', correct: 'A', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 1000, changes: 0 },
          { qid: 'q2', no: 2, page: 2, chosen: 'A', correct: 'B', isCorrect: false, isFree: false, unsure: false, visited: true, elapsedMs: 1000, changes: 0 },
        ],
        practiceMode: false, visitOrder: ['q1', 'q2'], difficulty: 'develop', mood: null, feeling: null, prediction: null,
      }],
    }),
  });
  await page.evaluate(() => navigate('review', { attemptId: 'attRH1' }));
  await page.waitForTimeout(600);

  check('reviewHeaderStuck: .reviewPdfWrap เป็น containing block (position:relative)',
    (await page.evaluate(() => getComputedStyle(document.querySelector('#page-review .reviewPdfWrap')).position)) === 'relative');

  await page.evaluate(() => document.getElementById('reviewTabAnswer').click());
  await page.waitForTimeout(600);
  const afterTab = await page.evaluate(() => {
    const p = document.getElementById('page-review');
    const back = [...document.querySelectorAll('#page-review button')].find(b => b.textContent.includes('ผลฝึกซ้อม'));
    const r = back ? back.getBoundingClientRect() : null;
    return { scrollTop: p.scrollTop, overflow: p.scrollHeight - p.clientHeight,
      backVisible: r ? (r.top >= 0 && r.bottom <= window.innerHeight) : false };
  });
  check('reviewHeaderStuck: กดแท็บเฉลยแล้วหน้าไม่เกิด scroll overflow + ปุ่มย้อนกลับยังอยู่ในจอ',
    afterTab.overflow <= 1 && afterTab.scrollTop === 0 && afterTab.backVisible === true, JSON.stringify(afterTab));

  // stress: มี element สูงเกินใน PDF pane แล้วสั่ง scrollIntoView — หน้า/หน้าต่างต้องไม่ถูกดึงตาม
  const stress = await page.evaluate(() => {
    const viewer = document.getElementById('reviewAnswerPdfViewer');
    const probe = document.createElement('div');
    probe.style.cssText = 'height:2000px;width:10px;';
    viewer.appendChild(probe);
    probe.scrollIntoView({ block: 'start' });
    const res = { pageScrollTop: document.getElementById('page-review').scrollTop, winScrollY: window.scrollY };
    probe.remove();
    return res;
  });
  check('reviewHeaderStuck: element สูงเกินใน PDF pane ไม่ทำให้หน้า/หน้าต่างเลื่อนตาม',
    stress.pageScrollTop === 0 && stress.winScrollY === 0, JSON.stringify(stress));

  // ทดสอบ scrollToPage จริง (stub pdfjsLib) — ต้องเลื่อนแค่ scrollArea ของ viewer เอง
  const scrollRes = await page.evaluate(async () => {
    window.pdfjsLib = { getDocument: () => ({ promise: Promise.resolve({
      numPages: 5,
      getPage: () => Promise.resolve({
        getViewport: ({ scale = 1 }) => ({ width: 600 * scale, height: 800 * scale }),
        render: () => ({ promise: Promise.resolve() }), cleanup() {},
      }),
    }) }) };
    const outer = document.createElement('div');
    outer.style.cssText = 'height:400px;overflow:auto;';
    const spacer = document.createElement('div'); spacer.style.cssText = 'height:300px;';
    const host = document.createElement('div'); host.id = '_pdfScrollProbe';
    host.style.cssText = 'width:600px;height:300px;';
    outer.appendChild(spacer); outer.appendChild(host); document.body.appendChild(outer);

    const v = PdfViewer.create('_pdfScrollProbe');
    await v.loadUrl('https://example.com/fake.pdf', 1);
    await new Promise(r => setTimeout(r, 400));
    const afterLoad = { outer: outer.scrollTop, win: window.scrollY };

    outer.scrollTop = 0; window.scrollTo(0, 0);
    await v.setPage(4);
    await new Promise(r => setTimeout(r, 2000)); // รอ smooth scroll จบ
    const area = host.firstElementChild;
    const pg4 = document.getElementById('_pdfScrollProbe-page-4');
    const res = {
      pages: host.querySelectorAll('[id^="_pdfScrollProbe-page-"]').length,
      afterLoad, innerScroll: Math.round(area.scrollTop),
      align: Math.round(pg4.getBoundingClientRect().top - area.getBoundingClientRect().top),
      outerAfterJump: outer.scrollTop, winAfterJump: window.scrollY,
    };
    outer.remove();
    return res;
  });
  check('reviewHeaderStuck: loadUrl/setPage เลื่อนเฉพาะ scrollArea ของ viewer ไม่ดึงกล่องนอก/หน้าต่าง',
    scrollRes.pages === 5 && scrollRes.afterLoad.outer === 0 && scrollRes.afterLoad.win === 0 &&
    scrollRes.outerAfterJump === 0 && scrollRes.winAfterJump === 0, JSON.stringify(scrollRes));
  check('reviewHeaderStuck: setPage(4) เลื่อนไปจัดหน้า 4 ชิดขอบบน scrollArea ถูกต้อง',
    scrollRes.innerScroll > 0 && Math.abs(scrollRes.align) <= 12, JSON.stringify(scrollRes));
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section: reviewTabReset (v48.29) — ดูแท็บ "เฉลย" → กด back → เข้าดูใหม่ แล้ว PDF
// โผล่ซ้อนกัน 2 ชุด (โจทย์+เฉลย คนละครึ่งจอ) เพราะ #page-review ไม่ถูกสร้างใหม่ทุกครั้ง
// ที่ navigate สถานะแท็บจากรอบก่อนจึงค้าง แล้วชนกับ loadReviewPdf() ที่เขียนทับ cssText
// ฝั่งโจทย์ให้กลับมามองเห็น — พ่วงบั๊กร้ายกว่า: เปิดชุดที่ไม่มีเฉลย กลับเห็นเฉลยของชุดก่อน
// ─────────────────────────────────────────────────────────────────
currentSection = 'reviewTabReset';
{
  const mkAtt = (id, examId, title) => ({
    id, examId, examTitle: title, examSubject: 'คณิตศาสตร์', examType: 'mc', weighted: false,
    takerName: 'เด็กทดสอบ', startedAt: new Date(Date.now() - 60000).toISOString(),
    submittedAt: new Date().toISOString(), usedSeconds: 60, score: 1, total: 1, answers: { q1: 'A' },
    perQuestion: [{ qid: 'q1', no: 1, page: 1, chosen: 'A', correct: 'A', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 1000, changes: 0 }],
    practiceMode: false, visitOrder: ['q1'], difficulty: 'develop', mood: null, feeling: null, prediction: null,
  });
  const { ctx, page } = await newSeededPage({
    viewport: { width: 1180, height: 788 },
    cache: baseCache({
      exams: [
        mkExam('rt1', 'ชุดมีเฉลย', 'คณิตศาสตร์', { pdfUrl: 'https://example.com/q1.pdf', answerPdfUrl: 'https://example.com/a1.pdf' }),
        mkExam('rt2', 'ชุดไม่มีเฉลย', 'คณิตศาสตร์', { order: 2, pdfUrl: 'https://example.com/q2.pdf' }),
      ],
      questions: { rt1: mkQ(), rt2: mkQ() },
      attempts: [mkAtt('attRT1', 'rt1', 'ชุดมีเฉลย'), mkAtt('attRT2', 'rt2', 'ชุดไม่มีเฉลย')],
    }),
  });
  const viewerState = () => page.evaluate(() => {
    const st = (id) => {
      const el = document.getElementById(id); const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
      return { inFlow: cs.position !== 'absolute' && cs.visibility !== 'hidden' && r.height > 0, visibility: cs.visibility, position: cs.position, h: Math.round(r.height) };
    };
    return { q: st('reviewPdfViewer'), a: st('reviewAnswerPdfViewer') };
  });

  await page.evaluate(() => navigate('review', { attemptId: 'attRT1' }));
  await page.waitForTimeout(600);
  const s1 = await viewerState();
  check('reviewTabReset: เข้าครั้งแรกโชว์แค่ PDF โจทย์', s1.q.inFlow === true && s1.a.inFlow === false, JSON.stringify(s1));

  await page.evaluate(() => document.getElementById('reviewTabAnswer').click());
  await page.waitForTimeout(600);
  const s2 = await viewerState();
  check('reviewTabReset: กดแท็บเฉลยแล้วโชว์แค่ PDF เฉลย', s2.a.inFlow === true && s2.q.inFlow === false, JSON.stringify(s2));

  // ออกไปหน้าอื่นแล้วกลับเข้ามาใหม่ — จุดที่บั๊กเกิด
  await page.evaluate(() => navigate('stats', {}));
  await page.waitForTimeout(400);
  await page.evaluate(() => navigate('review', { attemptId: 'attRT1' }));
  await page.waitForTimeout(700);
  const s3 = await viewerState();
  const tabs = await page.evaluate(() => ({
    q: document.getElementById('reviewTabQuestion').style.background,
    a: document.getElementById('reviewTabAnswer').style.background,
  }));
  check('reviewTabReset: กลับเข้าดูใหม่ต้องโชว์แค่ PDF โจทย์ ไม่ซ้อนกัน 2 ชุด',
    s3.q.inFlow === true && s3.a.inFlow === false, JSON.stringify(s3));
  check('reviewTabReset: กลับเข้าดูใหม่ ปุ่มแท็บกลับไปไฮไลท์ "โจทย์" ตรงกับที่แสดงจริง',
    tabs.q === 'rgb(17, 17, 17)' && tabs.a === 'rgb(255, 255, 255)', JSON.stringify(tabs));

  // ข้ามชุด: ดูเฉลยชุดแรก แล้วไปเปิดชุดที่ไม่มี PDF เฉลย
  await page.evaluate(() => document.getElementById('reviewTabAnswer').click());
  await page.waitForTimeout(500);
  await page.evaluate(() => navigate('review', { attemptId: 'attRT2' }));
  await page.waitForTimeout(700);
  const s4 = await viewerState();
  const tabAHidden = await page.evaluate(() => document.getElementById('reviewTabAnswer').style.display);
  check('reviewTabReset: เปิดชุดที่ไม่มีเฉลย ต้องไม่มี PDF เฉลยของชุดก่อนค้างโชว์ (เห็นเฉลยผิดชุด)',
    s4.a.inFlow === false && s4.q.inFlow === true && tabAHidden === 'none', JSON.stringify({ ...s4, tabAHidden }));
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section: reviewQuestionTime (v48.46) — เพิ่ม badge "เวลาที่ใช้ทำข้อนี้" ต่อแถวใน
// หน้าทบทวน — elapsedMs มีอยู่แล้วในระบบตั้งแต่หน้า take (enterQuestion/leaveQuestion)
// งานนี้แค่เอามาโชว์ ต้องเช็คว่า format ถูกต้อง (MM:SS), ข้อที่ไม่มีข้อมูล (จาก
// initPractice/backfill) ไม่โชว์ "00:00" หลอกๆ, badge ถูก-ผิดเดิมยังถูกต้องหลัง
// รวมจุด lookup att.perQuestion เป็นตัวแปรเดียว (pq), และไม่ overflow แนวนอนที่จอแคบ
// ─────────────────────────────────────────────────────────────────
currentSection = 'reviewQuestionTime';
{
  const cache = baseCache({
    exams: [mkExam('rqt1', 'ชุดทดสอบเวลา', 'คณิตศาสตร์', { questionCount: 4 })],
    questions: { rqt1: [
      { id: 'q1', no: 1, number: 1, page: 1, correct: 'A', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
      { id: 'q2', no: 2, number: 2, page: 1, correct: 'B', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
      { id: 'q3', no: 3, number: 3, page: 1, correct: 'C', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
      { id: 'q4', no: 4, number: 4, page: 1, correct: 'D', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
    ] },
    attempts: [{
      id: 'attRQT1', examId: 'rqt1', examTitle: 'ชุดทดสอบเวลา', examSubject: 'คณิตศาสตร์',
      examType: 'mc', weighted: false, takerName: 'เด็กทดสอบ',
      startedAt: new Date(Date.now() - 120000).toISOString(), submittedAt: new Date().toISOString(),
      usedSeconds: 120, score: 3, total: 4, answers: { q1: 'A', q2: 'B', q3: 'C', q4: 'A' },
      perQuestion: [
        { qid: 'q1', no: 1, page: 1, chosen: 'A', correct: 'A', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 5000, changes: 0 },
        { qid: 'q2', no: 2, page: 1, chosen: 'B', correct: 'B', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 45230, changes: 1 },
        { qid: 'q3', no: 3, page: 1, chosen: 'C', correct: 'C', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 65000, changes: 0 },
        // q4: ไม่มี elapsedMs เลย — จำลอง attempt จาก initPractice/backfill ที่ไม่เก็บเวลา
        { qid: 'q4', no: 4, page: 1, chosen: 'A', correct: 'D', isCorrect: false, isFree: false, unsure: false, visited: true, changes: 0 },
      ],
      practiceMode: false, visitOrder: ['q1', 'q2', 'q3', 'q4'], difficulty: 'develop', mood: null, feeling: null, prediction: null,
    }],
  });
  const { ctx, page } = await newSeededPage({ cache, viewport: { width: 1180, height: 900 } });
  await page.evaluate(() => navigate('review', { attemptId: 'attRQT1' }));
  await page.waitForTimeout(600);

  const rows = await page.evaluate(() => [1, 2, 3, 4].map(no => {
    const row = document.getElementById('rq-' + no).querySelector('.qRow');
    const badge = row.querySelector('.qBadge');
    const rowRect = row.getBoundingClientRect(), badgeRect = badge.getBoundingClientRect();
    return { no, text: row.textContent, hasClock: row.textContent.includes('⏱'), badgeRight: Math.round(badgeRect.right), rowRight: Math.round(rowRect.right) };
  }));
  check('reviewQuestionTime: ข้อ 1 (elapsedMs=5000) โชว์ 00:05', rows[0].text.includes('00:05'), rows[0].text);
  check('reviewQuestionTime: ข้อ 2 (elapsedMs=45230) โชว์ 00:45', rows[1].text.includes('00:45'), rows[1].text);
  check('reviewQuestionTime: ข้อ 3 (elapsedMs=65000) โชว์ 01:05', rows[2].text.includes('01:05'), rows[2].text);
  check('reviewQuestionTime: ข้อ 4 (ไม่มี elapsedMs) ไม่โชว์ badge เวลาเลย ไม่ใช่ "00:00"',
    !rows[3].hasClock && !rows[3].text.includes('00:00'), rows[3].text);
  check('reviewQuestionTime: badge ถูก-ผิด ยังชิดขวาสุดของแถวเหมือนเดิมทุกแถว (ไม่กระทบจากการรวม pq lookup)',
    rows.every(r => (r.rowRight - r.badgeRight) <= 4), JSON.stringify(rows.map(r => [r.rowRight, r.badgeRight])));
  const badgeTexts = await page.evaluate(() => [1, 2, 3, 4].map(no => document.getElementById('rq-' + no).querySelector('.qBadge').textContent.trim()));
  check('reviewQuestionTime: badge text ยังถูกต้องตาม isCorrect เดิม (ถูก/ถูก/ถูก/ผิด)',
    badgeTexts[0].includes('ถูก') && badgeTexts[1].includes('ถูก') && badgeTexts[2].includes('ถูก') && badgeTexts[3].includes('ผิด'),
    JSON.stringify(badgeTexts));
  await ctx.close();

  // จอแคบ (390px) + fillblank-num ที่มีค่าเปลี่ยนยาว (worst-case width) ต้องไม่ overflow แนวนอน
  const cache2 = baseCache({
    exams: [mkExam('rqt2', 'ชุดทดสอบเวลา (fillblank)', 'คณิตศาสตร์', { questionCount: 1, examType: 'fillblank-num', numDigits: 4 })],
    questions: { rqt2: [{ id: 'q1', no: 1, number: 1, page: 1, correct: '1296' }] },
    attempts: [{
      id: 'attRQT2', examId: 'rqt2', examTitle: 'ชุดทดสอบเวลา (fillblank)', examSubject: 'คณิตศาสตร์',
      examType: 'fillblank-num', weighted: false, takerName: 'เด็กทดสอบ',
      startedAt: new Date(Date.now() - 125000).toISOString(), submittedAt: new Date().toISOString(),
      usedSeconds: 125, score: 0, total: 1, answers: { q1: '1440' },
      perQuestion: [{ qid: 'q1', no: 1, page: 1, chosen: '1440', correct: '1296', isCorrect: false, isFree: false, unsure: true, visited: true, elapsedMs: 125000, changes: 3 }],
      practiceMode: true, visitOrder: ['q1'], difficulty: 'develop', mood: null, feeling: null, prediction: null,
    }],
  });
  const { ctx: ctx2, page: page2 } = await newSeededPage({ cache: cache2, viewport: { width: 390, height: 844 } });
  await page2.evaluate(() => navigate('review', { attemptId: 'attRQT2' }));
  await page2.waitForTimeout(600);
  const overflowInfo = await page2.evaluate(() => {
    const list = document.getElementById('reviewQList');
    return [...list.querySelectorAll('.qRow')].map(r => ({ scrollWidth: r.scrollWidth, clientWidth: r.parentElement.clientWidth }));
  });
  check('reviewQuestionTime: จอแคบ 390px มี pills ยาว (1440→1296) + time badge (02:05) ไม่ overflow แนวนอน',
    overflowInfo.every(r => r.scrollWidth <= r.clientWidth + 2), JSON.stringify(overflowInfo));
  await ctx2.close();
}

// ─────────────────────────────────────────────────────────────────
// Section: reviewPracticeShortcut (v48.49) — เพิ่มปุ่ม "แก้จุดอ่อนชุดนี้" ในหน้าทบทวน
// เชื่อม review → practice ตรงๆ (ก่อนหน้านี้ต้องกลับไปหน้า exams รอ badge ก่อนถึงจะกดแก้
// จุดอ่อนได้) — ต้องเช็คว่าโชว์เฉพาะเจ้าของ attempt ที่เป็นนักเรียนและมีจุดอ่อนค้างจริง
// (กันครู/กันดูของคนอื่นแล้วดึงจุดอ่อนของผู้ดูเองมาแทน)
// ─────────────────────────────────────────────────────────────────
currentSection = 'reviewPracticeShortcut';
{
  const examQuestions = [
    { id: 'q1', no: 1, number: 1, page: 1, correct: 'A', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
    { id: 'q2', no: 2, number: 2, page: 1, correct: 'B', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
    { id: 'q3', no: 3, number: 3, page: 1, correct: 'C', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
  ];
  const baseAttempt = (over = {}) => ({
    id: 'attRPB1', examId: 'rpb1', examTitle: 'ชุดทดสอบแก้จุดอ่อน', examSubject: 'คณิตศาสตร์',
    examType: 'mc', weighted: false, takerName: 'เด็กทดสอบ',
    startedAt: new Date(Date.now() - 60000).toISOString(), submittedAt: new Date().toISOString(),
    usedSeconds: 60, score: 1, total: 3, answers: { q1: 'A', q2: 'A', q3: 'A' },
    perQuestion: [
      { qid: 'q1', no: 1, page: 1, chosen: 'A', correct: 'A', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 1000, changes: 0 },
      { qid: 'q2', no: 2, page: 1, chosen: 'A', correct: 'B', isCorrect: false, isFree: false, unsure: false, visited: true, elapsedMs: 1000, changes: 0 },
      { qid: 'q3', no: 3, page: 1, chosen: 'A', correct: 'C', isCorrect: false, isFree: false, unsure: false, visited: true, elapsedMs: 1000, changes: 0 },
    ],
    practiceMode: false, visitOrder: ['q1', 'q2', 'q3'], difficulty: 'develop', mood: null, feeling: null, prediction: null,
    ...over,
  });

  // owner เป็นนักเรียน + มีจุดอ่อนค้าง → ปุ่มโชว์พร้อมจำนวนข้อ, กดแล้วไปหน้า practice ของ exam เดียวกัน
  {
    const cache = baseCache({
      exams: [mkExam('rpb1', 'ชุดทดสอบแก้จุดอ่อน', 'คณิตศาสตร์', { questionCount: 3 })],
      questions: { rpb1: examQuestions },
      attempts: [baseAttempt()],
    });
    const { ctx, page } = await newSeededPage({ role: 'student', name: 'เด็กทดสอบ', cache });
    await page.evaluate(() => WeaknessTracker.updateWeaknessAfterSubmit({
      takerName: 'เด็กทดสอบ', examId: 'rpb1', examTitle: 'ชุดทดสอบแก้จุดอ่อน', examSubject: 'คณิตศาสตร์',
      submittedAt: new Date().toISOString(),
      perQuestion: [{ no: 1, isCorrect: true }, { no: 2, isCorrect: false }, { no: 3, isCorrect: false }],
    }));
    await page.evaluate(() => navigate('review', { attemptId: 'attRPB1' }));
    await page.waitForTimeout(500);
    const info = await page.evaluate(() => {
      const btn = document.getElementById('reviewPracticeBtn');
      return { display: btn.style.display, text: btn.textContent };
    });
    check('reviewPracticeShortcut: owner+จุดอ่อนค้าง → ปุ่มโชว์', info.display !== 'none', JSON.stringify(info));
    check('reviewPracticeShortcut: ข้อความมีจำนวนข้อถูกต้อง (2 ข้อ)', info.text.includes('2 ข้อ'), info.text);

    await page.click('#reviewPracticeBtn');
    await page.waitForTimeout(500);
    const nav = await page.evaluate(() => ({
      active: document.querySelector('.page.active')?.id,
      examId: _pracState?.exam?.id,
    }));
    check('reviewPracticeShortcut: กดแล้วไปหน้า practice ของ exam เดียวกัน',
      nav.active === 'page-practice' && nav.examId === 'rpb1', JSON.stringify(nav));
    await ctx.close();
  }

  // ไม่มีจุดอ่อนค้าง (ทำถูกหมด) → ปุ่มไม่โชว์เลย
  {
    const cache = baseCache({
      exams: [mkExam('rpb2', 'ชุดทำถูกหมด', 'คณิตศาสตร์', { questionCount: 3 })],
      questions: { rpb2: examQuestions },
      attempts: [baseAttempt({
        id: 'attRPB2', examId: 'rpb2', score: 3,
        perQuestion: [
          { qid: 'q1', no: 1, page: 1, chosen: 'A', correct: 'A', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 1000, changes: 0 },
          { qid: 'q2', no: 2, page: 1, chosen: 'B', correct: 'B', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 1000, changes: 0 },
          { qid: 'q3', no: 3, page: 1, chosen: 'C', correct: 'C', isCorrect: true, isFree: false, unsure: false, visited: true, elapsedMs: 1000, changes: 0 },
        ],
      })],
    });
    const { ctx, page } = await newSeededPage({ role: 'student', name: 'เด็กทดสอบ', cache });
    await page.evaluate(() => navigate('review', { attemptId: 'attRPB2' }));
    await page.waitForTimeout(500);
    const display = await page.evaluate(() => document.getElementById('reviewPracticeBtn').style.display);
    check('reviewPracticeShortcut: ไม่มีจุดอ่อนค้าง → ปุ่มไม่โชว์', display === 'none', display);
    await ctx.close();
  }

  // ครูเปิดดู attempt ของนักเรียน (มีจุดอ่อนค้างจริง) → ปุ่มไม่โชว์ (กันดึงจุดอ่อนของครูเองมาแทน
  // เพราะ initPractice() ใช้ Auth.getName() เป็น userId เสมอ ไม่ใช่ att.takerName)
  {
    const cache = baseCache({
      exams: [mkExam('rpb3', 'ชุดครูดู', 'คณิตศาสตร์', { questionCount: 3 })],
      questions: { rpb3: examQuestions },
      attempts: [baseAttempt({ id: 'attRPB3', examId: 'rpb3', takerName: 'เด็กA' })],
    });
    const { ctx, page } = await newSeededPage({ role: 'teacher', name: 'ครูใหญ่', cache });
    await page.evaluate(() => WeaknessTracker.updateWeaknessAfterSubmit({
      takerName: 'เด็กA', examId: 'rpb3', examTitle: 'ชุดครูดู', examSubject: 'คณิตศาสตร์',
      submittedAt: new Date().toISOString(),
      perQuestion: [{ no: 1, isCorrect: true }, { no: 2, isCorrect: false }, { no: 3, isCorrect: false }],
    }));
    await page.evaluate(() => navigate('review', { attemptId: 'attRPB3' }));
    await page.waitForTimeout(500);
    const display = await page.evaluate(() => document.getElementById('reviewPracticeBtn').style.display);
    check('reviewPracticeShortcut: ครูดู attempt นักเรียน (มีจุดอ่อนจริง) → ปุ่มไม่โชว์', display === 'none', display);
    await ctx.close();
  }

  // นักเรียนเปิดดู attempt ของคนอื่น (ชื่อไม่ตรง) → ปุ่มไม่โชว์
  {
    const cache = baseCache({
      exams: [mkExam('rpb4', 'ชุดของคนอื่น', 'คณิตศาสตร์', { questionCount: 3 })],
      questions: { rpb4: examQuestions },
      attempts: [baseAttempt({ id: 'attRPB4', examId: 'rpb4', takerName: 'เด็กB' })],
    });
    const { ctx, page } = await newSeededPage({ role: 'student', name: 'เด็กC', cache });
    await page.evaluate(() => WeaknessTracker.updateWeaknessAfterSubmit({
      takerName: 'เด็กB', examId: 'rpb4', examTitle: 'ชุดของคนอื่น', examSubject: 'คณิตศาสตร์',
      submittedAt: new Date().toISOString(),
      perQuestion: [{ no: 1, isCorrect: true }, { no: 2, isCorrect: false }, { no: 3, isCorrect: false }],
    }));
    await page.evaluate(() => navigate('review', { attemptId: 'attRPB4' }));
    await page.waitForTimeout(500);
    const display = await page.evaluate(() => document.getElementById('reviewPracticeBtn').style.display);
    check('reviewPracticeShortcut: นักเรียนดู attempt คนอื่น (ชื่อไม่ตรง) → ปุ่มไม่โชว์', display === 'none', display);
    await ctx.close();
  }
}

// ─────────────────────────────────────────────────────────────────
// Section: editorTagCollapse (v48.51) — ซ่อนคอลัมน์ Tag ทั้งคอลัมน์บนมือถือในหน้ากรอกเฉลย
// (admin_editor) ให้ปุ่ม ก/ข/ค/ง ได้พื้นที่มากขึ้น (ไม่มี toggle — แก้ tag ได้เฉพาะบน
// Tablet/PC เท่านั้น) — ระหว่างทำ (v48.50) เจอบั๊กแฝงเดิม: table-layout:fixed กำหนดความกว้าง
// คอลัมน์จาก <th> แถวแรกเท่านั้น (ไม่สนใจ width บน <td>) และ <th> ที่ display:none (คะแนน,
// ตอนไม่เปิด weighted) ถูกตัดออกจากผังคอลัมน์ที่มองเห็นไปเลย ทำให้ตัวขับจริงของคอลัมน์ "Tag"
// คือ th:nth-child(6) ไม่ใช่ th:nth-child(5) ตามที่โค้ดเดิมเข้าใจผิดมาตลอด — เทสนี้ครอบคลุม
// ทั้งจุดที่ต้องแก้ตรงๆ และกันบั๊กแฝงนี้กลับมาไม่ให้เนียนหายไปอีกครั้ง
// ─────────────────────────────────────────────────────────────────
currentSection = 'editorTagCollapse';
{
  const cache = baseCache({
    exams: [mkExam('etc1', 'ชุดทดสอบ Tag ซ่อน', 'คณิตศาสตร์', { questionCount: 3 })],
    questions: { etc1: [
      { id: 'q1', no: 1, number: 1, correct: 'A', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
      { id: 'q2', no: 2, number: 2, correct: 'B', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
      { id: 'q3', no: 3, number: 3, correct: 'C', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
    ] },
    subjectTopics: { 'คณิตศาสตร์': ['เรขาคณิต'] },
  });

  // 1) มือถือ (390px): คอลัมน์ Tag หายไปทั้งคอลัมน์ (ไม่มีแม้แต่ไอคอนให้กด) + ปุ่มเฉลยใหญ่ขึ้น
  const { ctx, page } = await newSeededPage({ cache, viewport: { width: 390, height: 844 } });
  await page.evaluate(() => navigate('admin_editor', { id: 'etc1' }));
  await page.waitForTimeout(500);
  const mobileState = await page.evaluate(() => {
    const ths = [...document.querySelectorAll('#page-admin_editor .tableBox thead th')];
    const tagTh = ths[5]; // nth-child(6) 0-indexed
    const td = document.querySelector('#editorTbody tr:first-child td:nth-child(5)');
    const btn = document.querySelector('#editorTbody tr:first-child .correctBtn');
    return {
      tagThDisplay: getComputedStyle(tagTh).display,
      tagTdDisplay: getComputedStyle(td).display,
      btnHeight: Math.round(btn.getBoundingClientRect().height),
      btnFontSize: getComputedStyle(btn).fontSize,
    };
  });
  check('editorTagCollapse: มือถือ หัวคอลัมน์ Tag ถูกซ่อนไปเลย (display:none)', mobileState.tagThDisplay === 'none', mobileState.tagThDisplay);
  check('editorTagCollapse: มือถือ เซลล์ Tag ต่อแถวถูกซ่อนไปเลย (display:none)', mobileState.tagTdDisplay === 'none', mobileState.tagTdDisplay);
  check('editorTagCollapse: มือถือ ปุ่มเฉลยสูงขึ้นกว่าของเดิม (>=38px, เดิม ~28px)', mobileState.btnHeight >= 38, mobileState.btnHeight);
  check('editorTagCollapse: มือถือ ปุ่มเฉลย font-size ใหญ่ขึ้น (17px)', mobileState.btnFontSize === '17px', mobileState.btnFontSize);
  await ctx.close();

  // 2) Tablet/PC (>600px): คอลัมน์ Tag ยังกรอก/เลือกได้ปกติทุกอย่าง
  //    v48.58: 1024px = โหมดแบ่งจอ → Tag ซ่อนเป็นค่าเริ่มต้น (ผู้ใช้ขอ ตอนกรอกจะได้ไม่กินพื้นที่) ต้องกด "แสดง Tag" ก่อน
  const { ctx: ctxD, page: pageD } = await newSeededPage({ cache, viewport: { width: 1024, height: 800 } });
  await pageD.evaluate(() => navigate('admin_editor', { id: 'etc1' }));
  await pageD.waitForTimeout(500);
  const hiddenByDefault = await pageD.evaluate(() => getComputedStyle(document.querySelectorAll('#page-admin_editor .tableBox thead th')[5]).display);
  check('editorTagCollapse: Tablet/PC (โหมดแบ่งจอ) คอลัมน์ Tag ซ่อนเป็นค่าเริ่มต้น', hiddenByDefault === 'none', hiddenByDefault);
  await pageD.click('#editorTagToggle');
  const desktopState = await pageD.evaluate(() => {
    const ths = [...document.querySelectorAll('#page-admin_editor .tableBox thead th')];
    const tagTh = ths[5];
    const td = document.querySelector('#editorTbody tr:first-child td:nth-child(5)');
    const sel = td.querySelector('select');
    return {
      tagThDisplay: getComputedStyle(tagTh).display,
      tagTdDisplay: getComputedStyle(td).display,
      selectVisible: sel && getComputedStyle(sel).display !== 'none' && sel.offsetParent !== null,
    };
  });
  check('editorTagCollapse: Tablet/PC กดแสดง Tag → หัวคอลัมน์ Tag ไม่ถูกซ่อน', desktopState.tagThDisplay !== 'none', desktopState.tagThDisplay);
  check('editorTagCollapse: Tablet/PC เซลล์ Tag ต่อแถวไม่ถูกซ่อน', desktopState.tagTdDisplay !== 'none', desktopState.tagTdDisplay);
  check('editorTagCollapse: Tablet/PC select เลือก tag มองเห็น/ใช้งานได้ปกติ', desktopState.selectVisible, desktopState.selectVisible);

  const tagApplied = await pageD.evaluate(() => {
    const sel = document.querySelector('#editorTbody tr:first-child select.tagSel');
    const opt = [...sel.options].find(o => o.value === 'เรขาคณิต');
    if (!opt) return { found: false };
    sel.value = 'เรขาคณิต';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const q1 = (Store.load().questions.etc1 || []).find(q => q.no === 1);
    return { found: true, tags: q1 && q1.tags };
  });
  check('editorTagCollapse: Tablet/PC เลือก tag จาก dropdown บันทึกจริงลง store',
    tagApplied.found && Array.isArray(tagApplied.tags) && tagApplied.tags.includes('เรขาคณิต'), JSON.stringify(tagApplied));
  await ctxD.close();

  // 3) โหมด weighted (เปิดระบบคะแนน, 6 คอลัมน์) — nth-child(6) คือ td ของ Tag แทน (มี td
  //    คะแนนแทรกมาก่อน) ต้องซ่อนบนมือถือเหมือนกัน และยังใช้งานได้ปกติบน Tablet/PC
  const weightedCache = baseCache({
    exams: [mkExam('etc2', 'ชุดคะแนนถ่วงน้ำหนัก', 'คณิตศาสตร์', { questionCount: 2, weighted: true })],
    questions: { etc2: [
      { id: 'q1', no: 1, number: 1, correct: 'A', points: 2, choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
      { id: 'q2', no: 2, number: 2, correct: 'B', points: 3, choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
    ] },
  });
  const { ctx: ctx2, page: page2 } = await newSeededPage({ cache: weightedCache, viewport: { width: 390, height: 844 } });
  await page2.evaluate(() => navigate('admin_editor', { id: 'etc2' }));
  await page2.waitForTimeout(500);
  const weightedMobile = await page2.evaluate(() => {
    const table = document.querySelector('#page-admin_editor .tableBox table');
    const td = document.querySelector('#editorTbody tr:first-child td:nth-child(6)');
    return { isWeighted: table.classList.contains('weighted'), tdDisplay: getComputedStyle(td).display };
  });
  check('editorTagCollapse: weighted table มี class weighted (6 คอลัมน์)', weightedMobile.isWeighted, JSON.stringify(weightedMobile));
  check('editorTagCollapse: weighted มือถือ เซลล์ Tag (nth-child 6) ถูกซ่อนเหมือนกัน', weightedMobile.tdDisplay === 'none', JSON.stringify(weightedMobile));
  await ctx2.close();

  const { ctx: ctx3, page: page3 } = await newSeededPage({ cache: weightedCache, viewport: { width: 1024, height: 800 } });
  await page3.evaluate(() => navigate('admin_editor', { id: 'etc2' }));
  await page3.waitForTimeout(500);
  const wHidden = await page3.evaluate(() => getComputedStyle(document.querySelector('#editorTbody tr:first-child td:nth-child(6)')).display);
  check('editorTagCollapse: weighted Tablet/PC เซลล์ Tag (nth-child 6) ซ่อนเป็นค่าเริ่มต้นในโหมดแบ่งจอ', wHidden === 'none', wHidden);
  await page3.click('#editorTagToggle');
  const weightedDesktop = await page3.evaluate(() => {
    const td = document.querySelector('#editorTbody tr:first-child td:nth-child(6)');
    return { tdDisplay: getComputedStyle(td).display };
  });
  check('editorTagCollapse: weighted Tablet/PC กดแสดง Tag → เซลล์ Tag (nth-child 6) ไม่ถูกซ่อน', weightedDesktop.tdDisplay !== 'none', JSON.stringify(weightedDesktop));
  await ctx3.close();
}

// ─────────────────────────────────────────────────────────────────
// Section: practiceQuestionTime (v48.47) — โหมด "แก้จุดอ่อน" (initPractice) เดิมไม่เก็บ
// elapsedMs ต่อข้อเลย ทำให้หน้าทบทวนของ attempt จากโหมดนี้ไม่เคยเห็น badge เวลา (ต่างจาก
// attempt จากหน้า take ปกติ) — เพิ่ม accumulator เดียวกับ enterQuestion()/leaveQuestion()
// ของ initTake เพราะปุ่ม number-box อนุญาตกระโดดไปมาระหว่างข้อที่ยังไม่ confirm ได้อิสระ
// ต้องสะสมเวลาข้ามหลายรอบที่แวะดูก่อน confirm จริงได้ ไม่ใช่แค่ reset ทุกครั้ง
// ─────────────────────────────────────────────────────────────────
currentSection = 'practiceQuestionTime';
{
  const cache = baseCache({
    exams: [mkExam('pqt1', 'ชุดแก้จุดอ่อนเวลา', 'คณิตศาสตร์', { pdfUrl: 'about:blank' })],
    questions: { pqt1: [
      { id: 'q1', no: 1, number: 1, page: 1, correct: 'A', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
      { id: 'q2', no: 2, number: 2, page: 1, correct: 'B', choices: { A: 'a', B: 'b', C: 'c', D: 'd' } },
    ] },
  });
  const { ctx, page } = await newSeededPage({ role: 'student', name: 'เด็กทดสอบ', cache, viewport: { width: 1180, height: 900 } });
  await page.evaluate(() => {
    WeaknessTracker.updateWeaknessAfterSubmit({
      takerName: 'เด็กทดสอบ', examId: 'pqt1', examTitle: 'ชุดแก้จุดอ่อนเวลา', examSubject: 'คณิตศาสตร์',
      submittedAt: new Date().toISOString(),
      perQuestion: [{ no: 1, isCorrect: false }, { no: 2, isCorrect: false }],
    });
  });
  await page.evaluate(() => navigate('practice', { examId: 'pqt1' }));
  await page.waitForTimeout(600);

  const qStartTs0 = await page.evaluate(() => _pracState.qStartTs);
  check('practiceQuestionTime: qStartTs ถูกตั้งค่าตั้งแต่ข้อแรก (เริ่มจับเวลาทันทีที่เข้าโหมดแก้จุดอ่อน)',
    typeof qStartTs0 === 'number' && qStartTs0 > 0, 'qStartTs=' + qStartTs0);

  await page.click('#pracChoices .choice >> nth=0'); // A (ถูก)
  await page.waitForTimeout(320);
  await page.click('#pracConfirmBtn');
  await page.waitForTimeout(200);
  const a1 = await page.evaluate(() => _pracState.answers[0]);
  check('practiceQuestionTime: ข้อ 1 elapsedMs สมเหตุสมผลกับเวลาที่รอจริง (>=250ms, <5000ms)',
    a1 && a1.elapsedMs >= 250 && a1.elapsedMs < 5000, JSON.stringify(a1));

  const qStartTsAfterConfirm = await page.evaluate(() => _pracState.qStartTs);
  check('practiceQuestionTime: ยังอยู่หน้าฟีดแบ็กข้อ 1 (ยังไม่กด "ข้อต่อไป") qStartTs ต้อง null (ข้อ confirm แล้วไม่จับเวลาต่อ)',
    qStartTsAfterConfirm === null, 'qStartTsAfterConfirm=' + qStartTsAfterConfirm);

  await page.click('#pracNextBtn');
  await page.waitForTimeout(50);
  const qStartTs1 = await page.evaluate(() => _pracState.qStartTs);
  check('practiceQuestionTime: กด "ข้อต่อไป" เข้าข้อ 2 แล้ว qStartTs ถูกตั้งใหม่ (ไม่ inherit จากข้อ 1)',
    typeof qStartTs1 === 'number' && (Date.now() - qStartTs1) < 500, 'qStartTs1=' + qStartTs1);

  await page.waitForTimeout(180);
  await page.click('#pracNums button >> nth=0'); // กระโดดไปดูข้อ 1 (confirm แล้ว, read-only)
  await page.waitForTimeout(150);
  const q1RevisitStartTs = await page.evaluate(() => _pracState.qStartTs);
  check('practiceQuestionTime: กระโดดกลับไปดูข้อที่ confirm แล้ว (read-only) qStartTs ต้องเป็น null ไม่จับเวลาซ้ำ',
    q1RevisitStartTs === null, 'q1RevisitStartTs=' + q1RevisitStartTs);
  const q2ElapsedAfterFirstVisit = await page.evaluate(() => _pracState.qElapsedMs[2]);
  check('practiceQuestionTime: ออกจากข้อ 2 รอบแรก เวลาที่แวะดู (~180ms) ถูกสะสมเข้า qElapsedMs[2] แล้ว',
    q2ElapsedAfterFirstVisit >= 150 && q2ElapsedAfterFirstVisit < 2000, 'q2ElapsedAfterFirstVisit=' + q2ElapsedAfterFirstVisit);

  await page.click('#pracNums button >> nth=1'); // กระโดดกลับมาข้อ 2 (ยังไม่ confirm) รอบสอง
  await page.waitForTimeout(220);
  const q2ResumedStartTs = await page.evaluate(() => _pracState.qStartTs);
  check('practiceQuestionTime: กระโดดกลับมาข้อ 2 (ยังไม่ confirm) รอบที่สอง ต้องเริ่มจับเวลาใหม่ (ไม่ null)',
    typeof q2ResumedStartTs === 'number', 'q2ResumedStartTs=' + q2ResumedStartTs);

  await page.click('#pracChoices .choice >> nth=1'); // B (ถูก)
  await page.waitForTimeout(60);
  await page.click('#pracConfirmBtn');
  await page.waitForTimeout(200);
  const a2 = await page.evaluate(() => _pracState.answers.find(a => a.questionNo === 2));
  check('practiceQuestionTime: ข้อ 2 elapsedMs สะสมข้ามหลายรอบที่แวะดูก่อน confirm ถูกต้อง (>=380ms รวม 2 รอบ+ตอนตอบ, <8000ms)',
    a2 && a2.elapsedMs >= 380 && a2.elapsedMs < 8000, JSON.stringify(a2));

  await page.click('#pracNextBtn'); // เสร็จสิ้น → savePracticeSession
  await page.waitForTimeout(600);
  const savedAttempt = await page.evaluate(() => Store.load().attempts.find(a => a.mode === 'weakness_practice'));
  check('practiceQuestionTime: attempt ที่บันทึกจาก savePracticeSession มี elapsedMs>0 ทุกข้อที่ตอบจริง',
    savedAttempt && savedAttempt.perQuestion.every(p => p.elapsedMs > 0), JSON.stringify(savedAttempt && savedAttempt.perQuestion));

  await page.evaluate((id) => navigate('review', { attemptId: id }), savedAttempt.id);
  await page.waitForTimeout(600);
  const reviewRows = await page.evaluate(() => [1, 2].map(no => document.getElementById('rq-' + no)?.querySelector('.qRow')?.textContent || ''));
  check('practiceQuestionTime: หน้าทบทวนโชว์ badge เวลา "⏱" ให้ attempt จากโหมดแก้จุดอ่อนแล้ว (end-to-end, ไม่ต้องแก้ initReview เลย)',
    reviewRows.every(t => t.includes('⏱')), JSON.stringify(reviewRows));
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section: statsPage (v48.30) — บั๊ก 3 ข้อที่เจอจากการไล่เทสหน้า "ผลการฝึกซ้อม"
//  1. ลบการ์ด "คนละครึ่ง" ที่รวมคู่แล้ว ลบแค่ครึ่งหลัง เหลือครึ่งแรกค้างเป็นการ์ดคะแนนครึ่งเดียว
//  2. auto-switch แท็บตอนแท็บที่เลือกว่าง เขียนทับแท็บที่ผู้ใช้เลือกถาวร (ล้างตัวกรองก็ไม่กลับ)
//  3. ชื่อนักเรียนที่มี " หรือ < ทำ <option> ใน dropdown ขาดกลางคัน เลือกแล้วกรองไม่เจอ
// ─────────────────────────────────────────────────────────────────
currentSection = 'statsPage';
{
  const D = (d) => new Date(Date.now() - d * 86400000).toISOString();
  const at = (o) => ({ examSubject: 'คณิตศาสตร์', examType: 'mc', weighted: false, takerName: 'เด็กสถิติ',
    usedSeconds: 300, answers: {}, perQuestion: [], practiceMode: false, visitOrder: [], difficulty: 'develop', ...o });
  const statsCache = () => baseCache({
    exams: [
      mkExam('sxA', 'เลข ชุด A', 'คณิตศาสตร์'),
      mkExam('sxB', 'วิทย์ ชุด B', 'วิทยาศาสตร์', { order: 2 }),
    ],
    questions: { sxA: mkQ(), sxB: mkQ() },
    attempts: [
      at({ id: 's_real1', examId: 'sxA', examTitle: 'เลข ชุด A', score: 8, total: 10, startedAt: D(1), submittedAt: D(1) }),
      at({ id: 's_realB', examId: 'sxB', examTitle: 'วิทย์ ชุด B', examSubject: 'วิทยาศาสตร์', score: 5, total: 10, startedAt: D(2), submittedAt: D(2) }),
      at({ id: 's_half1', examId: 'sxA', examTitle: 'เลข ชุด A', score: 3, total: 5, startedAt: D(5), submittedAt: D(5), halfMode: true, halfQuota: 5 }),
      at({ id: 's_half2', examId: 'sxA', examTitle: 'เลข ชุด A', score: 4, total: 5, startedAt: D(4), submittedAt: D(4), halfMode: true, halfPart: 2, parentAttemptId: 's_half1', halfQuota: 5 }),
    ],
    members: [{ pin: '311257', name: 'เด็กสถิติ' }, { pin: '311258', name: 'เด็ก"<b>x' }],
  });
  const openStats = async (page) => { await page.evaluate(() => navigate('stats', {})); await page.waitForTimeout(500); };
  const cardIds = (page) => page.evaluate(() => [...document.querySelectorAll('#statsRows [data-review]')].map(b => b.getAttribute('data-review')));
  const clickTab = async (page, k) => { await page.evaluate((k) => document.querySelector(`#statsTabBar [data-tab="${k}"]`)?.click(), k); await page.waitForTimeout(300); };

  // ── 1. ลบการ์ดคนละครึ่งที่รวมคู่แล้ว ต้องลบทั้งคู่ ──
  {
    const { ctx, page } = await newSeededPage({ cache: statsCache() });
    await openStats(page);
    await clickTab(page, 'half');
    const before = await cardIds(page);
    const halfScore = await page.evaluate(() => (document.getElementById('statsRows').textContent.match(/\d+\/\d+/) || [])[0]);
    check('statsPage: แท็บคนละครึ่งรวมคู่เป็นการ์ดเดียว คะแนนรวม 7/10',
      before.length === 1 && halfScore === '7/10', JSON.stringify({ before, halfScore }));
    await page.evaluate(() => document.querySelector('#statsRows [data-del]')?.click());
    await page.waitForTimeout(250);
    await page.evaluate(() => document.getElementById('statsConfirmOk').click());
    await page.waitForTimeout(450);
    const left = await page.evaluate(() => (Store.load().attempts || []).map(a => a.id));
    check('statsPage: ลบการ์ดคนละครึ่ง → ลบทั้งคู่ ไม่เหลือครึ่งแรกค้างเป็นการ์ดคะแนนครึ่งเดียว',
      !left.includes('s_half1') && !left.includes('s_half2') && left.includes('s_real1'), JSON.stringify(left));
    await ctx.close();
  }

  // ── 2. ชื่อนักเรียนที่มีอักขระพิเศษต้องไม่ทำ dropdown ขาด ──
  {
    const { ctx, page } = await newSeededPage({ cache: statsCache() });
    await openStats(page);
    const opts = await page.evaluate(() => [...document.getElementById('statsFilterStudent').options].map(o => o.value));
    check('statsPage: ชื่อนักเรียนที่มี " และ < อยู่ใน dropdown ครบ ไม่ถูกตัดกลางคัน',
      opts.includes('เด็ก"<b>x'), JSON.stringify(opts));
    await ctx.close();
  }

  // ── 3. auto-switch แท็บต้องไม่แย่งแท็บที่ผู้ใช้เลือกถาวร ──
  {
    const { ctx, page } = await newSeededPage({ cache: statsCache() });
    await openStats(page);
    await clickTab(page, 'half');
    const picked = await page.evaluate(() => _statsState.activeTab);
    const setSubject = async (v) => { await page.evaluate((v) => { const s = document.getElementById('statsFilterSubject'); s.value = v; s.dispatchEvent(new Event('change')); }, v); await page.waitForTimeout(350); };
    await setSubject('วิทยาศาสตร์');   // แท็บคนละครึ่งว่าง → สลับให้ชั่วคราว
    const during = await page.evaluate(() => ({ state: _statsState.activeTab, shown: document.querySelector('#statsTabBar [data-tab][style*="800"]')?.getAttribute('data-tab') }));
    await setSubject('all');            // ล้างตัวกรอง
    const after = await page.evaluate(() => _statsState.activeTab);
    check('statsPage: กรองจนแท็บว่าง → สลับแสดงชั่วคราวได้ แต่ไม่เขียนทับแท็บที่ผู้ใช้เลือก',
      picked === 'half' && during.state === 'half' && during.shown === 'real', JSON.stringify({ picked, during }));
    check('statsPage: ล้างตัวกรองแล้วกลับไปแท็บ "คนละครึ่ง" ที่ผู้ใช้เลือกไว้เอง',
      after === 'half', JSON.stringify({ picked, after }));
    await ctx.close();
  }
}

// ─────────────────────────────────────────────────────────────────
// Section: statsDuo (v48.64p, preview) — หน้าผลการฝึกซ้อมส่วนบนใหม่ (แบบ 1B): ไทล์ 4 ใบ +
// ตารางคะแนนรายวิชา + ล่าสุด — ตาราง: คอลัมน์ = ลำดับครั้งของแต่ละวิชาเอง ชิดขวา (ช่องขวาสุด =
// ครั้งล่าสุด) วันที่อยู่ในช่อง เพราะแต่ละวิชาทำคนละวัน; ไม่รวมแก้จุดอ่อน, คนละครึ่งนับเป็น 1 ครั้ง
// ─────────────────────────────────────────────────────────────────
currentSection = 'statsDuo';
{
  const DAY = 86400000;
  function duoCache(now, extraAttempts = []) {
    const exams = [], attempts = [];
    const plan = [
      ['คณิตศาสตร์', 'm', [45, 55, 40, 60, 65, 55, 70, 80, 75], [26, 23, 20, 17, 14, 11, 8, 5, 2]],
      ['วิทยาศาสตร์', 's', [70, 65, 80, 85, 75, 80], [22, 18, 15, 10, 6, 1]],
      ['ภาษาอังกฤษ', 'e', [80, 85, 90, 85, 90, 95, 85, 95], [25, 21, 19, 16, 12, 9, 4, 0]],
    ];
    for (const [subj, k, pcts, ago] of plan) pcts.forEach((p, i) => {
      const id = `${k}${i + 1}`;
      exams.push(mkExam(id, `${subj} ชุดที่ ${i + 1}`, subj, { questionCount: 20 }));
      attempts.push({ id: 'att_' + id, examId: id, examTitle: `${subj} ชุดที่ ${i + 1}`, examSubject: subj, takerName: 'นนท์',
        startedAt: new Date(now - ago[i] * DAY).toISOString(), submittedAt: new Date(now - ago[i] * DAY).toISOString(),
        usedSeconds: 1500, score: p / 5, total: 20, perQuestion: [], practiceMode: false });
    });
    // คนละครึ่ง 1 คู่ (ต้องรวมเป็น 1 ช่อง 75%) + แก้จุดอ่อน 1 ครั้ง (ต้องไม่ขึ้นในตาราง)
    exams.push(mkExam('t1', 'ภาษาไทย ชุดที่ 1', 'ภาษาไทย', { questionCount: 20 }));
    const t3 = new Date(now - 3 * DAY).toISOString();
    attempts.push({ id: 'att_t1a', examId: 't1', examTitle: 'ภาษาไทย ชุดที่ 1', examSubject: 'ภาษาไทย', takerName: 'นนท์', halfMode: true, halfPart: 1, startedAt: t3, score: 8, total: 10, perQuestion: [] });
    // ครึ่งหลังเริ่มหลังครึ่งแรกเสมอในข้อมูลจริง — mergeHalfModePairs พึ่งลำดับนี้ (เรียงใหม่→เก่า)
    attempts.push({ id: 'att_t1b', examId: 't1', examTitle: 'ภาษาไทย ชุดที่ 1', examSubject: 'ภาษาไทย', takerName: 'นนท์', halfMode: true, halfPart: 2, parentAttemptId: 'att_t1a', startedAt: new Date(now - 3 * DAY + 3600000).toISOString(), score: 7, total: 10, perQuestion: [] });
    attempts.push({ id: 'att_wp', examId: 'm1', examTitle: 'แก้จุดอ่อน', examSubject: 'คณิตศาสตร์', takerName: 'นนท์', mode: 'weakness_practice', startedAt: t3, score: 3, total: 5, perQuestion: [] });
    // m6 (55%, 11 วันก่อน) ถูกแก้จุดอ่อนทีหลัง (2 วันก่อน, อยู่หลัง m6 เอง) → ต้องขึ้น ✓ ที่ช่อง m6
    attempts.push({ id: 'att_wp_m6', examId: 'm6', examTitle: 'แก้จุดอ่อน', examSubject: 'คณิตศาสตร์', takerName: 'นนท์', mode: 'weakness_practice', startedAt: new Date(now - 2 * DAY).toISOString(), score: 4, total: 5, perQuestion: [] });
    return baseCache({ exams, attempts: attempts.concat(extraAttempts) });
  }

  // ── iPad แนวนอน ──
  const now = Date.now();
  const { ctx, page } = await newSeededPage({ cache: duoCache(now), viewport: { width: 1180, height: 820 }, file: 'index.html' });
  await page.evaluate(() => navigate('stats'));
  await page.waitForTimeout(500);
  const d = await page.evaluate(() => {
    const tiles = [...document.querySelectorAll('#statsDuo .sd-tile')].map(t => t.textContent.replace(/\s+/g, ' ').trim());
    const rows = [...document.querySelectorAll('#statsDuo .sd-row')].map(r => ({
      name: r.querySelector('.sd-sn').textContent,
      empties: r.querySelectorAll('.sd-emptycell').length,
      cells: [...r.querySelectorAll('button.sd-cell')].map(b => b.textContent.replace(/\s+/g, ' ').trim()),
      lastIsLatest: r.querySelector('.sd-cells').lastElementChild.classList.contains('sd-last'),
    }));
    return { tiles, rows, recent: document.querySelectorAll('#statsDuo .sd-rc').length };
  });
  const allPcts = [45, 55, 40, 60, 65, 55, 70, 80, 75, 70, 65, 80, 85, 75, 80, 80, 85, 90, 85, 90, 95, 85, 95, 75];
  const expAvg = Math.round(allPcts.reduce((a, b) => a + b, 0) / allPcts.length);
  check('statsDuo: ไทล์ชุดล่าสุด = 19/20 ภาษาอังกฤษ', d.tiles[0] && d.tiles[0].includes('19/20') && d.tiles[0].includes('ภาษาอังกฤษ'), d.tiles[0]);
  check(`statsDuo: ไทล์เฉลี่ย = ${expAvg}% (คนละครึ่งรวมเป็น 1 ครั้ง, ไม่รวมแก้จุดอ่อน)`, d.tiles[1] && d.tiles[1].includes(expAvg + '%'), d.tiles[1]);
  check('statsDuo: ไทล์จำนวน = 24 ชุด', d.tiles[2] && d.tiles[2].includes('24 ชุด'), d.tiles[2]);
  check('statsDuo: ไทล์ทำติดต่อกัน = 7 วัน (นับวันที่ทำแก้จุดอ่อนด้วย)', d.tiles[3] && d.tiles[3].includes('7 วัน'), d.tiles[3]);
  check('statsDuo: เรียงวิชาตามลำดับ SUBJ_COLOR (คณิต/วิทย์/ไทย/อังกฤษ)', JSON.stringify(d.rows.map(r => r.name)) === JSON.stringify(['คณิตศาสตร์', 'วิทยาศาสตร์', 'ภาษาไทย', 'ภาษาอังกฤษ']), JSON.stringify(d.rows.map(r => r.name)));
  const math = d.rows[0], sci = d.rows[1], thai = d.rows[2];
  check('statsDuo: คณิต 9 ครั้ง → โชว์ 8 ครั้งล่าสุด (ครั้งแรก 45% ถูกตัด)', math.cells.length === 8 && math.cells[0].startsWith('55%'), JSON.stringify(math.cells));
  check('statsDuo: วิทย์ 6 ครั้ง → ชิดขวา มีช่องเส้นประ 2 ช่องด้านซ้าย', sci.empties === 2 && sci.cells.length === 6, JSON.stringify(sci));
  check('statsDuo: คนละครึ่งรวมเป็นช่องเดียว 75%', thai.cells.length === 1 && thai.cells[0].startsWith('75%'), JSON.stringify(thai));
  check('statsDuo: ช่องขวาสุดของทุกแถว = ครั้งล่าสุด (กรอบหนา)', d.rows.every(r => r.lastIsLatest), JSON.stringify(d.rows.map(r => r.lastIsLatest)));
  check('statsDuo: การ์ด "ล่าสุด" 5 ใบ', d.recent === 5, d.recent);
  const layout = await page.evaluate(() => ({
    subjAfterRows: !!(document.getElementById('statsRows').compareDocumentPosition(document.getElementById('statsSubjAvg')) & Node.DOCUMENT_POSITION_FOLLOWING),
    subjStillRenders: document.getElementById('statsSubjAvg').children.length > 0,
  }));
  check('statsDuo: การ์ดรายวิชาเดิม (#statsSubjAvg) ย้ายไปอยู่หลังรายการ และยังเรนเดอร์อยู่', layout.subjAfterRows && layout.subjStillRenders, JSON.stringify(layout));

  // ✓ badge "แก้จุดอ่อนแล้ว" — m6 (55%, 11 วันก่อน) มี weakness_practice ทีหลัง ต้องขึ้น ✓ เฉพาะช่องนั้น
  // ช่องเดียว ไม่ใช่ทุกช่อง, ไม่กระทบตัวเลข % เดิม, และมี legend อธิบายไว้ด้วย
  const badgeInfo = await page.evaluate(() => {
    // m6 = 11 วันก่อน — คำนวณวันที่จากเวลาปัจจุบัน (ห้ามฮาร์ดโค้ดเดือน ไม่งั้นพังข้ามเดือน)
    const m6d = new Date(Date.now() - 11 * 86400000).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' });
    const mathCells = [...document.querySelectorAll('#statsDuo .sd-row')[0].querySelectorAll('button.sd-cell')];
    return {
      totalFixedBadges: document.querySelectorAll('#statsDuo .sd-card .sd-fixed').length - 1, // -1 กัน badge ตัวอย่างใน legend
      m6HasBadge: mathCells.some(c => c.textContent.includes('55%') && c.textContent.includes(m6d) && c.querySelector('.sd-fixed')),
      m6Label: mathCells.find(c => c.textContent.includes('55%') && c.textContent.includes(m6d))?.getAttribute('aria-label') || '',
      othersClean: mathCells.filter(c => !(c.textContent.includes('55%') && c.textContent.includes(m6d))).every(c => !c.querySelector('.sd-fixed')),
      legendHasNote: document.querySelector('#statsDuo .sd-legend')?.textContent.includes('แก้จุดอ่อนแล้ว'),
    };
  });
  check('statsDuo: ✓ ขึ้นเฉพาะช่อง m6 ที่ถูกแก้จุดอ่อนทีหลังจริง (1 ช่องเดียวในทั้งตาราง)', badgeInfo.totalFixedBadges === 1 && badgeInfo.m6HasBadge, JSON.stringify(badgeInfo));
  check('statsDuo: aria-label ของช่อง m6 มีคำว่า "แก้จุดอ่อนแล้ว" ต่อท้าย', badgeInfo.m6Label.includes('แก้จุดอ่อนแล้ว'), badgeInfo.m6Label);
  check('statsDuo: ช่องอื่นๆ ในแถวคณิตไม่มี ✓ ติดมาด้วย (m1 ที่มี weakness_practice ก็ถูกตัดพ้นจอไปแล้ว)', badgeInfo.othersClean, JSON.stringify(badgeInfo));
  check('statsDuo: legend อธิบายความหมาย ✓ ไว้ด้วย', badgeInfo.legendHasNote, badgeInfo.legendHasNote);

  // ตัวเลือกนักเรียน (ครู) ย้ายขึ้นมาอยู่เหนือ #statsDuo และปรับสไตล์ตาม theme (.sd-studentbar)
  const studentBar = await page.evaluate(() => {
    const wrap = document.getElementById('statsStudentFilterWrap');
    return {
      hasClass: wrap.classList.contains('sd-studentbar'),
      aboveDuo: !!(wrap.compareDocumentPosition(document.getElementById('statsDuo')) & Node.DOCUMENT_POSITION_FOLLOWING),
      visible: getComputedStyle(wrap).display !== 'none',
      hasSelect: !!wrap.querySelector('#statsFilterStudent'),
    };
  });
  check('statsDuo: กล่องเลือกนักเรียน (.sd-studentbar) อยู่เหนือ #statsDuo และโชว์ให้ครูเห็น', studentBar.hasClass && studentBar.aboveDuo && studentBar.visible && studentBar.hasSelect, JSON.stringify(studentBar));

  // กรอง 7 วัน → เหลือเฉพาะครั้งใน 7 วัน, และต้องรอด re-render จาก Firestore listener
  await page.click('#statsPillWeek');
  await page.waitForTimeout(300);
  const weekCells = await page.evaluate(() => document.querySelectorAll('#statsDuo button.sd-cell').length);
  await page.evaluate(() => navigate('stats'));
  await page.waitForTimeout(400);
  const weekCellsAfter = await page.evaluate(() => document.querySelectorAll('#statsDuo button.sd-cell').length);
  check('statsDuo: ปุ่ม "7 วันล่าสุด" เหลือ 7 ช่อง และรอด navigate(stats) ซ้ำ', weekCells === 7 && weekCellsAfter === 7, JSON.stringify({ weekCells, weekCellsAfter }));

  // แตะช่องล่าสุดของวิทย์ → หน้าทบทวนของชุดนั้น
  await page.evaluate(() => document.querySelectorAll('#statsDuo .sd-row')[1].querySelector('.sd-last').click());
  await page.waitForTimeout(500);
  const rv = await page.evaluate(() => ({ active: document.querySelector('.page.active')?.id, title: document.getElementById('reviewTitle')?.textContent || '' }));
  check('statsDuo: แตะช่องล่าสุดวิทย์ → เปิดหน้าทบทวนชุดที่ 6', rv.active === 'page-review' && rv.title.includes('วิทยาศาสตร์ ชุดที่ 6'), JSON.stringify(rv));
  await ctx.close();

  // ── มือถือ 390px: เหลือ 4 ช่องล่าสุดต่อวิชา ไม่ล้นแนวนอน ──
  const { ctx: ctx2, page: page2 } = await newSeededPage({ cache: duoCache(Date.now()), viewport: { width: 390, height: 844 }, file: 'index.html' });
  await page2.evaluate(() => navigate('stats'));
  await page2.waitForTimeout(500);
  const mob = await page2.evaluate(() => {
    const r = document.querySelector('#statsDuo .sd-row');
    const vis = [...r.querySelectorAll('.sd-cells > *')].filter(c => c.offsetParent !== null);
    return { visible: vis.length, lastVisibleIsLatest: vis[vis.length - 1].classList.contains('sd-last'), sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth };
  });
  check('statsDuo: มือถือโชว์ 4 ช่องล่าสุด (ช่องสุดท้าย = ล่าสุด) และไม่ล้นแนวนอน', mob.visible === 4 && mob.lastVisibleIsLatest && mob.sw <= mob.cw, JSON.stringify(mob));
  await ctx2.close();

  // ── ครูดู "ทั้งหมด" + มีนักเรียน 2 คน → streak "—" + โน้ตรวมทุกคน; ไม่มีข้อมูล → การ์ดว่าง ──
  const other = { id: 'att_x', examId: 'm1', examTitle: 'คณิตศาสตร์ ชุดที่ 1', examSubject: 'คณิตศาสตร์', takerName: 'เด็กอีกคน', startedAt: new Date(Date.now() - DAY).toISOString(), score: 10, total: 20, perQuestion: [] };
  const { ctx: ctx3, page: page3 } = await newSeededPage({ cache: duoCache(Date.now(), [other]), viewport: { width: 1180, height: 820 }, file: 'index.html' });
  await page3.evaluate(() => navigate('stats'));
  await page3.waitForTimeout(500);
  const multi = await page3.evaluate(() => ({ streak: document.querySelectorAll('#statsDuo .sd-tile')[3]?.textContent || '', note: document.querySelector('#statsDuo .sd-ct')?.textContent || '' }));
  check('statsDuo: ครูดูทั้งหมด (2 คน) → streak "—" + โน้ต "รวมนักเรียนทุกคน"', multi.streak.includes('—') && multi.note.includes('รวมนักเรียนทุกคน'), JSON.stringify(multi));
  await page3.evaluate(() => { Store._cache.attempts = []; navigate('stats'); });
  await page3.waitForTimeout(400);
  const empty = await page3.evaluate(() => document.getElementById('statsDuo').textContent);
  check('statsDuo: ไม่มีข้อมูล → การ์ด "ยังไม่มีผลการฝึกในช่วงนี้"', empty.includes('ยังไม่มีผลการฝึกในช่วงนี้'), empty.slice(0, 80));
  await ctx3.close();

  // นักเรียน (ไม่ใช่ครู) ต้องไม่เห็นกล่องเลือกนักเรียนเลย
  const { ctx: ctx4, page: page4 } = await newSeededPage({ role: 'student', name: 'นนท์', cache: duoCache(Date.now()), viewport: { width: 1180, height: 820 }, file: 'index.html' });
  await page4.evaluate(() => navigate('stats'));
  await page4.waitForTimeout(500);
  const studentHidden = await page4.evaluate(() => getComputedStyle(document.getElementById('statsStudentFilterWrap')).display);
  check('statsDuo: นักเรียน (ไม่ใช่ครู) ไม่เห็นกล่องเลือกนักเรียน', studentHidden === 'none', studentHidden);
  await ctx4.close();
}

// ─────────────────────────────────────────────────────────────────
// Section: versionAutoUpdate (v48.44) — PWA ติดตั้งจากไอคอนโฮมสกรีน (manifest start_url
// ตายตัว "/Quiz-app/") เจอบั๊กค้างเวอร์ชันเก่าตลอด: reload ตอนกดยืนยันอัพเดทเดิมไปที่ URL
// คนละอันกับ start_url (?_v=... vs ตัวเปล่า) เลยไม่เคยล้าง cache ที่ค้างอยู่หลัง start_url
// นั้นสักที — แก้ด้วยการ auto-reload เงียบๆ เฉพาะการเช็คครั้งแรกสุดหลังเปิดแอป (ไม่มีอะไร
// ให้เสีย) ส่วนเช็ครอบถัดไป/ตอนอยู่กลางข้อสอบยังคง confirm() เหมือนเดิมทุกประการ
// หมายเหตุ: `_currentPage` เป็น page-scoped `let` (classic script แชร์ global lexical env
// เดียวกัน) ไม่ใช่ `window` property — ต้องตั้งผ่าน page.evaluate() หลังสคริปต์จริงของแอป
// รันไปแล้ว (ไม่ใช่ผ่าน addInitScript ซึ่งจะชน TDZ ก่อน `let _currentPage='home'` ของแอปเอง)
// ─────────────────────────────────────────────────────────────────
currentSection = 'versionAutoUpdate';
{
  // 1: เช็คครั้งแรกสุดหลังเปิดแอป (boot จริง) + เจอ mismatch + ไม่ได้อยู่หน้า take/practice
  //    → ต้อง auto-reload เงียบๆ (URL เปลี่ยนเป็น ?_v=...) โดยไม่เรียก confirm() เลย
  {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    page.on('dialog', d => d.dismiss());
    await page.addInitScript(() => {
      window._confirmCalls = 0;
      window.confirm = () => { window._confirmCalls++; return false; };
      const origFetch = window.fetch;
      window.fetch = (url, opts) => {
        if (String(url).includes('version.json')) {
          return Promise.resolve({ ok: true, json: async () => ({ version: 'v99.99' }) });
        }
        return origFetch(url, opts);
      };
    });
    const urlBefore = BASE + '/index.html';
    await page.goto(urlBefore, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1200); // real load event + 500ms timer + fetch round-trip
    const urlAfter = page.url();
    const confirmCalls = await page.evaluate(() => window._confirmCalls || 0).catch(() => 0);
    check('versionAutoUpdate: เช็คแรกสุดหลังเปิดแอป + mismatch + ไม่ได้อยู่หน้า take/practice → auto-reload เงียบๆ ไม่เรียก confirm()',
      urlAfter.includes('?_v=') && confirmCalls === 0,
      'before=' + urlBefore + ' after=' + urlAfter + ' confirmCalls=' + confirmCalls);
    await ctx.close();
  }

  // 2: เช็คครั้งแรกสุด + เจอ mismatch + อยู่หน้า take (กำลังทำข้อสอบ) → ต้องเด้ง confirm()
  //    เหมือนเดิม ห้าม auto-reload ทับคนที่กำลังทำข้อสอบอยู่
  {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    let dialogSeen = false;
    page.on('dialog', d => { dialogSeen = true; d.dismiss(); });
    await page.addInitScript(() => {
      const origFetch = window.fetch;
      window.fetch = (url, opts) => {
        if (String(url).includes('version.json')) {
          return Promise.resolve({ ok: true, json: async () => ({ version: 'v99.99' }) });
        }
        return origFetch(url, opts);
      };
    });
    const urlBefore = BASE + '/index.html';
    await page.goto(urlBefore, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => { _currentPage = 'take'; });
    await page.waitForTimeout(1200);
    const urlAfter = page.url();
    check('versionAutoUpdate: เช็คแรกสุด + mismatch + อยู่หน้า take → เด้ง confirm() เหมือนเดิม ไม่ auto-reload',
      dialogSeen === true && urlAfter === urlBefore,
      'before=' + urlBefore + ' after=' + urlAfter + ' dialogSeen=' + dialogSeen);
    await ctx.close();
  }

  // 3: เช็คแรกสุดเจอเวอร์ชันตรงกัน (no-op ไม่เกิดอะไร) แล้วเช็ครอบสอง (จำลอง interval/
  //    foreground) เจอ mismatch → ต้องกลับไปใช้ confirm() เหมือนเดิม (auto-reload เงียบๆ
  //    ใช้ได้แค่ครั้งเดียวจริงๆ ไม่ใช่ทุกครั้งที่ยังไม่เคย mismatch)
  {
    // อ่าน CURRENT_VERSION จริงจากไฟล์ (ไม่ hardcode) กัน test เพี้ยนเงียบๆ ทุกครั้งที่ bump
    // เวอร์ชัน — CURRENT_VERSION เป็น const ในตัว IIFE เข้าถึงจาก page.evaluate ไม่ได้
    const _indexSrc = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const _realCurrentVersion = (_indexSrc.match(/const CURRENT_VERSION = '([^']+)'/) || [])[1];
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    let dialogSeen = false;
    page.on('dialog', d => { dialogSeen = true; d.dismiss(); });
    await page.addInitScript((matchingVersion) => {
      const origFetch = window.fetch;
      let fetchCount = 0;
      window.fetch = (url, opts) => {
        if (String(url).includes('version.json')) {
          fetchCount++;
          if (fetchCount === 1) return Promise.resolve({ ok: true, json: async () => ({ version: matchingVersion }) });
          return Promise.resolve({ ok: true, json: async () => ({ version: 'v99.99' }) });
        }
        return origFetch(url, opts);
      };
    }, _realCurrentVersion);
    const urlBefore = BASE + '/index.html';
    await page.goto(urlBefore, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1200); // เช็คแรกสุด (จริง) resolve แบบ no-op (ตรงกัน)
    await page.evaluate(() => window.checkVersion()); // เช็คครั้งที่สอง (manual) → mismatch
    await page.waitForTimeout(300);
    const urlAfter = page.url();
    check('versionAutoUpdate: เช็คแรกตรงกัน (no-op) แล้วเช็ครอบสอง mismatch → เด้ง confirm() ไม่ auto-reload',
      dialogSeen === true && urlAfter === urlBefore,
      'before=' + urlBefore + ' after=' + urlAfter + ' dialogSeen=' + dialogSeen);
    await ctx.close();
  }
}

// ─────────────────────────────────────────────────────────────────
// Section: examCardIcons (v48.45) — การ์ดรายข้อสอบ (ระดับที่ 3 ของ exams page) เปลี่ยน
// emoji ทั้งหมด (📝⏱🏆⚠️🎯⏸️🤝📤🔗🧹✓▶) เป็น stroke icon จาก _ICONS/_icon() และเปลี่ยน
// สี badge แบบ pastel Tailwind เดิมเป็นโทน Apple HIG เดียวกับส่วนอื่นของหน้า — ไม่แตะ
// logic/data-attribute ใดๆ เลย (resume-ticker, assign modal, weakness reset ยังทำงานเหมือนเดิม)
// ─────────────────────────────────────────────────────────────────
currentSection = 'examCardIcons';
{
  const emojiCount = (text) => (text.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || []).length;
  const now = Date.now();
  const iconsCache = () => baseCache({
    exams: [
      mkExam('ic1', 'เลข ชุด 1', 'คณิตศาสตร์'),
      mkExam('ic2', 'เลข ชุด 2', 'คณิตศาสตร์'),
    ],
    questions: { ic1: mkQ(), ic2: mkQ() },
    attempts: [
      { id: 'icatt1', examId: 'ic1', examTitle: 'เลข ชุด 1', examSubject: 'คณิตศาสตร์', takerName: 'เด็กทดสอบ', score: 8, total: 10, startedAt: now - 100000, submittedAt: now - 90000, usedSeconds: 300, answers: {}, perQuestion: [], mode: 'normal' },
    ],
    members: [{ pin: '311257', name: 'เด็กทดสอบ' }],
  });

  // 1: มุมมองนักเรียน — resume-badge (ค้างทำ), score-badge, ไม่มี emoji เหลือเลย
  {
    const { ctx, page } = await newSeededPage({ role: 'student', name: 'เด็กทดสอบ', cache: iconsCache(), viewport: { width: 500, height: 900 } });
    await page.evaluate((now) => {
      localStorage.setItem('nanont:takeResume:เด็กทดสอบ', JSON.stringify({
        examId: 'ic2', startedAt: now - 60000, pauseOffset: 0, pausedAt: now, practiceMode: false, halfMode: false, takerName: 'เด็กทดสอบ',
      }));
    }, now);
    await page.evaluate(() => navigate('exams'));
    await page.waitForTimeout(300);
    await page.evaluate(() => document.querySelector('#examsSubjGrid [data-subj="คณิตศาสตร์"]').click());
    await page.waitForTimeout(300);

    const examsListHtml = await page.evaluate(() => document.getElementById('examsList').innerHTML);
    check('examCardIcons: มุมมองนักเรียน — ไม่มี emoji เหลือใน #examsList เลย', emojiCount(examsListHtml) === 0, 'count=' + emojiCount(examsListHtml));

    const hasScoreBadgeSvg = await page.evaluate(() => !!document.querySelector('.score-badge svg'));
    check('examCardIcons: score-badge มี SVG icon (trophy) แทน emoji', hasScoreBadgeSvg === true);

    const resumeBadge = await page.evaluate(() => {
      const b = document.querySelector('.resume-badge');
      return b ? { hasSvg: !!b.querySelector('svg'), dataStartedAt: b.getAttribute('data-startedAt'), dataResumeId: b.getAttribute('data-resumeid') } : null;
    });
    check('examCardIcons: resume-badge มี SVG icon + data-attribute ครบ (ticker ยัง query ได้)',
      resumeBadge && resumeBadge.hasSvg && !!resumeBadge.dataStartedAt && !!resumeBadge.dataResumeId, JSON.stringify(resumeBadge));

    const resumeTimeText = await page.evaluate(() => document.querySelector('.resume-badge .resume-time')?.textContent);
    check('examCardIcons: resume-badge ticker render ค่า MM:SS ถูกต้อง (ไม่ throw)',
      /^เวลาเหลือ \d{2}:\d{2}$/.test(resumeTimeText || ''), resumeTimeText);

    await ctx.close();
  }

  // 2: มุมมองครู — admin per-student block, copy-link button, assign button
  {
    const { ctx, page } = await newSeededPage({ role: 'teacher', name: 'Admin', cache: iconsCache(), viewport: { width: 1280, height: 900 } });
    await page.evaluate(() => navigate('exams'));
    await page.waitForTimeout(300);
    await page.evaluate(() => document.querySelector('#examsSubjGrid [data-subj="คณิตศาสตร์"]').click());
    await page.waitForTimeout(300);

    const examsListHtml = await page.evaluate(() => document.getElementById('examsList').innerHTML);
    check('examCardIcons: มุมมองครู — ไม่มี emoji เหลือใน #examsList เลย', emojiCount(examsListHtml) === 0, 'count=' + emojiCount(examsListHtml));

    const copyLinkBtn = await page.evaluate(() => {
      const b = document.querySelector('[onclick^="copyExamLink"]');
      return b ? { hasSvg: !!b.querySelector('svg'), className: b.className } : null;
    });
    check('examCardIcons: ปุ่มคัดลอกลิงก์ใช้ class exam-row-icon-btn + SVG icon',
      copyLinkBtn && copyLinkBtn.hasSvg && copyLinkBtn.className.includes('exam-row-icon-btn'), JSON.stringify(copyLinkBtn));

    const assignBtnHasSvg = await page.evaluate(() => {
      const btns = [...document.querySelectorAll('.examCard button')];
      const assignBtn = btns.find(b => b.textContent.includes('ส่งให้นักเรียน'));
      return assignBtn ? !!assignBtn.querySelector('svg') : null;
    });
    check('examCardIcons: ปุ่ม "ส่งให้นักเรียน" มี SVG icon', assignBtnHasSvg === true);

    const resetBtnExists = await page.evaluate(() => !!document.querySelector('[data-resetweakness]'));
    check('examCardIcons: admin per-student block ยังโชว์ปุ่มล้างจุดอ่อนตามเดิม', resetBtnExists === true);

    await ctx.close();
  }
}

// ─────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────
// Section: ตัวเลือกที่ 5 "จ" (ต่อข้อ) — ปุ่ม + ในหน้ากรอกเฉลย กดค้าง 2 วิ สลับ + ⇄ จ
// เก็บเป็น 'E' + q.optCount===5 ; ข้อเก่าไม่มีฟิลด์ = 4 ตัวเหมือนเดิม
// ─────────────────────────────────────────────────────────────────
currentSection = 'choiceE';
{
  const CE_FILE = 'index.html';
  const mkQE = () => [
    { id: 'q1', no: 1, number: 1, page: 1, correct: 'A', choices: { A: '', B: '', C: '', D: '' } },
    { id: 'q2', no: 2, number: 2, page: 1, correct: 'B', choices: { A: '', B: '', C: '', D: '' } },
    { id: 'q3', no: 3, number: 3, page: 1, correct: 'C', choices: { A: '', B: '', C: '', D: '' } },
  ];

  // ── editor: กดค้างสลับ + ⇄ จ ──
  {
    const { ctx, page } = await newSeededPage({
      file: CE_FILE, viewport: { width: 1280, height: 900 },
      cache: baseCache({ exams: [mkExam('ce1', 'ทดสอบ 5 ตัวเลือก', 'วิทยาศาสตร์', { questionCount: 3 })], questions: { ce1: mkQE() } }),
    });
    await page.evaluate(() => navigate('admin_editor', { id: 'ce1' }));
    await page.waitForTimeout(500);
    const cnt = await page.evaluate(() => ({
      plus: document.querySelectorAll('#editorTbody .optToggle').length,
      btns: document.querySelectorAll('#editorTbody .correctBtn').length,
    }));
    check('choiceE editor: ทุกแถวมีปุ่ม + (3) และปุ่ม ก-ง ยังมี 4 ปุ่มต่อแถว (12)', cnt.plus === 3 && cnt.btns === 12, JSON.stringify(cnt));

    const box = async (sel) => page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, sel);
    const rowSel = (n, cls) => `#editorTbody tr:nth-child(${n}) ${cls}`;
    const saved = async () => { await page.evaluate(() => document.getElementById('editorSave').click()); await page.waitForTimeout(200); return page.evaluate(() => Store.load().questions['ce1'].map(q => ({ c: q.correct, o: q.optCount }))); };

    // แตะสั้น → ไม่สลับ
    await page.evaluate((s) => document.querySelector(s).click(), rowSel(1, '.optToggle'));
    check('choiceE editor: แตะ + สั้นๆ ไม่เพิ่ม จ', (await page.evaluate(() => document.querySelectorAll('#editorTbody .optE').length)) === 0);

    // ปล่อยก่อน 2 วิ → ไม่สลับ
    let p = await box(rowSel(1, '.optToggle'));
    await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.waitForTimeout(1400); await page.mouse.up(); await page.waitForTimeout(200);
    check('choiceE editor: กดค้างแค่ 1.4 วิ แล้วปล่อย → ยังเป็น +', (await page.evaluate(() => document.querySelectorAll('#editorTbody .optE').length)) === 0);

    // ขยับนิ้ว/เมาส์ระหว่างกด (เช่นเลื่อนตาราง) → ยกเลิก
    p = await box(rowSel(1, '.optToggle'));
    await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.waitForTimeout(400); await page.mouse.move(p.x + 3, p.y + 30); await page.waitForTimeout(1900); await page.mouse.up(); await page.waitForTimeout(200);
    check('choiceE editor: ขยับ >8px ระหว่างกดค้าง → ไม่สลับ', (await page.evaluate(() => document.querySelectorAll('#editorTbody .optE').length)) === 0);

    // กดค้าง 2.1 วิ → เป็น จ (เฉพาะข้อ 1)
    p = await box(rowSel(1, '.optToggle'));
    await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.waitForTimeout(2150); await page.mouse.up(); await page.waitForTimeout(250);
    const after1 = await page.evaluate(() => ({
      e: document.querySelectorAll('#editorTbody .optE').length,
      row1: document.querySelector('#editorTbody tr:nth-child(1) .optE')?.textContent,
      plus: document.querySelectorAll('#editorTbody .optToggle').length,
      sel: document.querySelector('#editorTbody tr:nth-child(1) .optE')?.classList.contains('selected'),
    }));
    check('choiceE editor: กดค้าง 2 วิ → ข้อ 1 เป็นปุ่ม จ, ข้ออื่นยังเป็น +', after1.e === 1 && after1.row1 === 'จ' && after1.plus === 2, JSON.stringify(after1));
    check('choiceE editor: ปล่อยนิ้วหลังสลับ ไม่เลือก จ เป็นเฉลยทันที (กลืน click)', after1.sel === false, JSON.stringify(after1));
    let s = await saved();
    check('choiceE editor: บันทึกแล้ว q1.optCount=5, ข้ออื่นไม่มี optCount, เฉลยเดิมไม่เปลี่ยน', s[0].o === 5 && s[1].o === undefined && s[2].o === undefined && s[0].c === 'A', JSON.stringify(s));

    // แตะ จ → เป็นเฉลย E
    await page.evaluate((s) => document.querySelector(s).click(), rowSel(1, '.optE'));
    s = await saved();
    check('choiceE editor: แตะ จ → q.correct==="E"', s[0].c === 'E', JSON.stringify(s));

    // กดค้าง จ → กลับเป็น + และล้างเฉลย E
    p = await box(rowSel(1, '.optE'));
    await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.waitForTimeout(2150); await page.mouse.up(); await page.waitForTimeout(250);
    s = await saved();
    const back = await page.evaluate(() => ({ e: document.querySelectorAll('#editorTbody .optE').length, plus: document.querySelectorAll('#editorTbody .optToggle').length }));
    check('choiceE editor: กดค้าง จ 2 วิ → กลับเป็น + และล้างเฉลย E (optCount หาย)', back.e === 0 && back.plus === 3 && s[0].o === undefined && s[0].c === '', JSON.stringify({ back, s }));
    await ctx.close();
  }

  // มือถือ: 5 ปุ่มในแถวเดียวไม่ล้น
  {
    const { ctx, page } = await newSeededPage({
      file: CE_FILE, viewport: { width: 375, height: 800 },
      cache: baseCache({ exams: [mkExam('ce1', 'ทดสอบ 5 ตัวเลือก', 'วิทยาศาสตร์', { questionCount: 3 })], questions: { ce1: mkQE().map((q, i) => i === 0 ? { ...q, optCount: 5 } : q) } }),
    });
    await page.evaluate(() => navigate('admin_editor', { id: 'ce1' }));
    await page.waitForTimeout(500);
    const m = await page.evaluate(() => {
      const cell = document.querySelector('#editorTbody tr:nth-child(1) .correctBtns');
      const bs = [...cell.children].map(b => b.getBoundingClientRect());
      const wrap = document.querySelector('#page-admin_editor .tableBox');
      return { n: bs.length, minW: Math.min(...bs.map(b => b.width)), sameRow: new Set(bs.map(b => Math.round(b.y))).size, overflow: wrap.scrollWidth > wrap.clientWidth + 1 };
    });
    check('choiceE editor มือถือ 375px: 5 ปุ่มอยู่แถวเดียว กว้าง ≥30px ไม่ล้นแนวนอน', m.n === 5 && m.sameRow === 1 && m.minW >= 30 && !m.overflow, JSON.stringify(m));
    await ctx.close();
  }

  // ── หน้าทำข้อสอบ: ข้อ 5 ตัวเลือก + ให้คะแนน ──
  {
    const cache = baseCache({
      exams: [mkExam('ce2', 'ชุด 5 ตัวเลือก', 'วิทยาศาสตร์', { questionCount: 2 })],
      questions: { ce2: [
        { id: 'q1', no: 1, number: 1, page: 1, correct: 'E', optCount: 5, choices: { A: '', B: '', C: '', D: '' } },
        { id: 'q2', no: 2, number: 2, page: 1, correct: 'A', choices: { A: '', B: '', C: '', D: '' } },
      ] },
    });
    const { ctx, page } = await newSeededPage({ file: CE_FILE, cache, viewport: { width: 390, height: 844 } });
    await page.evaluate(() => navigate('take', { id: 'ce2', takerName: 'เด็กจ' }));
    await page.waitForTimeout(500);
    await page.evaluate(() => { const b = document.getElementById('takeStartBtn') || [...document.querySelectorAll('button')].find(x => /เริ่ม/.test(x.textContent)); if (b && !window._takeState?.started) b.click(); });
    await page.waitForTimeout(500);
    const labels = () => page.evaluate(() => [...document.querySelectorAll('#takeChoices .choice')].map(e => e.textContent.trim()));
    check('choiceE take: ข้อ 1 (optCount=5) มีตัวเลือก ก ข ค ง จ', JSON.stringify(await labels()) === JSON.stringify(['ก', 'ข', 'ค', 'ง', 'จ']), JSON.stringify(await labels()));
    const lay = await page.evaluate(() => {
      const cs = [...document.querySelectorAll('#takeChoices .choice')].map(e => e.getBoundingClientRect());
      const wrap = document.getElementById('takeChoices').getBoundingClientRect();
      const last = cs[4];
      return { n: cs.length, lastFull: Math.abs(last.width - wrap.width) < 3, rows: new Set(cs.map(c => Math.round(c.y))).size, tall: Math.min(...cs.map(c => c.height)) };
    });
    check('choiceE take มือถือ: จ เต็มแถวล่าง (2+2+1 = 3 แถว) และกดได้สูง ≥28px', lay.n === 5 && lay.lastFull && lay.rows === 3 && lay.tall >= 28, JSON.stringify(lay));
    await page.evaluate(() => [...document.querySelectorAll('#takeChoices .choice')].find(e => e.textContent.trim() === 'จ').click());
    await page.waitForTimeout(150);
    check('choiceE take: เลือก จ แล้วเก็บเป็น E', (await page.evaluate(() => _takeState.answers['q1'])) === 'E');
    await page.evaluate(() => document.querySelectorAll('#takeNums .numBtn')[1].click());
    await page.waitForTimeout(150);
    check('choiceE take: ข้อ 2 (ไม่มี optCount) ยังมี 4 ตัวเลือก', (await labels()).length === 4, JSON.stringify(await labels()));
    await page.evaluate(() => [...document.querySelectorAll('#takeChoices .choice')].find(e => e.textContent.trim() === 'ก').click());
    await page.waitForTimeout(150);
    await page.evaluate(() => document.getElementById('takeSubmitBtn').click());
    await page.waitForTimeout(500);
    const att = await page.evaluate(() => Store.load().attempts[0]);
    check('choiceE take: ส่งแล้ว chosen=E ถูก (เฉลย E) คะแนน 2/2', att && att.score === 2 && att.total === 2 && att.perQuestion[0].chosen === 'E' && att.perQuestion[0].isCorrect === true, JSON.stringify(att && { s: att.score, t: att.total, p0: att.perQuestion[0] }));

    // ── หน้าทบทวน ──
    await page.evaluate((id) => navigate('review', { attemptId: id }), att.id);
    await page.waitForTimeout(500);
    const pills = await page.evaluate(() => ({
      q1: [...document.querySelectorAll('#rq-1 .qPill')].map(e => e.textContent.trim() + ':' + e.className.replace('qPill', '').trim()),
      q2: [...document.querySelectorAll('#rq-2 .qPill')].map(e => e.textContent.trim()),
    }));
    check('choiceE review: ข้อ 5 ตัวมี pill จ (ถูกที่เลือก), ข้อ 4 ตัวไม่มี pill จ',
      pills.q1.length === 5 && pills.q1[4] === 'จ:chosen-correct' && pills.q2.length === 4, JSON.stringify(pills));
    await ctx.close();
  }

  // review ของ attempt เก่าที่เคยเลือก E แต่ข้อถูกสลับกลับเป็น 4 ตัวแล้ว → ยังเห็น pill จ
  {
    const cache = baseCache({
      exams: [mkExam('ce3', 'ชุดเก่า', 'วิทยาศาสตร์', { questionCount: 1 })],
      questions: { ce3: [{ id: 'q1', no: 1, number: 1, page: 1, correct: 'E', choices: {} }] },
      attempts: [{ id: 'att_ce3', examId: 'ce3', examTitle: 'ชุดเก่า', examSubject: 'วิทยาศาสตร์', takerName: 'ครู', startedAt: new Date().toISOString(), submittedAt: new Date().toISOString(), usedSeconds: 60, score: 0, total: 1,
        answers: { q1: 'A' }, perQuestion: [{ qid: 'q1', no: 1, chosen: 'A', correct: 'E', isCorrect: false }] }],
    });
    const { ctx, page } = await newSeededPage({ file: CE_FILE, cache });
    await page.evaluate(() => navigate('review', { attemptId: 'att_ce3' }));
    await page.waitForTimeout(500);
    const n = await page.evaluate(() => document.querySelectorAll('#rq-1 .qPill').length);
    check('choiceE review: เฉลยเป็น E แต่ข้อไม่มี optCount → ยังโชว์ pill จ (5)', n === 5, String(n));
    await ctx.close();
  }

  // ── แก้จุดอ่อน (practice) ──
  {
    const cache = baseCache({
      exams: [mkExam('ce4', 'ชุดฝึก 5 ตัวเลือก', 'วิทยาศาสตร์', { questionCount: 1, pdfUrl: 'about:blank' })],
      questions: { ce4: [{ id: 'q1', no: 1, number: 1, page: 1, correct: 'E', optCount: 5, choices: {} }] },
    });
    const { ctx, page } = await newSeededPage({ file: CE_FILE, cache, role: 'student', name: 'เด็กฝึก' });
    await page.evaluate(() => {
      WeaknessTracker.updateWeaknessAfterSubmit({
        takerName: 'เด็กฝึก', examId: 'ce4', examTitle: 'ชุดฝึก 5 ตัวเลือก', examSubject: 'วิทยาศาสตร์',
        submittedAt: new Date().toISOString(), perQuestion: [{ no: 1, isCorrect: false }],
      });
      navigate('practice', { examId: 'ce4' });
    });
    await page.waitForTimeout(600);
    const pl = await page.evaluate(() => [...document.querySelectorAll('#pracChoices .choice')].map(e => e.textContent.trim()));
    check('choiceE practice: ข้อ 5 ตัวมีปุ่ม ก ข ค ง จ', JSON.stringify(pl) === JSON.stringify(['ก', 'ข', 'ค', 'ง', 'จ']), JSON.stringify(pl));
    await page.evaluate(() => [...document.querySelectorAll('#pracChoices .choice')].find(e => e.textContent.trim() === 'จ').click());
    await page.evaluate(() => document.getElementById('pracConfirmBtn').click());
    await page.waitForTimeout(300);
    const res = await page.evaluate(() => _pracState && _pracState.answers[0]);
    check('choiceE practice: ยืนยัน จ ถูกต้อง (chosen=E, isCorrect)', res && res.chosen === 'E' && res.isCorrect === true, JSON.stringify(res));
    await ctx.close();
  }

  // ── ทำย้อนหลัง (backfill) ──
  {
    const cache = baseCache({
      exams: [mkExam('ce5', 'ชุดย้อนหลัง 5 ตัวเลือก', 'วิทยาศาสตร์', { questionCount: 2 })],
      questions: { ce5: [
        { id: 'q1', no: 1, number: 1, page: 1, correct: 'E', optCount: 5, choices: {} },
        { id: 'q2', no: 2, number: 2, page: 1, correct: 'B', choices: {} },
      ] },
      members: [{ pin: '311257', name: 'เด็กย้อนหลัง' }],
    });
    const { ctx, page } = await newSeededPage({ file: CE_FILE, cache });
    await page.evaluate(() => navigate('admin_exams', {}));
    await page.waitForTimeout(400);
    await page.evaluate(() => document.getElementById('offlineBanner')?.remove());
    await page.evaluate(() => document.querySelector('[data-backfill="ce5"]').click());
    await page.waitForTimeout(300);
    const bf = await page.evaluate(() => ({
      q1: document.querySelectorAll('.correctBtns[data-qid="q1"] .correctBtn').length,
      q2: document.querySelectorAll('.correctBtns[data-qid="q2"] .correctBtn').length,
      hint: document.querySelector('#backfillRows')?.textContent.includes('จ'),
    }));
    check('choiceE backfill: ข้อ optCount=5 มี 5 ปุ่ม, ข้อปกติ 4 ปุ่ม', bf.q1 === 5 && bf.q2 === 4, JSON.stringify(bf));
    await page.evaluate(() => document.querySelector('.correctBtns[data-qid="q1"] .correctBtn[data-val="E"]').click());
    await page.evaluate(() => document.querySelector('.correctBtns[data-qid="q2"] .correctBtn[data-val="B"]').click());
    const saveBtn = await page.evaluate(() => { const b = document.getElementById('backfillSaveBtn') || [...document.querySelectorAll('#backfillModal button')].find(x => /บันทึก/.test(x.textContent)); if (b) b.click(); return !!b; });
    await page.waitForTimeout(500);
    const at = await page.evaluate(() => Store.load().attempts[0]);
    check('choiceE backfill: บันทึก chosen=E ถูก คะแนน 2/2', saveBtn && at && at.score === 2 && at.perQuestion[0].chosen === 'E', JSON.stringify(at && { s: at.score, p0: at.perQuestion && at.perQuestion[0] }));
    await ctx.close();
  }

  // ── นำเข้าเฉลย: normalizeAnswer ──
  {
    const { ctx, page } = await newSeededPage({ file: CE_FILE, cache: baseCache() });
    const n = await page.evaluate(() => ['5', 'จ', 'E', 'e', '4', 'ง', 'D', '6', 'ฉ', ''].map(v => normalizeAnswer(v)));
    check('choiceE import: normalizeAnswer รับ 5/จ/E→E, 1-4/ก-ง/A-D เดิมยังถูก, ค่าอื่นเป็น null',
      JSON.stringify(n) === JSON.stringify(['E', 'E', 'E', 'E', 'D', 'D', 'D', null, null, null]), JSON.stringify(n));
    const lt = await page.evaluate(() => ({ a: getQLetters({}).length, b: getQLetters({ optCount: 5 }).length, c: getQLetters(null).length, d: getQLetters({ optCount: 4 }).length }));
    check('choiceE legacy: getQLetters ข้อไม่มี optCount = 4 ตัว, optCount=5 = 5 ตัว', lt.a === 4 && lt.b === 5 && lt.c === 4 && lt.d === 4, JSON.stringify(lt));
    await ctx.close();
  }
}

// ─────────────────────────────────────────────────────────────────
// Section: รอบ review (v48.67p) — แบนเนอร์เตือนพื้นที่เต็ม (เฉพาะ Admin) + บั๊กเล็ก
// ─────────────────────────────────────────────────────────────────
currentSection = 'reviewFixes';
{
  const RF_FILE = 'index.html';
  const mkQ2 = () => [
    { id: 'q1', no: 1, number: 1, page: 1, correct: 'A', choices: { A: '', B: '', C: '', D: '' } },
    { id: 'q2', no: 2, number: 2, page: 1, correct: 'B', choices: { A: '', B: '', C: '', D: '' } },
  ];

  // ── 1) แบนเนอร์พื้นที่ ──
  {
    const { ctx, page } = await newSeededPage({
      file: RF_FILE, viewport: { width: 1180, height: 820 },
      cache: baseCache({ exams: [mkExam('rf1', 'ชุดทดสอบ', 'วิทยาศาสตร์', { questionCount: 2 })], questions: { rf1: mkQ2() } }),
    });
    await page.evaluate(() => document.getElementById('offlineBanner')?.remove());
    const setPct = (target) => page.evaluate((t) => {
      delete Store._cache.zz_pad;
      const base = getStoreUsage().bytes;
      Store._cache.zz_pad = 'x'.repeat(Math.max(0, Math.round(t * FS_DOC_LIMIT / 100) - base - 14));
      navigate('admin');
    }, target);
    const state = () => page.evaluate(() => {
      const b = document.getElementById('adminStorageBanner');
      return { shown: getComputedStyle(b).display !== 'none', text: document.getElementById('adminStorageBannerText').textContent,
        bg: b.style.background, info: document.getElementById('adminStorageInfo').textContent, pct: getStoreUsage().pct };
    });

    await page.evaluate(() => navigate('admin')); await page.waitForTimeout(200);
    let s = await state();
    check('banner: ข้อมูลน้อย (<80%) ไม่โชว์แบนเนอร์ แต่มีบรรทัดบอกเปอร์เซ็นต์ให้ครู', !s.shown && /พื้นที่เก็บข้อมูล \d+%/.test(s.info), JSON.stringify(s));

    await setPct(65); await page.waitForTimeout(200); s = await state();
    check('banner: 65% → ซ่อน', !s.shown && s.pct > 64 && s.pct < 66, JSON.stringify(s));
    await setPct(85.5); await page.waitForTimeout(200); s = await state();
    check('banner: 85% → แบนเนอร์เหลือง (เตือน) พร้อมตัวเลข', s.shown && s.bg.includes('255, 251, 235') && s.text.includes('85%') && s.pct > 85 && s.pct < 86, JSON.stringify(s));
    await setPct(97.5); await page.waitForTimeout(200); s = await state();
    check('banner: 97% → แบนเนอร์แดง (ใกล้เต็มมาก)', s.shown && s.bg.includes('254, 242, 242') && s.text.includes('ใกล้เต็มมาก') && s.pct > 97 && s.pct < 98, JSON.stringify(s));

    await setPct(79.5); await page.waitForTimeout(150); s = await state();
    check('banner: 79.5% → ยังไม่โชว์ (เกณฑ์เตือนเริ่มที่ 80%)', !s.shown, JSON.stringify(s));
    await setPct(80.5); await page.waitForTimeout(150); s = await state();
    check('banner: 80.5% → เริ่มเตือน (เหลือง)', s.shown && s.bg.includes('255, 251, 235'), JSON.stringify(s));
    await setPct(94.5); await page.waitForTimeout(150); s = await state();
    check('banner: 94.5% → ยังเป็นเหลือง ไม่ใช่แดง', s.shown && s.bg.includes('255, 251, 235'), JSON.stringify(s));
    await setPct(95.5); await page.waitForTimeout(150); s = await state();
    check('banner: 95.5% → เปลี่ยนเป็นแดง', s.shown && s.bg.includes('254, 242, 242'), JSON.stringify(s));

    const usage = await page.evaluate(() => ({ u: getStoreUsage().bytes, b: new Blob([JSON.stringify(Store.load())]).size }));
    check('banner: getStoreUsage ตรงกับขนาด JSON ที่ saveDoc เขียนจริง (UTF-8)', usage.u === usage.b, JSON.stringify(usage));

    await page.evaluate(() => document.querySelector('#adminStorageBanner button').click()); await page.waitForTimeout(300);
    check('banner: ปุ่ม "ไปหน้าสำรองข้อมูล" พาไป admin_backup', (await page.evaluate(() => window._currentPage)) === 'admin_backup');

    // นักเรียนต้องไม่เห็น: เรียก render ตรงๆ ตอน role เป็น student → ซ่อน + ไม่โชว์ตัวเลข
    await page.evaluate(() => { sessionStorage.setItem('appSession', JSON.stringify({ role: 'student', name: 'เด็ก', ts: Date.now() })); localStorage.removeItem('appSession'); });
    const stu = await page.evaluate(() => { renderAdminStorageUsage(); const b = document.getElementById('adminStorageBanner'); return { role: Auth.getRole(), disp: b.style.display, info: document.getElementById('adminStorageInfo').textContent }; });
    check('banner: role นักเรียนไม่เห็นแบนเนอร์/ตัวเลข', stu.role === 'student' && stu.disp === 'none' && stu.info === '', JSON.stringify(stu));
    await ctx.close();
  }
  // หน้านักเรียน (home/stats) ไม่มีแบนเนอร์ในหน้าที่มองเห็น
  {
    const { ctx, page } = await newSeededPage({
      file: RF_FILE, role: 'student', name: 'เด็กดู',
      cache: baseCache({ exams: [mkExam('rf1', 'ชุดทดสอบ', 'วิทยาศาสตร์', { questionCount: 2 })], questions: { rf1: mkQ2() } }),
    });
    await page.evaluate(() => { Store._cache.zz_pad = 'x'.repeat(1000000); navigate('home'); });
    await page.waitForTimeout(300);
    const vis = await page.evaluate(() => { const b = document.getElementById('adminStorageBanner'); return b.offsetParent !== null; });
    check('banner: หน้า home ของนักเรียนไม่เห็นแบนเนอร์แม้ข้อมูลเกือบเต็ม', vis === false);
    await ctx.close();
  }

  // ── 2) syncFromCloud ไม่รีสตาร์ทข้อสอบกลางคัน ──
  {
    const cache = baseCache({ exams: [mkExam('rf2', 'ชุด sync', 'วิทยาศาสตร์', { questionCount: 2 })], questions: { rf2: mkQ2() } });
    const { ctx, page } = await newSeededPage({ file: RF_FILE, cache });
    await page.evaluate(() => {
      window.__navs = [];
      const orig = window.navigate;
      window.navigate = function (p, a) { window.__navs.push(p); return orig.apply(this, arguments); };
      navigate = window.navigate;
      FirebaseSync.loadDoc = async () => JSON.parse(JSON.stringify(Store._cache));
    });
    await page.evaluate(() => navigate('take', { id: 'rf2', takerName: 'ครู' }));
    await page.waitForTimeout(700);
    const before = await page.evaluate(() => ({ att: _takeState && _takeState.attemptId, started: _takeState && _takeState.started, st: !!_takeState }));
    await page.evaluate(() => { window.__navs.length = 0; return Store.syncFromCloud(); });
    await page.waitForTimeout(200);
    const after = await page.evaluate(() => ({ att: _takeState && _takeState.attemptId, started: _takeState && _takeState.started, navs: window.__navs.slice(), pg: window._currentPage }));
    check('syncFromCloud ขณะอยู่หน้า take: ข้อสอบไม่ถูกเริ่มใหม่ (attemptId เดิม, ไม่เรียก navigate)',
      before.st && before.started && after.att === before.att && after.started === true && after.navs.length === 0 && after.pg === 'take', JSON.stringify({ before, after }));

    await page.evaluate(() => { cleanupTake(); navigate('exams'); });
    await page.waitForTimeout(300);
    await page.evaluate(() => { window.__navs.length = 0; return Store.syncFromCloud(); });
    await page.waitForTimeout(200);
    const navs2 = await page.evaluate(() => window.__navs.slice());
    check('syncFromCloud ขณะอยู่หน้า exams: ยัง re-navigate 1 ครั้งเหมือนเดิม', navs2.length === 1 && navs2[0] === 'exams', JSON.stringify(navs2));
    await ctx.close();
  }

  // ── 3) overlay/timer ของรอบที่ทิ้งไปแล้วต้องไม่ค้าง ──
  {
    const cache = baseCache({ exams: [mkExam('rf3', 'ชุด overlay', 'วิทยาศาสตร์', { questionCount: 2 })], questions: { rf3: mkQ2() } });
    const { ctx, page } = await newSeededPage({ file: RF_FILE, cache, role: 'student', name: 'เด็กผี' });
    await page.evaluate(() => navigate('take', { id: 'rf3', takerName: 'เด็กผี' }));
    await page.waitForTimeout(600);
    check('overlay: เข้าข้อสอบ (นักเรียน) → โผล่ overlay เลือกอารมณ์ 1 อัน', (await page.evaluate(() => document.querySelectorAll('.takeOverlay').length)) === 1);

    // เปิดข้อสอบซ้ำทันที 2 รอบ (เหมือน syncFromCloud เดิมที่ re-navigate) → ต้องเหลือ overlay อันเดียว
    await page.evaluate(() => { navigate('take', { id: 'rf3', takerName: 'เด็กผี' }); navigate('take', { id: 'rf3', takerName: 'เด็กผี' }); });
    await page.waitForTimeout(700);
    check('overlay: initTake ซ้ำหลายรอบ → ยังเหลือ overlay เดียว (ไม่ซ้อนกัน)', (await page.evaluate(() => document.querySelectorAll('.takeOverlay').length)) === 1);

    // callback ของ overlay เก่า (ถือ reference ไว้) หลัง cleanupTake ต้องไม่เริ่มข้อสอบผี
    const ghost = await page.evaluate(() => {
      const btn = document.querySelector('.takeOverlay button[data-val]');
      cleanupTake();
      const gone = document.querySelectorAll('.takeOverlay').length === 0;
      btn.click();
      return { gone, state: _takeState, interval: _takeInterval, timer: _takeStartTimer };
    });
    check('overlay: cleanupTake ลบ overlay และกด callback เก่าแล้วไม่เริ่มข้อสอบผี (_takeState/_takeInterval ว่าง)',
      ghost.gone && ghost.state === null && ghost.interval === null && ghost.timer === null, JSON.stringify(ghost));

    // timer เริ่มข้อสอบที่ยังไม่ทำงานต้องถูกยกเลิกเมื่อออกจากหน้า
    await page.evaluate(() => { navigate('take', { id: 'rf3', takerName: 'เด็กผี' }); cleanupTake(); });
    await page.waitForTimeout(700);
    const late = await page.evaluate(() => ({ ov: document.querySelectorAll('.takeOverlay').length, st: _takeState }));
    check('overlay: ออกจากหน้าก่อนครบ 300ms → ไม่มี overlay โผล่ตามหลัง', late.ov === 0 && late.st === null, JSON.stringify(late));
    await ctx.close();
  }

  // ── 4) กดส่งซ้ำหลังบันทึกล้ม → ไม่ได้ผลสอบซ้ำ ──
  {
    const cache = baseCache({ exams: [mkExam('rf4', 'ชุดส่งซ้ำ', 'วิทยาศาสตร์', { questionCount: 2 })], questions: { rf4: mkQ2() } });
    const { ctx, page } = await newSeededPage({ file: RF_FILE, cache });
    await page.evaluate(() => navigate('take', { id: 'rf4', takerName: 'ครู' }));
    await page.waitForTimeout(700);
    const attId = await page.evaluate(() => {
      const orig = Store.save.bind(Store); let n = 0;
      Store.save = function (d) { n++; if (n === 1) { this._cache = d; return false; } return orig(d); }; // จำลองบันทึกล้ม 1 ครั้งแล้วสำเร็จ
      [...document.querySelectorAll('#takeChoices .choice')][0].click();
      return _takeState.attemptId;
    });
    await page.evaluate(() => document.getElementById('takeSubmitBtn').click());
    await page.waitForTimeout(400);
    const mid = await page.evaluate((id) => Store.load().attempts.filter(a => a.id === id).length, attId);
    check('ส่งซ้ำ: บันทึกล้มรอบแรก attempt ค้างใน cache 1 รายการ (ยังไม่ซ้ำ)', mid === 1, String(mid));
    await page.evaluate(() => document.getElementById('takeSubmitBtn').click());
    await page.waitForTimeout(600);
    const cnt = await page.evaluate((id) => Store.load().attempts.filter(a => a.id === id).length, attId);
    check('ส่งซ้ำ: กดส่งอีกครั้งจนสำเร็จ → ผลสอบ id เดียวกันมีรายการเดียว (ไม่ซ้ำ 2)', cnt === 1, String(cnt));
    await ctx.close();
  }

  // ── 5) sync จุดอ่อนไม่ลองใหม่ ──
  {
    const { ctx, page } = await newSeededPage({ file: RF_FILE, cache: baseCache({ exams: [mkExam('rf5', 'ชุดจุดอ่อน', 'วิทยาศาสตร์', { questionCount: 1 })], questions: { rf5: mkQ2().slice(0, 1) } }), role: 'student', name: 'เด็กจุดอ่อน' });
    const flagKeys = () => page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('nanont:weaknessSyncPending_') && localStorage.getItem(k) === '1'));
    await page.evaluate(() => {
      FirebaseSync.ready = () => true;
      FirebaseSync.saveDoc = async () => false; // จำลอง Firestore ปฏิเสธ/ล้ม
      WeaknessTracker.updateWeaknessAfterSubmit({ takerName: 'เด็กจุดอ่อน', examId: 'rf5', examTitle: 'ชุดจุดอ่อน', examSubject: 'วิทยาศาสตร์', submittedAt: new Date().toISOString(), perQuestion: [{ no: 1, isCorrect: false }] });
    });
    await page.waitForTimeout(300);
    check('จุดอ่อน: saveDoc ล้ม (คืน false) → flag pending ยังอยู่ (เดิมถูกลบทิ้งทันที)', (await flagKeys()).length === 1, JSON.stringify(await flagKeys()));

    // มี flag pending → fetchWeaknessFromCloud ต้องไม่เอาข้อมูล cloud มาทับของในเครื่อง
    const localBefore = await page.evaluate(() => localStorage.getItem('nanont:weaknesses_' + 'เด็กจุดอ่อน'));
    const kept = await page.evaluate(async () => {
      FirebaseSync.loadDoc = async () => ({ 'zzz__9': { examId: 'zzz', questionNo: 9, status: 'weak', wrongCount: 9 } });
      const k = 'nanont:weaknesses_' + 'เด็กจุดอ่อน';
      const before = localStorage.getItem(k);
      await fetchWeaknessFromCloud('เด็กจุดอ่อน');
      return { same: localStorage.getItem(k) === before, hasBefore: !!before };
    });
    check('จุดอ่อน: มี flag pending → fetchWeaknessFromCloud ไม่เขียนทับข้อมูลในเครื่อง', kept.hasBefore && kept.same, JSON.stringify(kept));

    await page.evaluate(() => { FirebaseSync.saveDoc = async () => true; });
    await page.evaluate(() => WeaknessTracker.flushPendingWeaknesses());
    await page.waitForTimeout(200);
    check('จุดอ่อน: flush ซ้ำเมื่อ saveDoc สำเร็จ → flag หาย', (await flagKeys()).length === 0, JSON.stringify(await flagKeys()));
    await ctx.close();
  }

  // ── 6) XSS: ชื่อชุดข้อสอบในตัวกรองหน้าสถิติ ──
  {
    const evil = '<img src=x onerror="window.__xss=1">ชุดอันตราย';
    const cache = baseCache({
      exams: [mkExam('rf6', evil, 'วิทยาศาสตร์', { questionCount: 1 })], questions: { rf6: mkQ2().slice(0, 1) },
      attempts: [{ id: 'att_rf6', examId: 'rf6', examTitle: evil, examSubject: 'วิทยาศาสตร์', takerName: 'เด็กสถิติ', startedAt: new Date().toISOString(), submittedAt: new Date().toISOString(), usedSeconds: 60, score: 1, total: 1, perQuestion: [], practiceMode: false }],
    });
    const { ctx, page } = await newSeededPage({ file: RF_FILE, cache, role: 'student', name: 'เด็กสถิติ' });
    await page.evaluate(() => navigate('stats'));
    await page.waitForTimeout(800);
    const x = await page.evaluate(() => ({ fired: window.__xss === 1, opt: [...document.querySelectorAll('#statsFilterExam option')].map(o => o.textContent) }));
    check('XSS: ชื่อชุดมี HTML ในตัวกรองหน้าสถิติ → ไม่ทำงานเป็นโค้ด และแสดงข้อความดิบ', !x.fired && x.opt.some(t => t.includes('<img src=x') && t.includes('ชุดอันตราย')), JSON.stringify(x));
    await ctx.close();
  }

  // ── 7) pdf.js: ปิด eval (CVE-2024-4367) ──
  {
    const src = fs.readFileSync(new URL('../' + RF_FILE, import.meta.url), 'utf8');
    check('pdf.js: getDocument ตั้ง isEvalSupported:false', /getDocument\(\{[^}]*isEvalSupported:\s*false/s.test(src));
  }
}

// ─────────────────────────────────────────────────────────────────
// Section: recDocs (v48.55 / preview v48.68p) — แยกที่เก็บ: ผลสอบใหม่ + ชุดข้อสอบใหม่ = 1 doc ต่อรายการ
// ใช้ Firestore ปลอม (tests/fake-firestore.js) ผ่าน addInitScript ก่อนแอปบูต → ทดสอบ listener/query/
// การเขียนจริงของ FirebaseSync + Store ได้ทั้งเส้นทาง (ไม่แตะ Firebase จริง) — ข้อมูลอยู่ใน localStorage
// ของ context จึงรีโหลดแล้วยังอยู่ และแท็บที่ 2 ใน context เดียวกัน = "อีกเครื่อง"
// ─────────────────────────────────────────────────────────────────
currentSection = 'recDocs';
{
  const REC_FILE = 'index.html';
  const NS = '127_0_0_1_';
  const FAKE_FS_PATH = new URL('./fake-firestore.js', import.meta.url).pathname;
  const oldStore = () => baseCache({
    exams: [mkExam('old1', 'ชุดเก่า 1', 'วิทยาศาสตร์', { questionCount: 2 }), mkExam('old2', 'ชุดเก่า 2', 'คณิตศาสตร์', { questionCount: 2, order: 2 })],
    questions: {
      old1: [{ id: 'q1', no: 1, number: 1, page: 1, correct: 'A' }, { id: 'q2', no: 2, number: 2, page: 1, correct: 'B' }],
      old2: [{ id: 'q1', no: 1, number: 1, page: 1, correct: 'C' }, { id: 'q2', no: 2, number: 2, page: 1, correct: 'D' }],
    },
    attempts: [
      { id: 'attOld1', examId: 'old1', examTitle: 'ชุดเก่า 1', examSubject: 'วิทยาศาสตร์', takerName: 'นนท์', score: 1, total: 2, startedAt: '2026-09-01T09:50:00Z', submittedAt: '2026-09-01T10:00:00Z', perQuestion: [{ qid: 'q1', no: 1, isCorrect: true, chosen: 'A', correct: 'A' }, { qid: 'q2', no: 2, isCorrect: false, chosen: 'A', correct: 'B' }] },
      { id: 'attOld2', examId: 'old2', examTitle: 'ชุดเก่า 2', examSubject: 'คณิตศาสตร์', takerName: 'นนท์', score: 2, total: 2, startedAt: '2026-08-01T09:50:00Z', submittedAt: '2026-08-01T10:00:00Z', perQuestion: [] },
    ],
    members: [{ pin: '1111', name: 'นนท์' }],
  });
  async function newFakeFsContext(store) {
    const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 } });
    await ctx.route('**/firebasejs/**', r => r.abort());
    await ctx.addInitScript({ path: FAKE_FS_PATH });
    await ctx.addInitScript(({ st, id }) => {
      if (localStorage.getItem('__fakeFS') === null) localStorage.setItem('__fakeFS', JSON.stringify({ [id]: { _d: JSON.stringify(st), _ts: 1 } }));
    }, { st: store, id: NS + 'mainStore' });
    return ctx;
  }
  async function openFakeFsPage(ctx, { role = 'teacher', name = 'Admin', page } = {}) {
    if (!page) { page = await ctx.newPage(); page.on('dialog', d => d.accept()); }
    await page.goto(BASE + '/' + REC_FILE, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof Store !== 'undefined' && Store._cloudLoaded === true, {}, { timeout: 8000 }).catch(() => {});
    await page.evaluate(({ role, name }) => {
      sessionStorage.setItem('appSession', JSON.stringify({ role, name, ts: Date.now() }));
      document.getElementById('offlineBanner')?.remove();
      MemeScore.show = (score, total, onClose) => { if (onClose) onClose(); };
    }, { role, name });
    await page.waitForTimeout(300);
    return page;
  }
  const fsMain = (page) => page.evaluate((id) => JSON.parse(__fakeFS.get(id)._d), NS + 'mainStore');
  const fsRecs = (page, kind) => page.evaluate(({ p }) => Object.entries(__fakeFS.all()).filter(([id]) => id.startsWith(p))
    .map(([id, v]) => ({ id, d: JSON.parse(v._d) })), { p: NS + 'rec_' + kind + '_' });
  const seedJSON = JSON.stringify(oldStore().attempts);
  const bkkMonth = (ts) => new Date(ts + 7 * 3600e3).toISOString().slice(0, 7).replace('-', '_'); // เดือนตามเวลาไทย (ชื่อ doc ผลสอบ)

  const ctx = await newFakeFsContext(oldStore());
  const page = await openFakeFsPage(ctx);

  // ── 1) บูตจาก mainStore เก่าล้วน ──
  const boot = await page.evaluate(() => ({ ready: FirebaseSync.ready(), ex: Store.load().exams.map(e => e.id), at: Store.load().attempts.map(a => a.id),
    recSets: __fakeFS.log.filter(l => l.id.includes('_rec_')).length }));
  check('boot: Firestore ปลอมพร้อม + โหลดข้อมูลเก่าครบ ไม่มีการเขียน doc แยก', boot.ready && boot.ex.join() === 'old1,old2' && boot.at.join() === 'attOld1,attOld2' && boot.recSets === 0, JSON.stringify(boot));

  // ── 2) ส่งผลสอบ (ชุดเก่า) ผ่านหน้า take จริง ──
  await page.evaluate(() => navigate('take', { id: 'old1', takerName: 'ครู' }));
  await page.waitForTimeout(500);
  await page.evaluate(() => { const b = [...document.querySelectorAll('#takeChoices .choice')].find(el => el.textContent.trim() === 'ก'); if (b) b.click(); });
  await page.waitForTimeout(150);
  await page.evaluate(() => document.getElementById('takeSubmitBtn').click());
  await page.waitForFunction(() => window._currentPage === 'review', {}, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(400);
  let recAtt = await fsRecs(page, 'att');
  let main = await fsMain(page);
  const newAttId = recAtt[0] && recAtt[0].d.id;
  check('take: ส่งผลสอบ → เกิด doc rec_att_* 1 ตัว (มี _rec และ examId ถูก)', recAtt.length === 1 && recAtt[0].d._rec === 1 && recAtt[0].d.examId === 'old1' && recAtt[0].id === NS + 'rec_att_' + bkkMonth(recAtt[0].d._recTs) + '_' + newAttId.replace(/[^A-Za-z0-9_-]/g, '_'), JSON.stringify(recAtt.map(r => r.id)));
  check('take: mainStore ไม่มีผลสอบใหม่ + ผลสอบเก่าเหมือนเดิมทุกตัวอักษร', JSON.stringify(main.attempts) === seedJSON && !main.attempts.some(a => a._rec), JSON.stringify(main.attempts.map(a => a.id)));
  check('take: ในแอปผลสอบใหม่อยู่บนสุด (เหมือน unshift เดิม)', (await page.evaluate(() => Store.load().attempts.map(a => a.id))).join() === [newAttId, 'attOld1', 'attOld2'].join());

  await openFakeFsPage(ctx, { page });
  const afterReload = await page.evaluate(() => Store.load().attempts.map(a => a.id));
  check('reload: ผลสอบใหม่ยังอยู่ และอยู่บนสุด', afterReload.join() === [newAttId, 'attOld1', 'attOld2'].join(), JSON.stringify(afterReload));

  // ── 3) ผลสอบย้อนหลัง (UI จริง) + ฝึกจุดอ่อน/นำเข้า Excel (static: ติดธงที่จุดสร้าง) ──
  await page.evaluate(() => navigate('admin_exams', {}));
  await page.waitForTimeout(400);
  await page.evaluate(() => document.querySelector('[data-backfill="old2"]').click());
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const nm = document.getElementById('backfillTakerName'); if (nm) { nm.value = 'นนท์'; nm.dispatchEvent(new Event('input')); nm.dispatchEvent(new Event('change')); }
    document.querySelector('.correctBtns[data-qid="q1"] .correctBtn[data-val="C"]').click();
    document.getElementById('backfillModalSave').click();
  });
  await page.waitForTimeout(400);
  recAtt = await fsRecs(page, 'att');
  check('backfill: บันทึกย้อนหลัง → เป็น doc แยก (manualEntry)', recAtt.length === 2 && recAtt.some(r => r.d.manualEntry && r.d.examId === 'old2' && r.d._rec === 1), JSON.stringify(recAtt.map(r => r.d.examId)));
  main = await fsMain(page);
  check('backfill: mainStore ผลสอบเก่ายังเหมือนเดิม', JSON.stringify(main.attempts) === seedJSON);
  const src = fs.readFileSync(new URL('../' + REC_FILE, import.meta.url), 'utf8');
  check('static: ฝึกแก้จุดอ่อน + นำเข้า Excel ติดธง _rec ที่จุดสร้าง', /mode:'weakness_practice',\s*\n\s*_rec:1, _recTs:Date\.now\(\)/.test(src) && /newOnes\.forEach\(a=>\{ a\._rec=1; a\._recTs=_impTs; \}\)/.test(src));

  // ── 4) สร้างชุดข้อสอบใหม่ (UI admin_new) → doc rec_exam_* พร้อมเฉลย ──
  const mainExamsBefore = JSON.stringify((await fsMain(page)).exams); // migrate() เติม uploadedAt ให้ข้อมูลเก่าตอนบูตแล้ว — เทียบกับตอนนี้
  await page.evaluate(() => navigate('admin_new'));
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    document.getElementById('newTitle').value = 'ชุดใหม่หลังปล่อย';
    const sel = document.getElementById('newSubjectSelect'); sel.value = 'วิทยาศาสตร์'; sel.dispatchEvent(new Event('change'));
    document.getElementById('newQCount').value = '3';
    document.getElementById('newCreateBtn').click();
  });
  await page.waitForTimeout(800);
  let recEx = await fsRecs(page, 'exam');
  main = await fsMain(page);
  const newExamId = recEx[0] && recEx[0].d.exam.id;
  check('admin_new: เกิด doc rec_exam_* มี exam + questions 3 ข้อ', recEx.length === 1 && recEx[0].d.exam._rec === 1 && recEx[0].d.exam.title === 'ชุดใหม่หลังปล่อย' && recEx[0].d.questions.length === 3, JSON.stringify(recEx.map(r => r.d.exam && r.d.exam.title)));
  check('admin_new: mainStore ไม่มีชุดใหม่ (exams/questions เก่าเหมือนเดิม)', JSON.stringify(main.exams) === mainExamsBefore && !main.questions[newExamId], JSON.stringify(main.exams.map(e => e.id)));
  check('admin_new: ในแอปเห็นชุดใหม่ + เฉลย', await page.evaluate((id) => !!Store.load().exams.find(e => e.id === id) && (Store.load().questions[id] || []).length === 3, newExamId));

  // แก้เฉลย (แก้ object ในที่ แล้ว save) → อัปเดตเฉพาะ doc นั้น; แก้กลับค่าเดิม → ต้องเขียนอีกรอบ (ไม่ถูกมองเป็น object ค้าง)
  const editRound = (val) => page.evaluate(({ id, val }) => {
    __fakeFS.log.length = 0;
    const s = Store.load(); s.questions[id][0].correct = val; Store.save(s);
    return new Promise(r => setTimeout(() => r(__fakeFS.log.map(l => l.op + ':' + l.id)), 200));
  }, { id: newExamId, val });
  let log = await editRound('B');
  recEx = await fsRecs(page, 'exam');
  check('editor: แก้เฉลยชุดใหม่ → เขียน doc ของชุดนั้น (ไม่แตะ rec_att)', recEx[0].d.questions[0].correct === 'B' && log.includes('set:' + NS + 'rec_exam_' + newExamId) && !log.some(l => l.includes('rec_att_')), JSON.stringify(log));
  await editRound('C'); log = await editRound('B');
  recEx = await fsRecs(page, 'exam');
  check('editor: แก้กลับเป็นค่าที่เคยมี (B→C→B) ยังเขียนจริง', recEx[0].d.questions[0].correct === 'B' && log.includes('set:' + NS + 'rec_exam_' + newExamId), JSON.stringify(log));

  // ── 5) แก้ผลสอบ: rec → doc, เก่า → mainStore ──
  await page.evaluate((id) => { const s = Store.load(); s.attempts.find(a => a.id === id).revealedAt = '2026-10-10T00:00:00Z'; s.attempts.find(a => a.id === 'attOld1').revealedAt = '2026-10-10T00:00:00Z'; Store.save(s); }, newAttId);
  await page.waitForTimeout(200);
  recAtt = await fsRecs(page, 'att'); main = await fsMain(page);
  check('modify: แก้ผลสอบแยก → doc อัปเดต, แก้ผลสอบเก่า → mainStore อัปเดต', recAtt.find(r => r.d.id === newAttId).d.revealedAt && main.attempts.find(a => a.id === 'attOld1').revealedAt && main.attempts.length === 2);

  // ── 6) "อีกเครื่อง" (แท็บที่ 2) เห็นของใหม่ และ listener ส่งการแก้กลับมา ──
  const page2 = await openFakeFsPage(ctx, { role: 'student', name: 'นนท์' });
  check('device2: บูตแล้วเห็นผลสอบแยก + ชุดใหม่', await page2.evaluate(({ a, e }) => !!Store.load().attempts.find(x => x.id === a) && !!Store.load().exams.find(x => x.id === e), { a: newAttId, e: newExamId }));
  await page.evaluate(() => navigate('stats')); await page.waitForTimeout(300);
  await page2.evaluate((id) => { const s = Store.load(); s.attempts.find(a => a.id === id).feeling = 'จากอีกเครื่อง'; Store.save(s); }, newAttId);
  await page.waitForTimeout(4000); // teacher soft refresh 3s
  check('listener: แก้ผลสอบแยกจากอีกเครื่อง → เครื่องแรกได้ค่าใหม่', await page.evaluate((id) => Store.load().attempts.find(a => a.id === id).feeling === 'จากอีกเครื่อง', newAttId));

  // object ค้าง: ถือ s เก่า (snapshot ก่อนเครื่องอื่นแก้) แล้ว save → ห้ามเขียนทับ doc ด้วยเวอร์ชันเก่า
  await page.evaluate(() => { window.__staleS = Object.assign({}, Store.load(), { attempts: [...Store.load().attempts] }); window.__staleObj = Store.load().attempts[0]; });
  await page2.evaluate((id) => { const s = Store.load(); s.attempts.find(a => a.id === id).feeling = 'รอบสอง'; Store.save(s); }, newAttId);
  await page.waitForTimeout(600);
  const stale = await page.evaluate((id) => {
    const cur = Store.load().attempts.find(a => a.id === id);
    const s = window.__staleS; // ยังถือ object เวอร์ชันก่อน "รอบสอง"
    const before = s.attempts.find(a => a.id === id).feeling;
    Store.save(s);
    return { before, cur: cur.feeling };
  }, newAttId);
  await page.waitForTimeout(300);
  recAtt = await fsRecs(page, 'att');
  check('stale: หน้าที่ถือ object เก่า save → ไม่เขียนทับเวอร์ชันใหม่กว่า', stale.before === 'จากอีกเครื่อง' && recAtt.find(r => r.d.id === newAttId).d.feeling === 'รอบสอง' && (await page.evaluate((id) => Store.load().attempts.find(a => a.id === id).feeling, newAttId)) === 'รอบสอง', JSON.stringify(stale));

  // หน้า take ต้องไม่ถูกรีเฟรชเมื่อ doc แยกเปลี่ยน
  await page2.evaluate(() => navigate('take', { id: 'old2', takerName: 'นนท์' }));
  await page2.waitForTimeout(600);
  const t0 = await page2.evaluate(() => (window._takeState && window._takeState.attemptId) || (typeof _takeState !== 'undefined' && _takeState && _takeState.attemptId));
  await page.evaluate((id) => { const s = Store.load(); s.attempts.find(a => a.id === id).feeling = 'รอบสาม'; Store.save(s); }, newAttId);
  await page2.waitForTimeout(1200);
  const t1 = await page2.evaluate(() => ({ pg: window._currentPage, id: (typeof _takeState !== 'undefined' && _takeState && _takeState.attemptId), f: Store.load().attempts.find(a => a.feeling)?.feeling }));
  check('listener: หน้า take ไม่ถูกรีเฟรช (attemptId เดิม) แต่ข้อมูลใน store อัปเดต', t1.pg === 'take' && t0 && t1.id === t0 && t1.f === 'รอบสาม', JSON.stringify({ t0, t1 }));
  await page2.evaluate(() => { if (typeof cleanupTake === 'function') cleanupTake(); navigate('home'); });

  // ── 7) ลบ: ผลสอบแยกผ่านหน้าสถิติ (UI) ──
  await page.evaluate(() => navigate('stats')); await page.waitForTimeout(400);
  const delOk = await page.evaluate((id) => {
    const b = document.querySelector('[data-del="' + id + '"]'); if (!b) return false;
    b.click(); document.getElementById('statsConfirmOk').click(); return true;
  }, newAttId);
  await page.waitForTimeout(400);
  recAtt = await fsRecs(page, 'att');
  check('delete: ลบผลสอบแยกจากหน้าสถิติ → doc หาย', delOk && !recAtt.some(r => r.d.id === newAttId), JSON.stringify({ delOk, ids: recAtt.map(r => r.d.id) }));
  await page.waitForTimeout(800);
  check('delete: อีกเครื่องเห็นการลบ (listener removed)', await page2.evaluate((id) => !Store.load().attempts.some(a => a.id === id), newAttId));
  // อีกเครื่องที่ยังถือ object ของผลสอบที่ถูกลบ save → ต้องไม่ชุบชีวิต
  await page2.evaluate(() => { const s = window.__s2 = Object.assign({}, Store.load()); Store.save(s); });
  await page2.waitForTimeout(300);
  check('delete: ลบแล้วไม่กลับมาเอง', !(await fsRecs(page, 'att')).some(r => r.d.id === newAttId));

  // ลบผลสอบเก่า (UI) → mainStore อัปเดต (ด่านกันหายหมู่ต้องปล่อยผ่าน)
  await page.evaluate(() => navigate('stats')); await page.waitForTimeout(400);
  await page.evaluate(() => { const b = document.querySelector('[data-del="attOld2"]'); if (b) { b.click(); document.getElementById('statsConfirmOk').click(); } });
  await page.waitForTimeout(400);
  main = await fsMain(page);
  check('delete: ลบผลสอบเก่า → ออกจาก mainStore (ด่านกันหายปล่อยผ่านเพราะสั่งลบจริง)', main.attempts.map(a => a.id).join() === 'attOld1', JSON.stringify(main.attempts.map(a => a.id)));

  // ลบชุดใหม่ + ชุดเก่า ผ่าน modal ลบใน admin_exams
  const delExam = async (id) => {
    await page.evaluate(() => navigate('admin_exams', {})); await page.waitForTimeout(400);
    await page.evaluate((id) => { document.querySelector('[data-del="' + id + '"]').click(); document.getElementById('adminDeleteModalOk').click(); }, id);
    await page.waitForTimeout(400);
  };
  await delExam(newExamId);
  check('delete: ลบชุดใหม่ → doc rec_exam หาย', (await fsRecs(page, 'exam')).length === 0);
  await delExam('old2');
  main = await fsMain(page);
  check('delete: ลบชุดเก่า → ออกจาก mainStore (exams + questions)', main.exams.map(e => e.id).join() === 'old1' && !main.questions.old2, JSON.stringify(main.exams.map(e => e.id)));
  await openFakeFsPage(ctx, { page });
  const ra = await page.evaluate(() => ({ ex: Store.load().exams.map(e => e.id), at: Store.load().attempts.map(a => a.id) }));
  check('delete: รีโหลดแล้วสิ่งที่ลบไม่กลับมา', ra.ex.join() === 'old1' && !ra.at.includes(newAttId) && !ra.at.includes('attOld2'), JSON.stringify(ra));

  // ── 8) ด่านกันข้อมูลเก่าหายหมู่ ──
  const guard = await page.evaluate(() => new Promise(res => {
    const before = __fakeFS.get('127_0_0_1_mainStore')._d;
    const toasts = []; const _t = window.toast; window.toast = (m) => { toasts.push(m); return _t && _t(m); };
    const s = Store.load(); s.attempts = s.attempts.filter(a => a.id !== 'attOld1'); // โค้ดตัดผลสอบเก่าโดยไม่ผ่าน deleteRecords
    Store.save(s);
    setTimeout(() => { window.toast = _t; res({ same: __fakeFS.get('127_0_0_1_mainStore')._d === before, toasts }); }, 300);
  }));
  check('guard: ผลสอบเก่าหายโดยไม่ได้สั่งลบ → ไม่เขียน mainStore + เตือนให้เปิดหน้าใหม่', guard.same && guard.toasts.some(t => t.includes('เปิดหน้านี้ใหม่')), JSON.stringify(guard));
  await openFakeFsPage(ctx, { page }); // ล้าง state ที่ถูกตัดในหน่วยความจำ
  check('guard: รีโหลดแล้วผลสอบเก่ายังอยู่ครบ', (await page.evaluate(() => Store.load().attempts.map(a => a.id))).includes('attOld1'));

  // ── 9) เขียน doc แยกล้ม → recPending → flush ลองใหม่สำเร็จ ──
  const pend = await page.evaluate(async () => {
    __fakeFS.failWrites = true;
    const s = Store.load();
    s.attempts.unshift({ id: 'attPend', examId: 'old1', examTitle: 'ชุดเก่า 1', takerName: 'นนท์', score: 0, total: 2, submittedAt: new Date().toISOString(), perQuestion: [], _rec: 1, _recTs: Date.now() });
    Store.save(s);
    await new Promise(r => setTimeout(r, 200));
    const flagged = JSON.parse(localStorage.getItem('nanont:recPending') || '{}');
    __fakeFS.failWrites = false;
    localStorage.removeItem('nanont:syncPending');
    await Store.flushPendingSync();
    await new Promise(r => setTimeout(r, 300));
    const id = Store._recDocId('att', 'attPend');
    return { id, flagged, after: localStorage.getItem('nanont:recPending'), doc: !!__fakeFS.get('127_0_0_1_' + id) };
  });
  check('pending: เขียนล้ม → ติดธง recPending; flush → เขียนสำเร็จ + ล้างธง', pend.id === 'rec_att_' + bkkMonth(Date.now()) + '_attPend' && pend.flagged[pend.id] === 'save' && pend.after === null && pend.doc, JSON.stringify(pend));

  // ── 9b) ชื่อ doc ผลสอบมีปี-เดือน (เวลาไทย) → โหลดเฉพาะเดือนได้ด้วย prefix (เตรียมไว้สำหรับโหลดแค่เดือนล่าสุดในอนาคต) ──
  // ใช้ปี 2025 (เดือนในอดีตที่ไม่มีผลสอบอื่น) — เดิมใช้ ต.ค./พ.ย. 2026 แล้วพังเมื่อวันที่รันจริงเข้า พ.ย. 2026 (ผลสอบที่เทสต์สร้างวันนั้นตกเดือนเดียวกัน)
  const mon = await page.evaluate(async () => {
    const s = Store.load();
    const mk = (id, ts) => ({ id, examId: 'old1', examTitle: 'ชุดเก่า 1', takerName: 'นนท์', score: 1, total: 2, submittedAt: new Date(ts).toISOString(), perQuestion: [], _rec: 1, _recTs: ts });
    s.attempts.unshift(mk('attOct', Date.UTC(2025, 9, 15, 3, 0)), mk('attNovBkk', Date.UTC(2025, 9, 31, 18, 0))); // 31 ต.ค. 18:00 UTC = 1 พ.ย. 01:00 เวลาไทย
    Store.save(s);
    await new Promise(r => setTimeout(r, 300));
    const ids = Object.keys(__fakeFS.all()).filter(k => /_rec_att_2025_1[01]_att(Oct|NovBkk)$/.test(k));
    const nov = await FirebaseSync.loadPrefix('rec_att_2025_11_');
    const inApp = ['attOct', 'attNovBkk'].every(id => Store.load().attempts.some(a => a.id === id));
    return { ids, nov: nov.map(d => d.data.id), inApp };
  });
  check('month: doc ชื่อตามเดือนเวลาไทย (31 ต.ค. 18:00 UTC → 2025_11) และ query เฉพาะเดือนได้ / แอปยังโหลดครบ',
    mon.ids.includes(NS + 'rec_att_2025_10_attOct') && mon.ids.includes(NS + 'rec_att_2025_11_attNovBkk') && mon.nov.join() === 'attNovBkk' && mon.inApp, JSON.stringify(mon));
  await page.evaluate(() => { Store.deleteRecords('attempts', ['attOct']); const s = Store.load(); s.attempts = s.attempts.filter(a => a.id !== 'attOct'); Store.save(s); });
  await page.waitForTimeout(300);
  check('month: ลบผลสอบเดือนเก่า → ลบ doc ถูกชื่อ (เดือนของมัน)', !(await page.evaluate(() => !!__fakeFS.get('127_0_0_1_rec_att_2025_10_attOct'))) && (await page.evaluate(() => !!__fakeFS.get('127_0_0_1_rec_att_2025_11_attNovBkk'))));

  // ── 10) backup แบ่งส่วน + กู้คืน ──
  const bk = await page.evaluate(async () => {
    // ผลสอบแยก 2 รายการที่ใหญ่ (doc ละ ~600 KB) → backup รวม ~1.2 MB เกิน 1 MiB ถ้าไม่แบ่ง แต่กล่องหลักยังเล็ก
    const s = Store.load();
    ['attBig1', 'attBig2'].forEach((id, i) => s.attempts.unshift({ id, examId: 'old1', examTitle: 'ชุดเก่า 1', takerName: 'นนท์', score: 0, total: 2, submittedAt: new Date().toISOString(), perQuestion: [], note: 'ก'.repeat(200000), _rec: 1, _recTs: Date.now() + i }));
    Store.save(s);
    await new Promise(r => setTimeout(r, 300));
    const ok = await FirebaseSync.saveManualBackup(Store.load(), 'ทดสอบแบ่งส่วน');
    const list = await FirebaseSync.listBackups();
    const ids = Object.keys(__fakeFS.all()).filter(id => id.includes('_backup_manual_'));
    const data = await FirebaseSync.loadBackupData(list[0] && list[0].id);
    return { ok, listN: list.length, label: list[0] && list[0].label, ids, padOk: !!data && data.attempts.filter(a => a.note && a.note.length === 200000).length === 2, hasRec: !!data && data.attempts.some(a => a.id === 'attPend' && a._rec) };
  });
  check('backup: ใหญ่กว่า 1 ส่วน → แบ่งเป็นหลาย doc, รายการโชว์ตัวเดียว, โหลดกลับครบ (รวมผลสอบแยก)', bk.ok && bk.ids.length >= 2 && bk.listN === 1 && bk.label === 'ทดสอบแบ่งส่วน' && bk.padOk && bk.hasRec, JSON.stringify(bk));
  // ไม่ตัดกลาง emoji: ลองทั้งกรณีขอบส่วนตรงกลางคู่ surrogate และไม่ตรง → ทุกส่วนต้องไม่มีครึ่ง emoji ค้างที่ขอบ + โหลดกลับครบ
  const emo = await page.evaluate(async () => {
    const out = [];
    for (const pre of ['', 'a']) {
      const before = new Set(Object.keys(__fakeFS.all()));
      const txt = pre + '😀'.repeat(200000);
      await FirebaseSync.saveManualBackup({ x: txt }, 'emoji' + pre);
      const ids = Object.keys(__fakeFS.all()).filter(k => !before.has(k));
      const bad = ids.some(k => { const d = __fakeFS.get(k)._d; return /[\uD800-\uDBFF]$/.test(d) || /^[\uDC00-\uDFFF]/.test(d); });
      const main = ids.find(k => !/_p\d+$/.test(k));
      const back = await FirebaseSync.loadBackupData(main);
      out.push({ parts: ids.length, bad, same: !!back && back.x === txt });
      await FirebaseSync.deleteBackup(main);
    }
    return out;
  });
  check('backup: ไม่ตัดกลาง emoji ที่ขอบส่วน + โหลดกลับตรงทุกตัวอักษร (ลบแล้วไม่เหลือส่วนค้าง)', emo.every(e => e.parts >= 2 && !e.bad && e.same), JSON.stringify(emo));
  // backup แบบเก่า (doc เดียว ไม่มี _parts) ยังโหลดได้
  const oldBk = await page.evaluate(async () => {
    __fakeFS.put('127_0_0_1_backup_auto_2026-10-01', { _d: JSON.stringify({ exams: [], attempts: [{ id: 'x' }], members: [] }), _ts: 5, type: 'auto', date: '2026-10-01' });
    const list = await FirebaseSync.listBackups();
    const d = await FirebaseSync.loadBackupData('127_0_0_1_backup_auto_2026-10-01');
    return { n: list.length, att: d && d.attempts.length };
  });
  check('backup: แบบเก่า (doc เดียว) ยังโหลดได้', oldBk.n === 2 && oldBk.att === 1, JSON.stringify(oldBk));

  // กู้คืน backup แบบใหม่ผ่านหน้า backup (UI): สร้างผลสอบหลัง backup → กู้คืน → mainStore + doc แยก ตรงกับตอน backup
  await page.evaluate(async () => {
    const s = Store.load();
    s.attempts.unshift({ id: 'attAfter', examId: 'old1', examTitle: 'ชุดเก่า 1', takerName: 'นนท์', score: 2, total: 2, submittedAt: new Date().toISOString(), perQuestion: [], _rec: 1, _recTs: Date.now() });
    Store.save(s);
  });
  await page.waitForTimeout(300);
  await page.evaluate(() => navigate('admin_backup')); await page.waitForTimeout(500);
  await page.evaluate(() => document.getElementById('backupTabManual').click()); await page.waitForTimeout(200);
  await page.evaluate(() => document.querySelector('#backupList [data-restore]').click()); await page.waitForTimeout(600);
  const warn = await page.evaluate(() => document.getElementById('backupRestoreCompare').textContent);
  check('restore: เตือนจำนวนผลสอบแยกที่จะหาย', warn.includes('ผลสอบ 1 รายการ'), warn);
  await page.evaluate(() => {
    const i = document.getElementById('backupRestoreConfirmInput'); i.value = 'กู้คืน'; i.dispatchEvent(new Event('input'));
    document.getElementById('backupRestoreOk').click(); // สำเร็จแล้วแอปรีโหลดเองหลัง 800ms
  });
  await page.waitForTimeout(1200);
  recAtt = await fsRecs(page, 'att'); main = await fsMain(page);
  check('restore: doc แยกตรงกับ backup (attPend กลับมา/คงอยู่, attAfter ถูกลบ) และ mainStore ไม่มี record แยก',
    recAtt.some(r => r.d.id === 'attPend') && !recAtt.some(r => r.d.id === 'attAfter') && !main.attempts.some(a => a._rec) && recAtt.some(r => r.d.id === 'attBig1'), JSON.stringify({ rec: recAtt.map(r => r.d.id), main: main.attempts.map(a => a.id) }));

  // ── 11) แบนเนอร์วัดเฉพาะกล่องหลัก ──
  await openFakeFsPage(ctx, { page });
  const usage = await page.evaluate(() => ({ u: getStoreUsage(), main: new Blob([JSON.stringify(Store._mainPayload(Store.load()))]).size, all: new Blob([JSON.stringify(Store.load())]).size }));
  check('usage: getStoreUsage วัดเฉพาะกล่องหลัก + นับจำนวนที่แยกเก็บ', usage.u.bytes === usage.main && usage.main < usage.all && usage.u.recAtt >= 1, JSON.stringify(usage));
  await page.evaluate(() => navigate('admin')); await page.waitForTimeout(200);
  check('usage: บรรทัดในหน้า Admin บอกจำนวนที่แยกเก็บ', /แยกเก็บแล้ว: ผลสอบ \d+ รายการ/.test(await page.evaluate(() => document.getElementById('adminStorageInfo').textContent)));

  await ctx.close();
}


// ─────────────────────────────────────────────────────────────────
// Section: staleWrite (v48.57 / preview v48.70p) — กันบันทึกกล่องหลักทับด้วยสำเนาเก่า (compare-and-set + merge 3 ทาง)
// เหตุการณ์จริง 19 ต.ค. 2026: เครื่องที่ถือสำเนาเก่าบันทึกทั้งก้อน → ข้อสอบ/ผลสอบ/แต้มที่ใหม่กว่าหาย
// "เครื่องเก่า" จำลองด้วย window.__fsInit (staleCache + failServerGet + suppressUpdates) — ดู tests/fake-firestore.js
// ─────────────────────────────────────────────────────────────────
currentSection = 'staleWrite';
{
  const SW_FILE = 'index.html';
  const NS = '127_0_0_1_';
  const qs2 = () => [{ id: 'q1', no: 1, number: 1, page: 1, correct: 'A' }, { id: 'q2', no: 2, number: 2, page: 1, correct: 'B' }];
  const att = (id, examId, t) => ({ id, examId, examTitle: examId, takerName: 'นนท์', score: 1, total: 2, submittedAt: t, perQuestion: [] });
  const mkSrv = () => baseCache({
    exams: [mkExam('old1', 'เก่า1', 'คณิตศาสตร์', { questionCount: 2 }), mkExam('old2', 'เก่า2', 'คณิตศาสตร์', { questionCount: 2, order: 2 }), mkExam('new1', 'ใหม่1', 'คณิตศาสตร์', { questionCount: 2, order: 3 })],
    questions: { old1: qs2(), old2: qs2(), new1: qs2() },
    attempts: [att('a3', 'new1', '2026-10-07T10:00:00Z'), att('a2', 'old2', '2026-09-20T10:00:00Z'), att('a1', 'old1', '2026-09-01T10:00:00Z')],
    members: [{ pin: '1111', name: 'นนท์' }],
    gamification: { 'นนท์': { points: 100, stamps: 5, pointLog: [{ ts: 1, date: 'd1', amount: 50, reason: 'r1' }, { ts: 2, date: 'd2', amount: 50, reason: 'r2' }], _updatedAt: 2000 } },
  });
  const mkStale = () => { // สำเนาเก่า: ยังไม่มี new1 / a3 และแต้มเก่ากว่า
    const s = mkSrv(); s.exams = s.exams.filter(e => e.id !== 'new1'); delete s.questions.new1; s.attempts = s.attempts.filter(a => a.id !== 'a3');
    s.gamification['นนท์'] = { points: 50, stamps: 5, pointLog: [{ ts: 1, date: 'd1', amount: 50, reason: 'r1' }], _updatedAt: 1000 };
    return s;
  };
  const doc = (st, ts) => ({ _d: JSON.stringify(st), _ts: ts });
  async function swCtx() {
    const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 } });
    await ctx.route('**/firebasejs/**', r => r.abort());
    await ctx.addInitScript({ path: FAKE_FS_PATH_SW });
    await ctx.addInitScript(({ id, d }) => { if (localStorage.getItem('__fakeFS') === null) localStorage.setItem('__fakeFS', JSON.stringify({ [id]: d })); }, { id: NS + 'mainStore', d: doc(mkSrv(), 2000) });
    return ctx;
  }
  const FAKE_FS_PATH_SW = new URL('./fake-firestore.js', import.meta.url).pathname;
  async function swPage(ctx, init) {
    const page = await ctx.newPage(); page.on('dialog', d => d.accept());
    if (init) await page.addInitScript((f) => { window.__fsInit = f; }, init);
    await page.goto(BASE + '/' + SW_FILE, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof Store !== 'undefined' && Store._cloudLoaded === true, {}, { timeout: 8000 }).catch(() => {});
    await page.evaluate(() => { sessionStorage.setItem('appSession', JSON.stringify({ role: 'teacher', name: 'Admin', ts: Date.now() })); document.getElementById('offlineBanner')?.remove(); window.__merges = 0; const sd = FirebaseSync.saveDoc; FirebaseSync.saveDoc = async (id, data, opts) => { const ok = await sd(id, data, opts); if (id === 'mainStore' && opts && opts.result && opts.result.merged) window.__merges++; return ok; }; }); // นับเฉพาะการเขียนที่ชนกับเวอร์ชันของเครื่องอื่น (ต้อง merge)
    await page.waitForTimeout(300);
    return page;
  }
  const srvMain = (page) => page.evaluate((id) => JSON.parse(__fakeFS.get(id)._d), NS + 'mainStore');
  const ids = (arr) => arr.map(x => x.id).sort().join();

  // ── 1) เหตุการณ์จริง: เครื่องที่ถือสำเนาเก่าส่งผลสอบ + ได้แต้ม → ของใหม่บน server ต้องไม่หาย ──
  {
    const ctx = await swCtx();
    const A = await swPage(ctx, { staleCache: { [NS + 'mainStore']: doc(mkStale(), 1000) }, failServerGet: true, suppressUpdates: { [NS + 'mainStore']: true } });
    const pre = await A.evaluate(() => ({ ex: Store.load().exams.map(e => e.id).sort().join(), pts: Store.load().gamification['นนท์'].points }));
    check('stale: จำลองเครื่องเก่าได้จริง (ไม่เห็น new1, แต้ม 50)', pre.ex === 'old1,old2' && pre.pts === 50, JSON.stringify(pre));
    await A.evaluate(() => {
      const s = Store.load(); const g = s.gamification['นนท์'];
      g.points += 10; g.pointLog.push({ ts: 99, date: 'd9', amount: 10, reason: 'ส่งผลสอบ' }); g._updatedAt = 3000;
      s.attempts.unshift(Object.assign({ id: 'aNew', examId: 'old1', examTitle: 'เก่า1', takerName: 'นนท์', score: 2, total: 2, submittedAt: new Date().toISOString(), perQuestion: [] }, { _rec: 1, _recTs: Date.now() }));
      Store.save(s);
    });
    await A.waitForTimeout(600);
    const m = await srvMain(A);
    check('stale: ข้อสอบใหม่ (new1) + เฉลยบน server ไม่หาย', m.exams.some(e => e.id === 'new1') && (m.questions.new1 || []).length === 2, ids(m.exams));
    check('stale: ผลสอบใหม่ (a3) บน server ไม่หาย และผลสอบเก่าครบ', ['a1', 'a2', 'a3'].every(i => m.attempts.some(a => a.id === i)), ids(m.attempts));
    const g = m.gamification['นนท์'];
    check('stale: แต้มรวมถูก (100 บน server + 10 ใหม่ = 110) และประวัติครบ ไม่ถูกทับด้วยของเก่า', g.points === 110 && g.pointLog.length === 3 && g.pointLog.some(e => e.reason === 'ส่งผลสอบ') && g.pointLog.some(e => e.reason === 'r2'), JSON.stringify(g));
    const mem = await A.evaluate(() => ({ ex: Store.load().exams.map(e => e.id).sort().join(), pts: Store.load().gamification['นนท์'].points, merges: window.__merges }));
    check('stale: หลังบันทึก หน้าจอของเครื่องเก่าได้ข้อมูลล่าสุดมาด้วย (ผ่าน merge 1 ครั้ง)', mem.ex.includes('new1') && mem.pts === 110 && mem.merges === 1, JSON.stringify(mem));
    const rec = Object.keys(await A.evaluate(() => __fakeFS.all())).filter(k => k.includes('_rec_att_'));
    check('stale: ผลสอบใหม่ยังเขียนเป็น doc แยกตามเดิม', rec.length === 1, JSON.stringify(rec));
    await ctx.close();
  }

  // ── 2) เครื่องปกติ (เห็นเวอร์ชันล่าสุด) → เขียนตรงๆ ไม่ต้อง merge ──
  {
    const ctx = await swCtx();
    const A = await swPage(ctx);
    await A.evaluate(() => { const s = Store.load(); s.exams.find(e => e.id === 'old1').title = 'เก่า1 แก้ชื่อ'; Store.save(s); });
    await A.waitForTimeout(400);
    const m = await srvMain(A); const merges = await A.evaluate(() => window.__merges);
    check('fast path: เครื่องที่เห็นล่าสุดเขียนตรงๆ (ไม่ merge) และบันทึกถูก', merges === 0 && m.exams.find(e => e.id === 'old1').title === 'เก่า1 แก้ชื่อ', 'merges=' + merges);
    await A.evaluate(() => { const s = Store.load(); s.exams.find(e => e.id === 'old1').title = 'เก่า1 แก้ชื่อ 2'; Store.save(s); });
    await A.waitForTimeout(400);
    check('fast path: บันทึกต่อเนื่องหลายครั้งยังไม่เข้า merge (base ตามทันหลังเขียนเอง)', (await A.evaluate(() => window.__merges)) === 0 && (await srvMain(A)).exams.find(e => e.id === 'old1').title === 'เก่า1 แก้ชื่อ 2');
    await ctx.close();
  }

  // ── 3) เครื่องอื่นลบผลสอบ → เครื่องนี้ไม่ฟื้นกลับ (บั๊กเดิม: ผลสอบที่ลบแล้วเด้งกลับ) ──
  {
    const ctx = await swCtx();
    const A = await swPage(ctx), B = await swPage(ctx);
    await B.evaluate(() => { Store.deleteRecords('attempts', ['a2']); const s = Store.load(); s.attempts = s.attempts.filter(a => a.id !== 'a2'); Store.save(s); });
    await A.waitForTimeout(1500); // listener ของ A รับการลบ
    const aHas = await A.evaluate(() => Store.load().attempts.some(a => a.id === 'a2'));
    await A.evaluate(() => { const s = Store.load(); s.gamification['นนท์'].points += 1; s.gamification['นนท์']._updatedAt = Date.now(); Store.save(s); });
    await A.waitForTimeout(600);
    const m = await srvMain(A);
    check('delete: ผลสอบที่ลบจากเครื่อง B ไม่ถูกเครื่อง A ฟื้นกลับ (ทั้งในหน้าจอและบน server)', !aHas && !m.attempts.some(a => a.id === 'a2') && m.attempts.length === 2, 'aHas=' + aHas + ' srv=' + ids(m.attempts));
    // ผลสอบที่สร้างในเครื่อง A แต่ยังไม่ขึ้น cloud ต้องไม่หาย
    await A.evaluate(() => { __fakeFS.failWrites = true; const s = Store.load(); s.attempts.unshift(Object.assign({ id: 'aLocal', examId: 'old1', examTitle: 'เก่า1', takerName: 'นนท์', score: 1, total: 2, submittedAt: new Date().toISOString(), perQuestion: [] })); Store.save(s); });
    await A.waitForTimeout(500);
    await B.evaluate(() => { const s = Store.load(); s.gamification['นนท์'].points += 5; s.gamification['นนท์']._updatedAt = Date.now(); Store.save(s); }); // เครื่อง B เขียนระหว่าง A ออฟไลน์? (B ใช้ failWrites ของตัวเอง = ปกติ)
    await B.waitForTimeout(500);
    await A.evaluate(() => { __fakeFS.failWrites = false; localStorage.setItem('nanont:syncPending', '1'); return Store.flushPendingSync(); });
    await A.waitForTimeout(900);
    const m2 = await srvMain(A);
    check('offline: ผลสอบที่สร้างตอนเขียนไม่ได้ ยังขึ้น server หลัง flush และไม่ทับของเครื่องอื่น', m2.attempts.some(a => a.id === 'aLocal') && m2.gamification['นนท์'].points >= 106, ids(m2.attempts) + ' pts=' + m2.gamification['นนท์'].points);
    await ctx.close();
  }

  // ── 4) ลบเองจากเครื่องนี้ต้องลบจริง แม้ server ถูกเครื่องอื่นแก้ระหว่างนั้น ──
  {
    const ctx = await swCtx();
    const A = await swPage(ctx, { suppressUpdates: { [NS + 'mainStore']: true } }); // A ไม่เห็นการอัปเดตของ B → base เก่า
    const B = await swPage(ctx);
    await B.evaluate(() => { const s = Store.load(); s.attempts.unshift({ id: 'a4', examId: 'old1', examTitle: 'เก่า1', takerName: 'นนท์', score: 2, total: 2, submittedAt: new Date().toISOString(), perQuestion: [] }); Store.save(s); });
    await B.waitForTimeout(500);
    await A.evaluate(() => { Store.deleteRecords('exams', ['old2']); const s = Store.load(); s.exams = s.exams.filter(e => e.id !== 'old2'); delete s.questions.old2; Store.save(s); });
    await A.waitForTimeout(700);
    const m = await srvMain(A);
    check('explicit delete: ลบข้อสอบเองจากเครื่องเก่า → หายจริง + ของใหม่ของเครื่อง B (a4) ยังอยู่', !m.exams.some(e => e.id === 'old2') && !('old2' in m.questions) && m.attempts.some(a => a.id === 'a4') && m.exams.some(e => e.id === 'new1'), ids(m.exams) + ' | ' + ids(m.attempts));
    await ctx.close();
  }

  // ── 5) แก้เฉลยคนละข้อสอบพร้อมกันจาก 2 เครื่อง → ได้ทั้งสองการแก้ ──
  {
    const ctx = await swCtx();
    const A = await swPage(ctx, { suppressUpdates: { [NS + 'mainStore']: true } });
    const B = await swPage(ctx);
    await B.evaluate(() => { const s = Store.load(); s.questions.old2[0].correct = 'D'; Store.save(s); });
    await B.waitForTimeout(500);
    await A.evaluate(() => { const s = Store.load(); s.questions.old1[0].correct = 'C'; Store.save(s); });
    await A.waitForTimeout(700);
    const m = await srvMain(A);
    check('concurrent: แก้เฉลยคนละชุดจาก 2 เครื่อง → ได้ทั้งคู่ (old1=C, old2=D)', m.questions.old1[0].correct === 'C' && m.questions.old2[0].correct === 'D', JSON.stringify([m.questions.old1[0].correct, m.questions.old2[0].correct]));
    await ctx.close();
  }

  // ── 6) ออฟไลน์ (ทรานแซกชันล้ม) → syncPending → flush แล้ว merge ถูก ──
  {
    const ctx = await swCtx();
    const A = await swPage(ctx);
    await A.evaluate(() => { __fakeFS.offline = true; const s = Store.load(); s.exams.find(e => e.id === 'old1').title = 'แก้ตอนออฟไลน์'; Store.save(s); });
    await A.waitForTimeout(600);
    const pend = await A.evaluate(() => localStorage.getItem('nanont:syncPending'));
    check('offline: เขียนไม่ได้ → ติดธง syncPending และ server ยังไม่เปลี่ยน', pend === '1' && (await srvMain(A)).exams.find(e => e.id === 'old1').title === 'เก่า1', String(pend));
    const B = await swPage(ctx);
    await B.evaluate(() => { const s = Store.load(); s.exams.find(e => e.id === 'old2').title = 'แก้จากเครื่อง B'; Store.save(s); });
    await B.waitForTimeout(500);
    // เทสต์ทุกหน้าใช้ localStorage ร่วมกัน (จริงๆ คือคนละเครื่อง) → B ล้างธงของ A ไปด้วย ตั้งกลับเหมือนที่เครื่อง A จะมี
    await A.evaluate(() => { __fakeFS.offline = false; localStorage.setItem('nanont:syncPending', '1'); return Store.flushPendingSync(); });
    await A.waitForTimeout(900);
    const m = await srvMain(A);
    check('offline: flush แล้วได้ทั้งการแก้ของ A (old1) และของ B (old2)', m.exams.find(e => e.id === 'old1').title === 'แก้ตอนออฟไลน์' && m.exams.find(e => e.id === 'old2').title === 'แก้จากเครื่อง B', JSON.stringify(m.exams.map(e => e.title)));
    await ctx.close();
  }

  // ── 7) กู้คืน backup ยังเขียนทับเต็มโดยตั้งใจ (ไม่ merge) ──
  {
    const src = fs.readFileSync(new URL('../' + SW_FILE, import.meta.url), 'utf8');
    check('static: หน้ากู้คืน backup เขียนทับเต็ม (ไม่ส่ง cas) แล้วตั้ง base ใหม่', /saveDoc\('mainStore', _payload, _saveOpts\)/.test(src) && /Store\._setBase\(_payload/.test(src));
  }
}

// ─────────────────────────────────────────────────────────────────
// Section: editorSplit (v48.71p) — หน้ากรอกเฉลยแบบแบ่งจอ (PDF ซ้าย สลับโจทย์/เฉลย, ตารางเดิมขวา)
// + ปุ่มลัด 1–5/ก–จ/a–e, ↑↓, 0 ล้าง + เตือนออกโดยไม่บันทึก + คอลัมน์ Tag เปิด/ปิดได้ (ค่าเริ่มต้นซ่อน)
// + หน้าสร้างข้อสอบแบบสั้น / ปุ่ม "+ สร้างชุดใหม่" ในหน้ารายการ — ขึ้น production แล้ว (v48.58)
// pdf.js โหลดไม่ได้ใน sandbox → stub PdfViewer.create ให้บันทึกการเรียก (load/page/destroy)
// ─────────────────────────────────────────────────────────────────
currentSection = 'editorSplit';
{
  const ES_FILE = 'index.html';
  const L = ['A', 'B', 'C', 'D'];
  const esQs = () => Array.from({ length: 20 }, (_, i) => ({
    id: 'q' + (i + 1), no: i + 1, number: i + 1, page: Math.ceil((i + 1) / 5), correct: i < 4 ? L[i] : '',
    choices: { A: '', B: '', C: '', D: '' }, ...(i === 15 ? { optCount: 5 } : {}),
  }));
  const esCache = (examExtra = {}) => baseCache({
    exams: [mkExam('es1', 'ชุดแบ่งจอ', 'คณิตศาสตร์', { questionCount: 20, pdfUrl: './q.pdf', answerPdfUrl: './a.pdf', ...examExtra })],
    questions: { es1: esQs() },
    subjectTopics: { 'คณิตศาสตร์': ['เศษส่วน'] },
  });
  const stubPdf = (page) => page.evaluate(() => {
    window.__pdf = [];
    PdfViewer.create = (id) => ({
      loadUrl: async (u, p) => { window.__pdf.push(['load', id, u, p]); },
      setPage: (p) => { window.__pdf.push(['page', id, p]); },
      destroy: () => { window.__pdf.push(['destroy', id]); },
    });
  });
  const openEditor = async (page) => { await page.evaluate(() => navigate('admin_editor', { id: 'es1' })); await page.waitForTimeout(400); };
  const lastPage = (page) => page.evaluate(() => { const p = window.__pdf.filter(c => c[0] === 'page' && c[1] === 'editorPdfViewer'); return p.length ? p[p.length - 1][2] : null; });
  const selIdx = (page) => page.evaluate(() => [...document.querySelectorAll('#editorTbody tr')].findIndex(t => t.classList.contains('rowActive')));
  const rowSel = (page, i) => page.evaluate((i) => (document.querySelectorAll('#editorTbody tr')[i].querySelector('.correctBtn.selected') || {}).dataset?.val || '', i);
  const key = (page, k, code) => page.evaluate(([k, code]) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: code || '', bubbles: true, cancelable: true })), [k, code]);

  // 1) iPad แนวนอน 1180px: โครงแบ่งจอ + PDF โหลด + Tag ซ่อนเป็นค่าเริ่มต้น
  const { ctx, page } = await newSeededPage({ file: ES_FILE, cache: esCache(), viewport: { width: 1180, height: 820 } });
  await stubPdf(page);
  await openEditor(page);
  const lay = await page.evaluate(() => {
    const sp = document.getElementById('editorSplit');
    const ths = [...document.querySelectorAll('#page-admin_editor .tableBox thead th')];
    const td = document.querySelector('#editorTbody tr:first-child td:nth-child(5)');
    const pw = document.querySelector('.editorPdfWrap').getBoundingClientRect();
    const sd = document.querySelector('.editorSide').getBoundingClientRect();
    return {
      grid: getComputedStyle(sp).display, tableInSide: !!document.querySelector('.editorSide #editorTbody'),
      pdfLeft: pw.width > 300 && pw.right <= sd.left + 1, noTag: sp.classList.contains('noTag'),
      tagTh: getComputedStyle(ths[5]).display, tagTd: getComputedStyle(td).display,
      collapsed: document.getElementById('editorSetCard').classList.contains('collapsed'),
      ansTab: getComputedStyle(document.getElementById('editorTabAnswer')).display,
      loads: window.__pdf.filter(c => c[0] === 'load'), sideW: Math.round(sd.width),
      overflowX: document.querySelector('.editorSide .tableBox').scrollWidth - document.querySelector('.editorSide .tableBox').clientWidth,
      prog: document.getElementById('editorProgress').textContent,
    };
  });
  check('editorSplit: 1180px เป็นกริดแบ่งจอ PDF ซ้าย ตารางเดิมอยู่ฝั่งขวา', lay.grid === 'grid' && lay.tableInSide && lay.pdfLeft, JSON.stringify(lay));
  check('editorSplit: โหลด PDF โจทย์ (q.pdf แปลงเป็น URL เต็ม) ที่หน้าของข้อแรก ไม่โหลด PDF เฉลยจนกว่าจะกดแท็บ', lay.loads.length === 1 && lay.loads[0][1] === 'editorPdfViewer' && /\/q\.pdf$/.test(lay.loads[0][2]) && lay.loads[0][3] === 1, JSON.stringify(lay.loads));
  check('editorSplit: คอลัมน์ Tag ซ่อนเป็นค่าเริ่มต้น (หัว+เซลล์) ฝั่งขวาแคบ', lay.noTag && lay.tagTh === 'none' && lay.tagTd === 'none' && lay.sideW < 420, JSON.stringify(lay));
  check('editorSplit: ตารางฝั่งขวาไม่ล้นแนวนอน (เห็นคอลัมน์ฟรีครบ)', lay.overflowX <= 1, String(lay.overflowX));
  check('editorSplit: มี PDF แล้ว → ตั้งค่าชุดข้อสอบพับไว้, มีแท็บเฉลยเพราะมี answerPdfUrl', lay.collapsed && lay.ansTab !== 'none', JSON.stringify(lay));
  check('editorSplit: แสดงความคืบหน้า กรอกแล้ว 4/20', lay.prog === 'กรอกแล้ว 4/20', lay.prog);

  // 2) คลิกแถว → PDF เลื่อนไปหน้าของข้อนั้น; ปุ่มลัดเลือกคำตอบแล้วข้ามไปข้อถัดไป
  await page.locator('#editorTbody tr').nth(6).locator('td').nth(1).click();
  await page.waitForTimeout(100);
  check('editorSplit: คลิกแถวข้อ 7 (หน้า 2) → PDF setPage(2)', (await lastPage(page)) === 2, String(await lastPage(page)));
  await page.locator('#editorTbody tr').nth(9).locator('td').nth(1).click();
  await page.keyboard.press('3');
  await page.waitForTimeout(100);
  check('editorSplit: กด 3 ที่ข้อ 10 → เฉลย ค + เลื่อนไปข้อ 11 + PDF ตามไปหน้า 3', (await rowSel(page, 9)) === 'C' && (await selIdx(page)) === 10 && (await lastPage(page)) === 3, JSON.stringify([await rowSel(page, 9), await selIdx(page), await lastPage(page)]));
  await key(page, 'ข');
  check('editorSplit: กด ข (แป้นไทย) → เฉลย B แล้วไปข้อถัดไป', (await rowSel(page, 10)) === 'B' && (await selIdx(page)) === 11, JSON.stringify([await rowSel(page, 10), await selIdx(page)]));
  await key(page, 'd');
  check('editorSplit: กด d → เฉลย D', (await rowSel(page, 11)) === 'D', await rowSel(page, 11));
  await key(page, 'ArrowUp');
  await key(page, '0', 'Digit0');
  check('editorSplit: ↑ กลับข้อ 12 แล้วกด 0 → ล้างเฉลย (อยู่ข้อเดิม)', (await rowSel(page, 11)) === '' && (await selIdx(page)) === 11, JSON.stringify([await rowSel(page, 11), await selIdx(page)]));
  await key(page, '5', 'Digit5');
  check('editorSplit: กด 5 ที่ข้อที่ไม่มีตัวเลือก จ → ไม่เปลี่ยน ไม่ข้ามข้อ', (await rowSel(page, 11)) === '' && (await selIdx(page)) === 11, JSON.stringify([await rowSel(page, 11), await selIdx(page)]));
  await page.locator('#editorTbody tr').nth(15).locator('td').nth(1).click();
  await key(page, 'จ');
  check('editorSplit: กด จ ที่ข้อ 16 (มีตัวเลือก จ) → เฉลย E', (await rowSel(page, 15)) === 'E', await rowSel(page, 15));
  // พิมพ์ในช่องหน้า → ไม่ถูกตีเป็นปุ่มลัด
  const pg = page.locator('#editorTbody tr').nth(2).locator('input[data-field="page"]');
  await pg.click(); await pg.fill(''); await page.keyboard.type('2');
  check('editorSplit: พิมพ์ 2 ในช่องหน้า → ช่องเป็น 2 และไม่เลือกคำตอบ/ไม่ข้ามข้อ', (await pg.inputValue()) === '2' && (await rowSel(page, 2)) === 'C' && (await selIdx(page)) === 2, JSON.stringify([await pg.inputValue(), await rowSel(page, 2), await selIdx(page)]));

  // 3) ธง "ยังไม่บันทึก" + เตือนออกจากหน้า (ยกเลิก = อยู่หน้าเดิม) + บันทึกแล้วออกได้เลย
  const dirty = await page.evaluate(() => ({ d: window._editorDirty, badge: getComputedStyle(document.getElementById('editorDirtyBadge')).display }));
  check('editorSplit: แก้แล้วขึ้นป้าย "ยังไม่บันทึก"', dirty.d === true && dirty.badge !== 'none', JSON.stringify(dirty));
  page.removeAllListeners('dialog');
  let dialogs = [];
  page.on('dialog', d => { dialogs.push(d.message()); d.dismiss(); });
  await page.evaluate(() => navigate('admin_exams'));
  await page.waitForTimeout(150);
  const stay = await page.evaluate(() => window._currentPage);
  check('editorSplit: ออกจากหน้าขณะยังไม่บันทึก → มี confirm, กดยกเลิกแล้วอยู่หน้าเดิม', dialogs.length === 1 && /ยังไม่บันทึก/.test(dialogs[0]) && stay === 'admin_editor', JSON.stringify([dialogs, stay]));
  const notSaved = await page.evaluate(() => Store.load().questions.es1[9].correct);
  check('editorSplit: ก่อนกดบันทึก ค่าใน store ยังเป็นค่าเดิม', notSaved === '', notSaved);
  await page.click('#editorSave');
  await page.waitForTimeout(100);
  const saved = await page.evaluate(() => { const q = Store.load().questions.es1; return { d: window._editorDirty, q10: q[9].correct, q11: q[10].correct, q12: q[11].correct, q16: q[15].correct, q3page: q[2].page, keys: Object.keys(q[9]).sort().join(',') }; });
  check('editorSplit: กดบันทึก → store ได้ค่าจากปุ่มลัด (C/B/ว่าง/E) + หน้า + ธงหาย', !saved.d && saved.q10 === 'C' && saved.q11 === 'B' && saved.q12 === '' && saved.q16 === 'E' && saved.q3page === 2, JSON.stringify(saved));
  check('editorSplit: รูปแบบข้อมูลข้อไม่เปลี่ยน (ไม่มีฟิลด์ใหม่)', saved.keys === 'choices,correct,id,no,number,page', saved.keys);
  dialogs = [];
  await page.evaluate(() => navigate('admin_exams'));
  await page.waitForTimeout(150);
  const left = await page.evaluate(() => ({ p: window._currentPage, destroyed: window.__pdf.filter(c => c[0] === 'destroy').map(c => c[1]) }));
  check('editorSplit: บันทึกแล้วออกได้ไม่ถาม + เก็บกวาด PDF viewer', dialogs.length === 0 && left.p === 'admin_exams' && left.destroyed.includes('editorPdfViewer'), JSON.stringify([dialogs, left]));
  const keyAfter = await page.evaluate(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '1', code: 'Digit1', bubbles: true })); return Store.load().questions.es1[0].correct; });
  check('editorSplit: ออกจากหน้าแล้วปุ่มลัดไม่ทำงานต่อ', keyAfter === 'A', keyAfter);

  // 4) แท็บเฉลย (โหลดเมื่อกด + จำแท็บ) และ Tag เปิด/ปิด (จำค่า, เลือก tag ได้)
  await openEditor(page);
  await page.click('#editorTabAnswer');
  await page.waitForTimeout(100);
  const ans = await page.evaluate(() => ({ loads: window.__pdf.filter(c => c[0] === 'load' && c[1] === 'editorAnswerPdfViewer').map(c => c[2]), on: document.getElementById('editorTabAnswer').classList.contains('on'), qHidden: document.getElementById('editorPdfViewer').classList.contains('editorPdfHidden'), ls: localStorage.getItem('nanont:editorPdfTab') }));
  check('editorSplit: กดแท็บเฉลย → โหลด ./a.pdf, ซ่อนโจทย์ (visibility), จำแท็บ', ans.loads.length === 1 && /\/a\.pdf$/.test(ans.loads[0]) && ans.on && ans.qHidden && ans.ls === 'answer', JSON.stringify(ans));
  const before = (await page.evaluate(() => window.__pdf.length));
  await page.locator('#editorTbody tr').nth(12).locator('td').nth(1).click();
  const noFollow = await page.evaluate((n) => window.__pdf.slice(n).filter(c => c[0] === 'page').length, before);
  check('editorSplit: อยู่แท็บเฉลย → คลิกข้อไม่เลื่อน PDF (เลขหน้าเฉลยไม่ตรงกับโจทย์)', noFollow === 0, String(noFollow));
  await page.click('#editorTabQuestion');
  await page.click('#editorTagToggle');
  const tagOn = await page.evaluate(() => {
    const th = document.querySelectorAll('#page-admin_editor .tableBox thead th')[5];
    const sel = document.querySelector('#editorTbody tr:first-child select.tagSel');
    return { th: getComputedStyle(th).display, vis: !!(sel && sel.offsetParent), ls: localStorage.getItem('nanont:editorShowTag'), txt: document.getElementById('editorTagToggle').textContent };
  });
  check('editorSplit: กด "แสดง Tag" → เห็นคอลัมน์ + dropdown, จำค่า, ปุ่มเปลี่ยนเป็น "ซ่อน Tag"', tagOn.th !== 'none' && tagOn.vis && tagOn.ls === '1' && /ซ่อน Tag/.test(tagOn.txt), JSON.stringify(tagOn));
  await page.selectOption('#editorTbody tr:first-child select.tagSel', 'เศษส่วน');
  const tagSaved = await page.evaluate(() => Store.load().questions.es1[0].tags);
  check('editorSplit: เลือก tag ใน dropdown → บันทึกลง store', Array.isArray(tagSaved) && tagSaved[0] === 'เศษส่วน', JSON.stringify(tagSaved));
  await page.evaluate(() => navigate('admin_exams'));
  await openEditor(page);
  const remembered = await page.evaluate(() => ({ noTag: document.getElementById('editorSplit').classList.contains('noTag'), tab: document.getElementById('editorTabAnswer').classList.contains('on') }));
  check('editorSplit: เข้าใหม่ → จำค่าแสดง Tag (ไม่ซ่อน)', remembered.noTag === false, JSON.stringify(remembered));
  // Tag ด่วน: ซ่อนในโหมดแบ่งจอจนกว่าจะกดปุ่ม
  const qt = await page.evaluate(() => { const a = getComputedStyle(document.getElementById('editorQuickTag')).display; document.getElementById('editorQuickTagToggle').click(); const b = getComputedStyle(document.getElementById('editorQuickTag')).display; return [a, b]; });
  check('editorSplit: แผง Tag ด่วนซ่อนในโหมดแบ่งจอ กดปุ่มแล้วโผล่', qt[0] === 'none' && qt[1] !== 'none', JSON.stringify(qt));
  await ctx.close();

  // 5) ไม่มี PDF เฉลย → ไม่มีแท็บเฉลย; ไม่มี PDF โจทย์ → กล่องว่าง + ตั้งค่ากางออก; เปลี่ยน URL PDF → โหลดใหม่
  const { ctx: c5, page: p5 } = await newSeededPage({ file: ES_FILE, cache: esCache({ pdfUrl: '', answerPdfUrl: '' }), viewport: { width: 1180, height: 820 } });
  await stubPdf(p5);
  await p5.evaluate(() => localStorage.setItem('nanont:editorPdfTab', 'answer'));
  await openEditor(p5);
  const np = await p5.evaluate(() => ({ ans: getComputedStyle(document.getElementById('editorTabAnswer')).display, empty: getComputedStyle(document.getElementById('editorPdfEmpty')).display, open: !document.getElementById('editorSetCard').classList.contains('collapsed'), loads: window.__pdf.length, qOn: document.getElementById('editorTabQuestion').classList.contains('on') }));
  check('editorSplit: ไม่มี PDF → ไม่มีแท็บเฉลย, กล่อง "ยังไม่มี PDF", ตั้งค่ากางไว้, ไม่เรียกโหลด, แท็บโจทย์แม้จำแท็บเฉลยไว้', np.ans === 'none' && np.empty !== 'none' && np.open && np.loads === 0 && np.qOn, JSON.stringify(np));
  await p5.fill('#editorPdfUrl', './new.pdf');
  await p5.click('#editorPdfUrlBtn');
  await p5.waitForTimeout(100);
  const reload = await p5.evaluate(() => ({ loads: window.__pdf.filter(c => c[0] === 'load').map(c => c[2]), empty: getComputedStyle(document.getElementById('editorPdfEmpty')).display }));
  check('editorSplit: ใส่ URL PDF ในตั้งค่า → โหลดฝั่งซ้ายทันที', reload.loads.some(u => /\/new\.pdf$/.test(u)) && reload.empty === 'none', JSON.stringify(reload));
  await c5.close();

  // 6) จอแคบ (v48.61 พฤติกรรมใหม่): ไม่มี PDF แบบฝัง/ไม่เรียก PdfViewer จนกว่าจะกด "ดูโจทย์", มีหัวพับตั้งค่า (พับเมื่อมี PDF),
  //    แผง Tag ด่วนซ่อนจนกดปุ่ม, iPad แนวตั้งยังเห็นคอลัมน์ Tag, มือถือซ่อน Tag ตามเดิม
  for (const [w, h, tagVisible] of [[820, 1180, true], [390, 844, false]]) {
    const { ctx: cn, page: pn } = await newSeededPage({ file: ES_FILE, cache: esCache(), viewport: { width: w, height: h } });
    await stubPdf(pn);
    await openEditor(pn);
    const nar = await pn.evaluate(() => ({ pdf: getComputedStyle(document.querySelector('.editorPdfWrap')).display, head: getComputedStyle(document.getElementById('editorSetHead')).display, body: getComputedStyle(document.getElementById('editorSetBody')).display, calls: window.__pdf.length, tag: getComputedStyle(document.querySelectorAll('#page-admin_editor .tableBox thead th')[5]).display, qt: getComputedStyle(document.getElementById('editorQuickTag')).display }));
    check(`editorSplit: ${w}px ไม่มี PDF แบบฝังและไม่โหลด PDF จนกว่าจะกด "ดูโจทย์", มีหัวพับตั้งค่า (พับไว้เพราะมี PDF)`, nar.pdf === 'none' && nar.calls === 0 && nar.head !== 'none' && nar.body === 'none', JSON.stringify(nar));
    check(`editorSplit: ${w}px คอลัมน์ Tag ${tagVisible ? 'ยังเห็น (ไม่ใช้ปุ่มซ่อน)' : 'ซ่อนตามกฎมือถือเดิม'} + แผง Tag ด่วนซ่อนจนกดปุ่ม "Tag ด่วน"`, (nar.tag !== 'none') === tagVisible && nar.qt === 'none', JSON.stringify(nar));
    await cn.close();
  }

  // 6.5) เปลี่ยนวิชาในหน้ากรอกเฉลย (v48.59): เดิม applySubject เรียก renderEditorTopicTags() ที่ไม่มีอยู่จริง → ReferenceError
  //      วิชาถูกบันทึกแต่ไม่มี toast / dropdown Tag ยังเป็นของวิชาเดิม / chip Tag ด่วนยังเป็นของวิชาเดิม
  const { ctx: cs, page: ps } = await newSeededPage({ file: ES_FILE, cache: { ...esCache(), subjectTopics: { 'คณิตศาสตร์': ['เศษส่วน'], 'วิทยาศาสตร์': ['แรง', 'พลังงาน'] } }, viewport: { width: 1180, height: 820 } });
  const subjErrs = [];
  ps.on('pageerror', e => subjErrs.push(e.message));
  await stubPdf(ps);
  await openEditor(ps);
  await ps.evaluate(() => { const c = document.getElementById('editorSetCard'); if (c.classList.contains('collapsed')) document.getElementById('editorSetHead').click(); });
  await ps.evaluate(() => document.getElementById('editorQuickTagToggle').click());
  await ps.selectOption('#editorExamSubjectSelect', 'วิทยาศาสตร์');
  await ps.click('#editorSubjectBtn');
  await ps.waitForTimeout(250);
  const sj = await ps.evaluate(() => ({
    subj: Store.load().exams.find(e => e.id === 'es1').subject,
    toast: [...document.querySelectorAll('.toast, #toast')].map(t => t.textContent).join('|') + '|' + (document.body.innerText.includes('บันทึกวิชาแล้ว') ? 'บันทึกวิชาแล้ว' : ''),
    opts: [...document.querySelector('#editorTbody tr:first-child select.tagSel').options].map(o => o.value).filter(Boolean),
    chips: [...document.querySelectorAll('#editorQuickTagChips [data-qtag-label]')].map(c => c.textContent.replace('✓ ', '').trim()),
    meta: document.getElementById('editorMeta').textContent,
  }));
  check('editorSplit: เปลี่ยนวิชาแล้วกด ✓ → ไม่มี error + บันทึกวิชาลง store + ขึ้น toast "บันทึกวิชาแล้ว"', subjErrs.length === 0 && sj.subj === 'วิทยาศาสตร์' && /บันทึกวิชาแล้ว/.test(sj.toast), JSON.stringify([subjErrs, sj]));
  check('editorSplit: เปลี่ยนวิชาแล้ว dropdown Tag ของแต่ละข้อ + chip Tag ด่วน เปลี่ยนเป็นรายการ tag ของวิชาใหม่ (ไม่ใช่ของคณิต)', JSON.stringify(sj.opts) === JSON.stringify(['แรง', 'พลังงาน']) && JSON.stringify(sj.chips) === JSON.stringify(['แรง', 'พลังงาน']) && /วิทยาศาสตร์/.test(sj.meta), JSON.stringify(sj));
  await cs.close();

  // 6.6) สร้างโฟลเดอร์ใหม่จากหน้าสร้างข้อสอบ (v48.60)
  const { ctx: cf, page: pf } = await newSeededPage({ file: ES_FILE, cache: baseCache({ examFolders: [{ id: 'fOld', subject: 'วิทยาศาสตร์', name: 'วิทย์ แยกเรื่อง', order: 3 }] }), viewport: { width: 1180, height: 820 } });
  const fErrs = []; pf.on('pageerror', e => fErrs.push(e.message));
  await pf.evaluate(() => navigate('admin_new'));
  await pf.waitForTimeout(200);
  const vis = (id) => pf.evaluate((id) => { const e = document.getElementById(id); return !!e && getComputedStyle(e).display !== 'none' && e.offsetParent !== null; }, id);
  check('newFolder: ยังไม่เลือกวิชา → ช่องโฟลเดอร์ซ่อน', !(await vis('newFolderWrap')));
  await pf.selectOption('#newSubjectSelect', 'ภาษาไทย');
  check('newFolder: วิชาที่ยังไม่มีโฟลเดอร์เลย → ช่องโฟลเดอร์ + ปุ่ม "+ โฟลเดอร์ใหม่" ยังเห็น (สร้างโฟลเดอร์แรกได้)', (await vis('newFolderWrap')) && (await vis('newFolderAddBtn')) && !(await vis('newFolderAddRow')));
  await pf.selectOption('#newSubjectSelect', 'อื่นๆ');
  check('newFolder: วิชา "อื่นๆ" → ซ่อนช่องโฟลเดอร์ (โฟลเดอร์ผูกกับวิชาจริง)', !(await vis('newFolderWrap')));
  await pf.selectOption('#newSubjectSelect', 'วิทยาศาสตร์');
  await pf.click('#newFolderAddBtn');
  check('newFolder: กดปุ่ม → โผล่ช่องพิมพ์ชื่อ', await vis('newFolderAddRow'));
  await pf.fill('#newFolderName', '  วิทย์ L5 ปี70  ');
  await pf.keyboard.press('Enter');
  await pf.waitForTimeout(150);
  const nf = await pf.evaluate(() => { const fs = Store.load().examFolders; const f = fs.find(x => x.name === 'วิทย์ L5 ปี70'); const sel = document.getElementById('newFolderSelect'); return { f, count: fs.length, selVal: sel.value, selText: sel.options[sel.selectedIndex].textContent, row: getComputedStyle(document.getElementById('newFolderAddRow')).display }; });
  check('newFolder: Enter → สร้างโฟลเดอร์ในวิชาที่เลือก (ตัดช่องว่างหัวท้าย, order = max+1, id folder_*) และเลือกให้ทันที', !!nf.f && nf.f.subject === 'วิทยาศาสตร์' && nf.f.order === 4 && /^folder_/.test(nf.f.id) && nf.selVal === nf.f.id && nf.row === 'none' && fErrs.length === 0, JSON.stringify([nf, fErrs]));
  await pf.fill('#newTitle', 'ชุดในโฟลเดอร์ใหม่'); await pf.fill('#newQCount', '3');
  await pf.click('#newCreateBtn'); await pf.waitForTimeout(700);
  const made = await pf.evaluate(() => { const fs = Store.load().examFolders; const f = fs.find(x => x.name === 'วิทย์ L5 ปี70'); const e = Store.load().exams.find(x => x.title === 'ชุดในโฟลเดอร์ใหม่'); return { eFolder: e && e.folderId, fId: f && f.id }; });
  check('newFolder: สร้างข้อสอบต่อ → exam.folderId = โฟลเดอร์ที่เพิ่งสร้าง', made.eFolder && made.eFolder === made.fId, JSON.stringify(made));
  await pf.evaluate(() => navigate('admin_new'));
  await pf.selectOption('#newSubjectSelect', 'วิทยาศาสตร์');
  await pf.click('#newFolderAddBtn');
  await pf.fill('#newFolderName', 'วิทย์   แยกเรื่อง');
  await pf.click('#newFolderOkBtn'); await pf.waitForTimeout(150);
  const dup = await pf.evaluate(() => ({ n: Store.load().examFolders.filter(x => /วิทย์\s+แยกเรื่อง/.test(x.name)).length, sel: document.getElementById('newFolderSelect').value }));
  check('newFolder: ชื่อซ้ำ (ต่างช่องว่าง) → ไม่สร้างซ้ำ แต่เลือกอันเดิมให้', dup.n === 1 && dup.sel === 'fOld', JSON.stringify(dup));
  const fBefore = await pf.evaluate(() => Store.load().examFolders.length);
  await pf.click('#newFolderAddBtn'); await pf.fill('#newFolderName', '   '); await pf.click('#newFolderOkBtn');
  const fAfter = await pf.evaluate(() => Store.load().examFolders.length);
  check('newFolder: ชื่อว่าง → ไม่สร้าง', fAfter === fBefore, JSON.stringify([fBefore, fAfter]));
  await pf.fill('#newFolderName', 'ร่างค้าง'); await pf.keyboard.press('Escape');
  check('newFolder: Esc → ปิดช่องพิมพ์ ไม่สร้าง', !(await vis('newFolderAddRow')) && (await pf.evaluate(() => Store.load().examFolders.length)) === fBefore);
  await pf.click('#newFolderAddBtn');
  await pf.evaluate(() => { navigate('admin'); navigate('admin_new'); });
  check('newFolder: ออก-เข้าหน้าใหม่ → ช่องพิมพ์ถูกปิดและล้าง', !(await vis('newFolderAddRow')) && (await pf.inputValue('#newFolderName')) === '');
  await cf.close();

  // 7) ข้อสอบเติมตัวเลข: Enter ในช่องตัวเลข → ไปช่องของข้อถัดไป
  const { ctx: c7, page: p7 } = await newSeededPage({ file: ES_FILE, cache: esCache({ examType: 'fillblank-num', numDigits: 3 }), viewport: { width: 1180, height: 820 } });
  await stubPdf(p7);
  await openEditor(p7);
  const n1 = p7.locator('#editorTbody tr').nth(0).locator('input[data-field="correctNum"]');
  await n1.click(); await p7.keyboard.type('125'); await p7.keyboard.press('Enter');
  const fn = await p7.evaluate(() => ({ focusRow: [...document.querySelectorAll('#editorTbody tr')].findIndex(t => t.contains(document.activeElement)), sel: [...document.querySelectorAll('#editorTbody tr')].findIndex(t => t.classList.contains('rowActive')), dirty: window._editorDirty }));
  check('editorSplit: เติมตัวเลข พิมพ์ 125 แล้ว Enter → โฟกัสช่องข้อ 2 + ติดธงยังไม่บันทึก', fn.focusRow === 1 && fn.sel === 1 && fn.dirty, JSON.stringify(fn));
  await c7.close();

  // 8) หน้าสร้างข้อสอบแบบสั้น + ปุ่มสร้างในหน้ารายการ
  const { ctx: c8, page: p8 } = await newSeededPage({ file: ES_FILE, cache: baseCache({ examFolders: [{ id: 'fM', subject: 'คณิตศาสตร์', name: 'ชุดกลาง', order: 1 }] }), viewport: { width: 1180, height: 820 } });
  await stubPdf(p8);
  await p8.evaluate(() => navigate('admin_exams'));
  await p8.click('#adminExamsNewBtn');
  await p8.waitForTimeout(200);
  const f0 = await p8.evaluate(() => ({ p: window._currentPage, pdf: document.getElementById('newPdfUrl').value, adv: document.getElementById('newAdvanced').open, folder: getComputedStyle(document.getElementById('newFolderWrap')).display, topics: getComputedStyle(document.getElementById('newTopicsWrap')).display, min: document.getElementById('newMinutes').value }));
  check('editorSplit: หน้ารายการมีปุ่ม "+ สร้างชุดใหม่" → เปิดหน้าสร้าง', f0.p === 'admin_new', JSON.stringify(f0));
  check('editorSplit: หน้าสร้าง ไม่มีค่าตัวอย่าง PDF, ตั้งค่าเพิ่มเติมพับไว้ (ค่าเริ่มต้น 45 นาที), ช่องโฟลเดอร์/เนื้อหาซ่อนจนเลือกวิชา', f0.pdf === '' && f0.adv === false && f0.folder === 'none' && f0.topics === 'none' && f0.min === '45', JSON.stringify(f0));
  await p8.fill('#newTitle', 'ชุดค้าง'); await p8.selectOption('#newSubjectSelect', 'คณิตศาสตร์'); await p8.fill('#newQCount', '7');
  await p8.evaluate(() => { window._newExcelData = [{ no: 1, page: 1, correct: 'B' }]; });
  const folderShown = await p8.evaluate(() => getComputedStyle(document.getElementById('newFolderWrap')).display);
  check('editorSplit: เลือกวิชาที่มีโฟลเดอร์ → ช่องโฟลเดอร์โผล่', folderShown !== 'none', folderShown);
  await p8.evaluate(() => { navigate('admin'); navigate('admin_new'); });
  const f1 = await p8.evaluate(() => ({ t: document.getElementById('newTitle').value, s: document.getElementById('newSubjectSelect').value, n: document.getElementById('newQCount').value, x: window._newExcelData }));
  check('editorSplit: ออกแล้วกลับเข้าหน้าสร้าง → ฟอร์ม + ข้อมูล Excel ที่อ่านค้างไว้ถูกล้าง', f1.t === '' && f1.s === '' && f1.n === '50' && f1.x === null, JSON.stringify(f1));
  await p8.fill('#newTitle', 'ชุดใหม่สั้น'); await p8.selectOption('#newSubjectSelect', 'คณิตศาสตร์'); await p8.fill('#newQCount', '6');
  await p8.click('#newCreateBtn');
  await p8.waitForTimeout(800);
  const f2 = await p8.evaluate(() => { const e = Store.load().exams.find(x => x.title === 'ชุดใหม่สั้น'); return { p: window._currentPage, n: e && Store.load().questions[e.id].length, pdf: e && e.pdfUrl, dur: e && e.durationSeconds, pub: e && e.published, diff: e && e.difficulty, split: getComputedStyle(document.getElementById('editorSplit')).display }; });
  check('editorSplit: สร้าง → ได้ข้อสอบตามค่าเริ่มต้น (45 นาที/เผยแพร่/พัฒนา, ไม่มี PDF) แล้วเข้าหน้ากรอกเฉลยแบบแบ่งจอ', f2.p === 'admin_editor' && f2.n === 6 && f2.pdf === '' && f2.dur === 2700 && f2.pub === true && f2.diff === 'develop' && f2.split === 'grid', JSON.stringify(f2));
  await c8.close();
}

// ─────────────────────────────────────────────────────────────────
// Section: mobileA (v48.74p) — หน้ามือถือแบบ A: กรอกเฉลยเป็นการ์ด + แถบล่าง "ดูโจทย์" + แผ่น PDF จากด้านล่าง
// (แผ่น/แถบล่าง/หัวพับตั้งค่า ใช้ทุกจอที่ไม่แบ่งจอ ≤900px; การ์ดเฉพาะ ≤600px) + หน้าสร้างข้อสอบไม่ล้นจอ/การ์ด 3 ขั้น
// ขึ้น production แล้ว (v48.61) — stub PdfViewer.create เหมือน editorSplit
// ─────────────────────────────────────────────────────────────────
currentSection = 'mobileA';
{
  const MA_FILE = 'index.html';
  const L = ['A', 'B', 'C', 'D'];
  const maQs = (n = 20) => Array.from({ length: n }, (_, i) => ({
    id: 'q' + (i + 1), no: i + 1, number: i + 1, page: Math.ceil((i + 1) / 5), correct: i < 4 ? L[i] : '',
    choices: { A: '', B: '', C: '', D: '' }, ...(i === 7 ? { optCount: 5 } : {}),
  }));
  const maCache = (examExtra = {}) => baseCache({
    exams: [mkExam('ma1', 'ชุดมือถือ', 'คณิตศาสตร์', { questionCount: 20, pdfUrl: './q.pdf', answerPdfUrl: './a.pdf', ...examExtra })],
    questions: { ma1: maQs() },
    examFolders: [{ id: 'fM', subject: 'คณิตศาสตร์', name: 'ชุดกลาง', order: 1 }],
  });
  const stubPdf = (page) => page.evaluate(() => {
    window.__pdf = [];
    PdfViewer.create = (id) => ({
      loadUrl: async (u, p) => { window.__pdf.push(['load', id, u, p]); },
      setPage: (p) => { window.__pdf.push(['page', id, p]); },
      destroy: () => { window.__pdf.push(['destroy', id]); },
    });
  });
  const open = async (page) => { await page.evaluate(() => navigate('admin_editor', { id: 'ma1' })); await page.waitForTimeout(400); };
  const selIdx = (page) => page.evaluate(() => [...document.querySelectorAll('#editorTbody tr')].findIndex(t => t.classList.contains('rowActive')));
  const loads = (page, id) => page.evaluate((id) => window.__pdf.filter(c => c[0] === 'load' && c[1] === id).length, id);
  const lastPage = (page) => page.evaluate(() => { const p = window.__pdf.filter(c => c[0] === 'page' && c[1] === 'editorPdfViewer'); return p.length ? p[p.length - 1][2] : null; });

  // 1) มือถือ 390px: ตั้งค่าพับ → รายการอยู่ในจอแรก, การ์ด, เลขข้อดำเมื่อมีเฉลย
  const { ctx, page } = await newSeededPage({ file: MA_FILE, cache: maCache(), viewport: { width: 390, height: 844 } });
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await stubPdf(page);
  await open(page);
  const lay = await page.evaluate(() => {
    const tr = document.querySelector('#editorTbody tr'), tr5 = document.querySelectorAll('#editorTbody tr')[4];
    const btns = [...tr.querySelectorAll('.correctBtn,.optToggle')].map(b => b.getBoundingClientRect());
    const no = (r) => getComputedStyle(r.querySelector('td.cNo')).backgroundColor;
    return {
      head: getComputedStyle(document.getElementById('editorSetHead')).display,
      collapsed: document.getElementById('editorSetCard').classList.contains('collapsed'),
      firstTop: Math.round(tr.getBoundingClientRect().top), th: getComputedStyle(document.querySelector('#page-admin_editor .tableBox thead th')).display,
      grid: getComputedStyle(tr).display, nBtn: btns.length, sameRow: new Set(btns.map(r => Math.round(r.top))).size, minH: Math.round(Math.min(...btns.map(r => r.height))),
      noDone: no(tr), noEmpty: no(tr5), bar: getComputedStyle(document.getElementById('editorBottomBar')).display,
      where: document.getElementById('editorWhereNo').textContent, titleM: document.getElementById('editorTitleM').textContent,
      ov: document.documentElement.scrollWidth - innerWidth, loadsBefore: window.__pdf.filter(c => c[0] === 'load').length,
    };
  });
  check('mobileA: 390px ตั้งค่าพับไว้ (มี PDF) → แถวข้อแรกอยู่ในจอแรก (เดิมต้องเลื่อน ~970px)', lay.head !== 'none' && lay.collapsed && lay.firstTop < 400, JSON.stringify(lay));
  check('mobileA: 390px แถวข้อเป็นการ์ด (grid) หัวตารางซ่อน, ปุ่มคำตอบ 5 ช่องแถวเดียว ≥38px, ไม่ล้นแนวนอน', lay.grid === 'grid' && lay.th === 'none' && lay.nBtn === 5 && lay.sameRow === 1 && lay.minH >= 38 && lay.ov <= 0, JSON.stringify(lay));
  check('mobileA: เลขข้อเป็นวงกลมดำเมื่อมีเฉลย / ไม่ดำเมื่อยังว่าง', lay.noDone === 'rgb(17, 24, 39)' && lay.noEmpty !== lay.noDone, JSON.stringify([lay.noDone, lay.noEmpty]));
  check('mobileA: หัวแบบย่อแสดงชื่อชุด + แถบล่าง "ข้อ 1" + ยังไม่โหลด PDF จนกว่าจะกดดูโจทย์', lay.titleM === 'ชุดมือถือ' && lay.bar === 'flex' && lay.where === 'ข้อ 1' && lay.loadsBefore === 0, JSON.stringify(lay));

  const guard = await page.evaluate(() => {
    const t = document.getElementById('toast'), b = document.getElementById('offlineBanner'), h = document.querySelector('#page-admin_editor .editorHead');
    return { toastPE: t ? getComputedStyle(t).pointerEvents : 'none', banner: !!(b && getComputedStyle(b).display !== 'none'), bannerBottom: b ? Math.round(b.getBoundingClientRect().bottom) : 0, headTop: Math.round(h.getBoundingClientRect().top), saveTop: Math.round(document.getElementById('editorSave').getBoundingClientRect().top) };
  });
  check('mobileA: toast ที่จางหายไม่รับการแตะ (เคยบังปุ่ม "ดูโจทย์" มุมขวาล่าง)', guard.toastPE === 'none', JSON.stringify(guard));
  check('mobileA: แถบ Offline ไม่ทับหัว/ปุ่มบันทึก (หัวเลื่อนลงใต้แถบ)', !guard.banner || (guard.headTop >= guard.bannerBottom - 1 && guard.saveTop >= guard.bannerBottom), JSON.stringify(guard));

  // 2) แตะคำตอบในรายการ → ไฮไลต์ไปข้อถัดไป + ติดธง + แถบล่างตาม
  await page.locator('#editorTbody tr').nth(4).locator('.correctBtn[data-val="C"]').click();
  await page.waitForTimeout(150);
  const tap = await page.evaluate(() => ({ dirty: window._editorDirty, where: document.getElementById('editorWhereNo').textContent, sub: document.getElementById('editorWhereSub').textContent, prog: document.getElementById('editorProgFill').style.width }));
  check('mobileA: แตะ ค ที่ข้อ 5 → ไฮไลต์ข้อ 6 + ยังไม่บันทึก + แถบล่าง "ข้อ 6 · หน้า 2" + แถบความคืบหน้า 25%', (await selIdx(page)) === 5 && tap.dirty && tap.where === 'ข้อ 6' && tap.sub === 'หน้า 2' && tap.prog === '25%', JSON.stringify([await selIdx(page), tap]));

  // 3) แผ่นดูโจทย์: เปิด → โหลด PDF + เลื่อนไปหน้าของข้อ, ตอบในแผ่น → ตารางได้ค่า + ไปข้อถัดไป + PDF ตาม
  await page.click('#editorOpenPdfBtn');
  await page.waitForTimeout(150);
  const sh = await page.evaluate(() => {
    const w = document.querySelector('.editorPdfWrap').getBoundingClientRect();
    return { open: document.getElementById('editorSplit').classList.contains('pdfOpen'), pos: getComputedStyle(document.querySelector('.editorPdfWrap')).position, h: Math.round(w.height), btns: [...document.querySelectorAll('#editorSheetAns .esaBtns button')].map(b => b.textContent), lock: getComputedStyle(document.getElementById('page-admin_editor')).overflowY };
  });
  check('mobileA: กด "ดูโจทย์" → แผ่นเลื่อนขึ้น (fixed สูง >60% จอ) ล็อกการเลื่อนหน้า + ปุ่ม ก–ง ของข้อปัจจุบัน', sh.open && sh.pos === 'fixed' && sh.h > 500 && sh.lock === 'hidden' && JSON.stringify(sh.btns) === JSON.stringify(['ก', 'ข', 'ค', 'ง']), JSON.stringify(sh));
  const firstLoad = await page.evaluate(() => window.__pdf.find(c => c[0] === 'load' && c[1] === 'editorPdfViewer'));
  check('mobileA: เปิดแผ่นแล้วค่อยโหลด PDF โจทย์ (1 ครั้ง) โดยเปิดที่หน้า 2 ของข้อ 6', (await loads(page, 'editorPdfViewer')) === 1 && firstLoad && firstLoad[3] === 2, JSON.stringify(firstLoad));
  await page.locator('#editorSheetAns .esaBtns button').nth(1).click();
  await page.waitForTimeout(100);
  const sa = await page.evaluate(() => ({ q6: (document.querySelectorAll('#editorTbody tr')[5].querySelector('.correctBtn.selected') || {}).dataset?.val, nav: document.querySelector('#editorSheetAns .esaNav b').textContent }));
  check('mobileA: กด ข ในแผ่น → ข้อ 6 ในรายการได้ ข + แผ่นไปข้อ 7', sa.q6 === 'B' && sa.nav === 'ข้อ 7' && (await selIdx(page)) === 6, JSON.stringify(sa));
  await page.click('#editorSheetAns [data-esa="next"]');
  const five = await page.evaluate(() => [...document.querySelectorAll('#editorSheetAns .esaBtns button')].map(b => b.textContent));
  check('mobileA: › ไปข้อ 8 (มีตัวเลือก จ) → แผ่นแสดง ก ข ค ง จ', JSON.stringify(five) === JSON.stringify(['ก', 'ข', 'ค', 'ง', 'จ']), JSON.stringify(five));
  await page.click('#editorSheetAns [data-esa="next"]'); await page.click('#editorSheetAns [data-esa="next"]'); await page.click('#editorSheetAns [data-esa="next"]');
  check('mobileA: เลื่อนข้อในแผ่นข้ามหน้า (ข้อ 11) → PDF เลื่อนไปหน้า 3', (await lastPage(page)) === 3, String(await lastPage(page)));
  await page.click('#editorTabAnswer');
  check('mobileA: แท็บเฉลยในแผ่น → โหลด PDF เฉลย', (await loads(page, 'editorAnswerPdfViewer')) === 1, String(await loads(page, 'editorAnswerPdfViewer')));
  await page.click('#editorTabQuestion');
  await page.click('#editorSheetScrim', { position: { x: 20, y: 40 } });
  const closed = await page.evaluate(() => ({ open: document.getElementById('editorSplit').classList.contains('pdfOpen'), lock: getComputedStyle(document.getElementById('page-admin_editor')).overflowY }));
  check('mobileA: แตะฉากหลัง → ปิดแผ่น + ปลดล็อกการเลื่อน', !closed.open && closed.lock !== 'hidden', JSON.stringify(closed));
  await page.click('#editorOpenPdfBtn');
  await page.keyboard.press('Escape');
  check('mobileA: เปิดซ้ำไม่โหลด PDF ใหม่ + Esc ปิดแผ่น', (await loads(page, 'editorPdfViewer')) === 1 && !(await page.evaluate(() => document.getElementById('editorSplit').classList.contains('pdfOpen'))));
  await page.click('#editorSave');
  const saved = await page.evaluate(() => { const q = Store.load().questions.ma1; return [q[4].correct, q[5].correct, Object.keys(q[5]).sort().join(',')]; });
  check('mobileA: กดบันทึก → store ได้ค่าจากรายการ+แผ่น (ข้อ 5=C, ข้อ 6=B) รูปแบบข้อมูลเดิม', saved[0] === 'C' && saved[1] === 'B' && saved[2] === 'choices,correct,id,no,number,page', JSON.stringify(saved));
  page.removeAllListeners('dialog'); page.on('dialog', d => d.accept());
  await page.click('#editorOpenPdfBtn');
  await page.evaluate(() => navigate('admin_exams'));
  const left = await page.evaluate(() => ({ p: window._currentPage, open: document.getElementById('editorSplit').classList.contains('pdfOpen'), sheetCls: document.getElementById('page-admin_editor').classList.contains('sheetOpen') }));
  check('mobileA: ออกจากหน้าขณะแผ่นเปิด → แผ่นถูกปิด/เก็บกวาด', left.p === 'admin_exams' && !left.open && !left.sheetCls, JSON.stringify(left));
  check('mobileA: ไม่มี error ในหน้า', errs.length === 0, JSON.stringify(errs));
  await ctx.close();

  // 4) ไม่มี PDF → ปุ่ม "ยังไม่มี PDF" กดแล้วกางตั้งค่า ไม่เปิดแผ่น; ข้อสอบเติมตัวเลขในแผ่น
  const { ctx: c4, page: p4 } = await newSeededPage({ file: MA_FILE, cache: maCache({ pdfUrl: '', answerPdfUrl: '' }), viewport: { width: 390, height: 844 } });
  await stubPdf(p4); await open(p4);
  const lbl = await p4.evaluate(() => document.getElementById('editorOpenPdfLbl').textContent);
  await p4.click('#editorOpenPdfBtn');
  const np = await p4.evaluate(() => ({ open: document.getElementById('editorSplit').classList.contains('pdfOpen'), set: !document.getElementById('editorSetCard').classList.contains('collapsed'), calls: window.__pdf.length }));
  check('mobileA: ไม่มี PDF → ปุ่ม "ยังไม่มี PDF" กดแล้วไม่เปิดแผ่น แต่กางตั้งค่าให้ใส่ PDF', lbl === 'ยังไม่มี PDF' && !np.open && np.set && np.calls === 0, JSON.stringify([lbl, np]));
  await c4.close();
  const { ctx: c5, page: p5 } = await newSeededPage({ file: MA_FILE, cache: maCache({ examType: 'fillblank-num', numDigits: 3 }), viewport: { width: 390, height: 844 } });
  await stubPdf(p5); await open(p5);
  await p5.click('#editorOpenPdfBtn');
  await p5.fill('#editorSheetAns .esaNum input', '125');
  await p5.click('#editorSheetAns [data-esa="numNext"]');
  const fn = await p5.evaluate(() => ({ v: document.querySelector('#editorTbody tr input[data-field="correctNum"]').value, nav: document.querySelector('#editorSheetAns .esaNav b').textContent, dirty: window._editorDirty }));
  check('mobileA: เติมตัวเลขในแผ่น: พิมพ์ 125 + ถัดไป → ข้อ 1 ได้ 125 แล้วไปข้อ 2', fn.v === '125' && fn.nav === 'ข้อ 2' && fn.dirty, JSON.stringify(fn));
  await c5.close();

  // 5) iPad แนวตั้ง 820px: มีหัวพับ/แถบล่าง/แผ่น แต่ตารางแบบเดิม (คอลัมน์ Tag เห็น) ; 1180px: ไม่มีแถบล่าง (แบ่งจอเดิม)
  const { ctx: c6, page: p6 } = await newSeededPage({ file: MA_FILE, cache: maCache(), viewport: { width: 820, height: 1180 } });
  await stubPdf(p6); await open(p6);
  const ip = await p6.evaluate(() => ({ bar: getComputedStyle(document.getElementById('editorBottomBar')).display, tr: getComputedStyle(document.querySelector('#editorTbody tr')).display, tag: getComputedStyle(document.querySelectorAll('#page-admin_editor .tableBox thead th')[5]).display, sticky: getComputedStyle(document.querySelector('#page-admin_editor .editorHead')).position }));
  await p6.click('#editorOpenPdfBtn');
  const ipOpen = await p6.evaluate(() => getComputedStyle(document.querySelector('.editorPdfWrap')).position);
  check('mobileA: 820px มีแถบล่าง + หัวติดบน + แผ่นดูโจทย์ แต่ตารางแบบเดิม (คอลัมน์ Tag ยังเห็น)', ip.bar === 'flex' && ip.tr === 'table-row' && ip.tag !== 'none' && ip.sticky === 'sticky' && ipOpen === 'fixed', JSON.stringify([ip, ipOpen]));
  await c6.close();
  const { ctx: c7, page: p7 } = await newSeededPage({ file: MA_FILE, cache: maCache(), viewport: { width: 1180, height: 820 } });
  await stubPdf(p7); await open(p7);
  const dk = await p7.evaluate(() => ({ bar: getComputedStyle(document.getElementById('editorBottomBar')).display, sheetAns: getComputedStyle(document.getElementById('editorSheetAns')).display, pos: getComputedStyle(document.querySelector('.editorPdfWrap')).position, loads: window.__pdf.filter(c => c[0] === 'load').length }));
  check('mobileA: 1180px แบ่งจอเหมือนเดิม — ไม่มีแถบล่าง/แถวตอบในแผ่น, PDF โหลดทันทีฝั่งซ้าย', dk.bar === 'none' && dk.sheetAns === 'none' && dk.pos !== 'fixed' && dk.loads === 1, JSON.stringify(dk));
  await c7.close();

  // 6) หน้าสร้างข้อสอบบนมือถือ
  const { ctx: c8, page: p8 } = await newSeededPage({ file: MA_FILE, cache: baseCache({ examFolders: [{ id: 'fM', subject: 'คณิตศาสตร์', name: 'ชุดกลาง', order: 1 }] }), viewport: { width: 390, height: 844 } });
  const nErrs = []; p8.on('pageerror', e => nErrs.push(e.message));
  await p8.evaluate(() => navigate('admin_new'));
  await p8.waitForTimeout(200);
  const nf = await p8.evaluate(() => ({ ov: document.getElementById('page-admin_new').scrollWidth - innerWidth, steps: document.querySelectorAll('#page-admin_new .newStep').length, chips: document.querySelectorAll('#newSubjChips button').length, sel: getComputedStyle(document.getElementById('newSubjectSelect')).display, cta: Math.round(document.getElementById('newCreateBtn').getBoundingClientRect().bottom) }));
  check('mobileA: หน้าสร้าง 390px ไม่ล้นจอ (เดิมล้นขวา), การ์ด 3 ขั้น, ชิปวิชาแทน dropdown, ปุ่มสร้างอยู่ในจอเสมอ', nf.ov <= 0 && nf.steps === 3 && nf.chips === 7 && nf.sel === 'none' && nf.cta <= 844, JSON.stringify(nf));
  await p8.click('#newSubjChips button[data-val="คณิตศาสตร์"]');
  const ch = await p8.evaluate(() => ({ v: document.getElementById('newSubjectSelect').value, pressed: document.querySelector('#newSubjChips button[data-val="คณิตศาสตร์"]').getAttribute('aria-pressed'), folder: getComputedStyle(document.getElementById('newFolderWrap')).display, ov: document.getElementById('page-admin_new').scrollWidth - innerWidth }));
  check('mobileA: แตะชิปวิชา → select ได้ค่า + ชิปติด + ช่องโฟลเดอร์โผล่ (ยังไม่ล้นจอ)', ch.v === 'คณิตศาสตร์' && ch.pressed === 'true' && ch.folder !== 'none' && ch.ov <= 0, JSON.stringify(ch));
  // v48.75p: เวลาย้ายมาอยู่แถวเดียวกับจำนวนข้อ (การ์ดขั้น 3) — ไม่ต้องกาง "ตั้งค่าเพิ่มเติม"
  const pair = await p8.evaluate(() => { const q = document.getElementById('newQCount').getBoundingClientRect(), m = document.getElementById('newMinutes').getBoundingClientRect(); return { sameRow: Math.round(q.top) === Math.round(m.top), inStep3: !!document.querySelector('.newStep .newPair #newMinutes'), inAdv: !!document.querySelector('#newAdvanced #newMinutes'), ov: document.getElementById('page-admin_new').scrollWidth - innerWidth }; });
  check('mobileA: "เวลา (นาที)" อยู่ข้างจำนวนข้อในการ์ดขั้น 3 (แถวเดียวกัน ไม่ล้นจอ) และไม่อยู่ใน "ตั้งค่าเพิ่มเติม" แล้ว', pair.sameRow && pair.inStep3 && !pair.inAdv && pair.ov <= 0, JSON.stringify(pair));
  await p8.click('[data-step-for="newQCount"][data-step="1"]');
  await p8.click('[data-step-for="newMinutes"][data-step="-5"]');
  const st = await p8.evaluate(() => ({ q: document.getElementById('newQCount').value, m: document.getElementById('newMinutes').value, sum: document.getElementById('newAdvancedSummary').textContent }));
  check('mobileA: ปุ่ม − + เปลี่ยนจำนวนข้อ (51) และเวลา (40 นาที) ได้โดยไม่ต้องกางตั้งค่า; สรุปตั้งค่าเหลือระดับ · เผยแพร่', st.q === '51' && st.m === '40' && st.sum === 'ระดับพัฒนา · เผยแพร่', JSON.stringify(st));
  await p8.fill('#newPdfUrl', 'https://drive.google.com/file/d/abc/view');
  const tile = await p8.evaluate(() => ({ cls: document.getElementById('newPdfTile').className, sub: document.querySelector('#newPdfTile .newTileSub').textContent }));
  check('mobileA: ใส่ลิงก์ PDF → กล่อง PDF โจทย์ขึ้นสีเขียว "มีลิงก์แล้ว"', /done/.test(tile.cls) && /มีลิงก์แล้ว/.test(tile.sub), JSON.stringify(tile));
  await p8.fill('#newTitle', 'ชุดสร้างบนมือถือ');
  await p8.click('#newCreateBtn');
  await p8.waitForTimeout(700);
  const made = await p8.evaluate(() => { const e = Store.load().exams.find(x => x.title === 'ชุดสร้างบนมือถือ'); return { p: window._currentPage, n: e && Store.load().questions[e.id].length, d: e && e.durationSeconds, pdf: e && e.pdfUrl, s: e && e.subject }; });
  check('mobileA: สร้างจากมือถือ → ได้ข้อสอบตามค่าที่กรอก (51 ข้อ/40 นาที/ลิงก์ PDF/วิชา) แล้วเข้าหน้ากรอกเฉลย', made.p === 'admin_editor' && made.n === 51 && made.d === 2400 && /drive\.google/.test(made.pdf) && made.s === 'คณิตศาสตร์', JSON.stringify(made));
  await p8.evaluate(() => navigate('admin_new'));
  const rs = await p8.evaluate(() => ({ pressed: [...document.querySelectorAll('#newSubjChips button')].filter(b => b.getAttribute('aria-pressed') === 'true').length, tile: document.getElementById('newPdfTile').className }));
  check('mobileA: กลับเข้าหน้าสร้าง → ชิปวิชา/กล่อง PDF รีเซ็ต', rs.pressed === 0 && !/done/.test(rs.tile), JSON.stringify(rs));
  check('mobileA: หน้าสร้างไม่มี error', nErrs.length === 0, JSON.stringify(nErrs));
  await c8.close();
}

// ─────────────────────────────────────────────────────────────────
// Section: summaryShot (v48.76p → production v48.62) — ปุ่ม "📸 บันทึกรูปสรุป" บนการ์ดผลสอบ (หน้าผลการฝึกซ้อม) → รูปสรุปผลสอบส่งให้ AI
// ≤20 ข้อ = 1 รูป, >20 ข้อ = 2 รูป (สรุป+ข้อที่ผิด / ทุกข้อ 3 คอลัมน์); Anxiety เฉพาะบัญชีครู; ชื่อไฟล์ ASCII
// html2canvas โหลดจาก CDN ไม่ได้ใน sandbox → ใส่ตัวแทนที่คืน canvas ตามขนาดจริง (ตัว lib จริงตรวจด้วยภาพแยกต่างหาก)
// ─────────────────────────────────────────────────────────────────
currentSection = 'summaryShot';
{
  const SS_FILE = 'index.html';
  const seedExam = (N, wrongNos, extra = {}) => {
    const qs = [], pq = [], ans = {};
    for (let i = 1; i <= N; i++) {
      const c = String(100 + i), w = wrongNos.includes(i) ? String(900 + i) : null;
      qs.push({ id: 'q' + i, no: i, number: i, page: Math.ceil(i / 5), correct: c, ...(extra.freeNo === i ? { isFree: true } : {}) });
      ans['q' + i] = w || c;
      pq.push({ qid: 'q' + i, no: i, page: Math.ceil(i / 5), chosen: w || c, correct: c, isCorrect: !w, elapsedMs: (i * 7 + 3) * 1000, visited: true, changes: i === 2 ? 1 : 0, unsure: (extra.unsureNos || []).includes(i), ...(extra.freeNo === i ? { isFree: true } : {}), ...(extra.skipNos && extra.skipNos.includes(i) ? { counted: false, chosen: null, isCorrect: false } : {}) });
    }
    const att = { id: 'att' + N, examId: 'e' + N, examTitle: 'ชุดทดสอบ ' + N, examSubject: 'คณิตศาสตร์', examType: 'fillblank-num', takerName: 'ณนนท์', startedAt: '2026-10-27T11:46:00.000Z', submittedAt: '2026-10-27T12:21:55.000Z', usedSeconds: 2132, score: N - wrongNos.length, total: N, answers: ans, perQuestion: pq, mood: 'ok', feeling: 'hard', prediction: Math.max(0, N - 2), difficulty: 'develop', ...(extra.att || {}) };
    return { exam: { id: 'e' + N, title: 'ชุดทดสอบ ' + N, subject: 'คณิตศาสตร์', questionCount: N, published: true, order: 1, durationSeconds: 2700, examType: 'fillblank-num', numDigits: 4 }, qs, att };
  };
  const mkCache = (list) => baseCache({
    exams: list.map(x => x.exam), questions: Object.fromEntries(list.map(x => [x.exam.id, x.qs])),
    attempts: list.map(x => x.att), members: [{ pin: '1111', name: 'ณนนท์' }],
  });
  const stubH2c = (page, fail) => page.evaluate((fail) => {
    window.__h2c = [];
    window.html2canvas = async (el, opts) => {
      if (fail) throw new Error('boom');
      const h = el.getBoundingClientRect().height;
      const c = document.createElement('canvas'); c.width = Math.round(720 * opts.scale); c.height = Math.round(h * opts.scale);
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      window.__h2c.push({ h, scale: opts.scale, w: el.getBoundingClientRect().width, text: el.textContent, qc: el.querySelectorAll('.shQc').length, qcFree: el.querySelectorAll('.shQc.f').length, qcSkip: el.querySelectorAll('.shQc.s').length, qcWrong: el.querySelectorAll('.shQc.r').length, wc: el.querySelectorAll('.shWc').length }); return c;
    };
  }, !!fail);
  const openStats = async (page) => { await page.evaluate(() => navigate('stats')); await page.waitForTimeout(500); };

  // 1) 10 ข้อ → ปุ่มบนการ์ด, 1 รูป, ข้อมูลครบตามภาพหน้าทบทวน
  const e10 = seedExam(10, [1, 5]);
  const { ctx, page } = await newSeededPage({ file: SS_FILE, cache: mkCache([e10]), viewport: { width: 390, height: 844 } });
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await stubH2c(page); await openStats(page);
  const btnTxt = await page.evaluate(() => [...document.querySelectorAll('#statsRows .attempt-card [data-shot]')].map(b => b.textContent.trim()));
  check('summaryShot: การ์ดผลสอบในหน้าผลการฝึกซ้อมมีปุ่ม "📸 บันทึกรูปสรุป" (ข้างปุ่มดูเฉลย)', btnTxt.length === 1 && btnTxt[0] === '📸 บันทึกรูปสรุป', JSON.stringify(btnTxt));
  await page.click('#statsRows [data-shot]');
  await page.waitForSelector('#shotModal .shotItem img');
  const m10 = await page.evaluate(() => ({ n: document.querySelectorAll('#shotModal .shotItem').length, calls: window.__h2c.length, w: window.__h2c[0].w, scale: window.__h2c[0].scale, txt: window.__h2c[0].text.replace(/\s+/g, ' '), host: document.querySelectorAll('.shHost').length, btn: document.querySelector('#statsRows [data-shot]').textContent.trim(), dis: document.querySelector('#statsRows [data-shot]').disabled, shown: getComputedStyle(document.getElementById('shotModal')).display, share: document.getElementById('shotShareBtn').textContent, imgs: [...document.querySelectorAll('#shotModal img')].map(i => i.src.startsWith('blob:')) }));
  check('summaryShot: 10 ข้อ → 1 รูป กว้าง 720px (scale 2), หน้าต่างตรวจรูปเปิด, ปุ่มกลับมาใช้ได้, ไม่เหลือตัวสร้างรูปค้างในหน้า', m10.n === 1 && m10.calls === 1 && m10.w === 720 && m10.scale === 2 && m10.shown === 'flex' && m10.btn === '📸 บันทึกรูปสรุป' && !m10.dis && m10.host === 0 && m10.imgs.every(Boolean), JSON.stringify(m10));
  const need = ['คะแนน 8/10', 'ถูก 8/10 (80%) • ผิด 2 ข้อ', 'ผิดข้อ: 1, 5', 'วิชา: คณิตศาสตร์', 'ผู้ทำ: ณนนท์', 'ก่อนสอบ', 'หลังสอบ', 'Calibration', 'ทายไว้ 8/10 ข้อ', 'Anxiety Markers', 'Panic Changes', 'ข้อที่ผิดบ่อย TOP 5', 'ข้อ 1', 'ข้อ 5', '901', '101', 'ถูก', 'ผิด', '⏱ 00:10', 'กำหนด 45:00', 'คำอธิบาย'];
  const miss = need.filter(t => !m10.txt.includes(t));
  check('summaryShot: รูปมีข้อมูลครบ (คะแนน/ผิดข้อ/อารมณ์/Calibration/Anxiety/TOP 5/รายข้อ เลือก→เฉลย + เวลาต่อข้อ/เวลารวม/คำอธิบาย)', miss.length === 0, JSON.stringify(miss));
  check('summaryShot: ปุ่มหลักเป็นดาวน์โหลด/แชร์ตามที่เบราว์เซอร์รองรับ (1 รูป) + มีปุ่มคัดลอก/ดาวน์โหลดใต้รูป', /รูป/.test(m10.share) && (await page.evaluate(() => document.querySelectorAll('#shotModal [data-dl]').length)) === 1, m10.share);
  // ดาวน์โหลด → ชื่อไฟล์ ASCII
  const dl = page.waitForEvent('download', { timeout: 6000 }).catch(() => null);
  await page.click('#shotModal [data-dl="0"]');
  const d = await dl;
  check('summaryShot: ดาวน์โหลดได้ ชื่อไฟล์เป็น ASCII (exam-summary_วันที่_เวลา.png)', d && /^exam-summary_2026-10-27_\d{4}\.png$/.test(d.suggestedFilename()), d ? d.suggestedFilename() : 'no download');
  await page.keyboard.press('Escape'); await page.waitForTimeout(100);
  const closed = await page.evaluate(() => ({ d: getComputedStyle(document.getElementById('shotModal')).display, body: document.getElementById('shotModalBody').innerHTML }));
  check('summaryShot: Esc ปิดหน้าต่าง + ล้างรูป (คืนหน่วยความจำ)', closed.d === 'none' && closed.body === '', JSON.stringify(closed));

  // 2) ตัวสรุป (pure): ขอบเขต 20/21 ข้อ, ไม่มีข้อผิด, ข้อฟรี/ข้าม/ไม่แน่ใจ, weighted
  const sp = await page.evaluate(() => {
    const s = Store.load(); const att = s.attempts[0];
    const mk = (n) => { const a = JSON.parse(JSON.stringify(att)); a.perQuestion = Array.from({ length: n }, (_, i) => ({ qid: 'q' + (i + 1), no: i + 1, page: 1, chosen: '1', correct: '1', isCorrect: true })); const ss = JSON.parse(JSON.stringify(s)); ss.questions[a.examId] = Array.from({ length: n }, (_, i) => ({ id: 'q' + (i + 1), no: i + 1, page: 1, correct: '1' })); a.answers = {}; a.score = n; a.total = n; return renderSummaryPages(buildAttemptSummary(a, ss)); };
    return { p20: mk(20).length, p21: mk(21).length, p21txt: mk(21)[0].replace(/<[^>]+>/g, ' ').includes('ไม่มีข้อที่ผิด') };
  });
  check('summaryShot: 20 ข้อ = 1 รูป, 21 ข้อ = 2 รูป (ไม่มีข้อผิด → "ไม่มีข้อที่ผิด")', sp.p20 === 1 && sp.p21 === 2 && sp.p21txt, JSON.stringify(sp));

  // 3) 50 ข้อ → 2 รูป (ข้อฟรี/ไม่แน่ใจ/ข้าม) + แชร์รวมทุกรูป
  const e50 = seedExam(50, [3, 8, 12, 17], { freeNo: 25, unsureNos: [8, 19], skipNos: [30], att: { halfMode: true, halfQuota: 49 } });
  const { ctx: c2, page: p2 } = await newSeededPage({ file: SS_FILE, cache: mkCache([e50]), viewport: { width: 390, height: 844 } });
  await stubH2c(p2); await openStats(p2);
  // หน้าสถิติจัดคนละครึ่งไว้แท็บ "คนละครึ่ง" — คลิกแท็บก่อน
  await p2.evaluate(() => { const t = document.querySelector('#statsTabBar [data-tab="half"]'); if (t) t.click(); });
  await p2.waitForTimeout(300);
  await p2.click('#statsRows [data-shot]');
  await p2.waitForSelector('#shotModal .shotItem img');
  const m50 = await p2.evaluate(() => ({ n: document.querySelectorAll('#shotModal .shotItem').length, t1: window.__h2c[0].text.replace(/\s+/g, ' '), t2: window.__h2c[1].text.replace(/\s+/g, ' '), h: window.__h2c.map(x => Math.round(x.h)), q2: window.__h2c[1].qc, free: window.__h2c[1].qcFree, skip: window.__h2c[1].qcSkip, wrong2: window.__h2c[1].qcWrong, wc1: window.__h2c[0].wc, cap: [...document.querySelectorAll('#shotModal figcaption')].map(f => f.textContent), share: document.getElementById('shotShareBtn').textContent, dl: document.querySelectorAll('#shotModal [data-dl]').length }));
  check('summaryShot: 50 ข้อ → 2 รูป (ภาพ 1/2 สรุป+ข้อที่ผิด / ภาพ 2/2 ทุกข้อ) ป้ายกำกับและปุ่มแชร์รวมทุกรูป', m50.n === 2 && JSON.stringify(m50.cap) === JSON.stringify(['ภาพ 1/2', 'ภาพ 2/2']) && /2 รูป/.test(m50.share) && m50.dl === 2 && /ภาพ 1\/2/.test(m50.t1) && /ภาพ 2\/2/.test(m50.t2), JSON.stringify(m50));
  check('summaryShot: รูป 1 มี "ข้อที่ผิด (4 ข้อ)" + 🤔 ไม่แน่ใจ + ชี้ไปภาพ 2; รูป 2 มีครบ 50 ข้อ, ข้อฟรี, ข้อข้าม, ความสูงแต่ละรูปไม่เกิน ~4,000px', /ข้อที่ผิด \(4 ข้อ\)/.test(m50.t1) && /🤔/.test(m50.t1) && /ดูในภาพที่ 2/.test(m50.t1) && m50.q2 === 50 && m50.free === 1 && m50.skip === 1 && m50.wrong2 === 4 && m50.wc1 === 4 && m50.h.every(h => h < 4000), JSON.stringify(m50));
  await c2.close();

  // 4) นักเรียนไม่เห็น Anxiety; เปิดแอปออฟไลน์/โหลด lib ไม่ได้ → toast + ปุ่มกลับมา ไม่มี error
  const { ctx: c3, page: p3 } = await newSeededPage({ file: SS_FILE, role: 'student', name: 'ณนนท์', cache: mkCache([e10]), viewport: { width: 390, height: 844 } });
  await stubH2c(p3); await openStats(p3);
  await p3.click('#statsRows [data-shot]'); await p3.waitForSelector('#shotModal .shotItem img');
  const stu = await p3.evaluate(() => window.__h2c[0].text);
  check('summaryShot: บัญชีนักเรียนไม่เห็น Anxiety Markers ในรูป (เหมือนหน้าทบทวน) แต่ Calibration ยังอยู่', !/Anxiety/.test(stu) && /Calibration/.test(stu), '');
  await c3.close();
  const { ctx: c4, page: p4 } = await newSeededPage({ file: SS_FILE, cache: mkCache([e10]), viewport: { width: 390, height: 844 } });
  const e4 = []; p4.on('pageerror', e => e4.push(e.message));
  await stubH2c(p4, true); await openStats(p4);
  await p4.click('#statsRows [data-shot]'); await p4.waitForTimeout(400);
  const fail = await p4.evaluate(() => ({ toast: document.getElementById('toast').textContent, btn: document.querySelector('#statsRows [data-shot]').textContent.trim(), dis: document.querySelector('#statsRows [data-shot]').disabled, modal: getComputedStyle(document.getElementById('shotModal')).display, host: document.querySelectorAll('.shHost').length }));
  check('summaryShot: สร้างรูปไม่สำเร็จ → แจ้ง toast, ปุ่มกลับมากดซ้ำได้, ไม่เปิดหน้าต่าง, ไม่เหลือตัวสร้างรูปค้าง', /สร้างรูปไม่สำเร็จ/.test(fail.toast) && fail.btn === '📸 บันทึกรูปสรุป' && !fail.dis && fail.modal === 'none' && fail.host === 0 && e4.length === 0, JSON.stringify([fail, e4]));
  await c4.close();
  check('summaryShot: ไม่มี error ในหน้า', errs.length === 0, JSON.stringify(errs));
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section: shareExam (v48.77p/v48.78p → production v48.63, ชี้ index.html) — ปุ่ม "ส่งให้ลูก" ในหน้ารายการข้อสอบ (admin_exams): 📤 ฝากการบ้าน / 🔗 แชร์ลิงก์
// + ลิงก์ชี้หน้าจริงเสมอ, จำข้อสอบเป้าหมายข้ามรีโหลดอัตโนมัติ (?_v=), แบนเนอร์ login ทั่วไป, "กำลังโหลด" แทน "ไม่พบ" บนเครื่องใหม่
// ─────────────────────────────────────────────────────────────────
currentSection = 'shareExam';
{
  const SH_FILE = 'index.html';
  const PROD = 'https://smitharnonwattana-svg.github.io/Quiz-app/';
  const mk = (id, title, pub) => ({ id, title, subject: 'วิทยาศาสตร์', questionCount: 3, published: pub, order: 1, durationSeconds: 600, examType: 'mc', uploadedAt: Date.now(), pdfUrl: 'https://x/y.pdf' });
  const cache = () => baseCache({
    exams: [mk('sa1', 'ตะลุยโจทย์ วิทย์ A ชุด 1', true), mk('sa2', 'ชุดซ่อน', false)],
    questions: { sa1: mkQ(), sa2: mkQ() }, members: [{ pin: '311257', name: 'ณนนท์' }],
  });
  const toastText = (page) => page.evaluate(() => document.getElementById('toast').textContent);

  // 1) เดสก์ท็อป: ทุกแถวมี 2 ปุ่ม + ปุ่มเดิมครบ + ไม่ล้นจอ; ฝากการบ้าน → modal → สร้างการบ้าน
  const { ctx, page } = await newSeededPage({ file: SH_FILE, cache: cache(), viewport: { width: 1440, height: 900 } });
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.evaluate(() => navigate('admin_exams')); await page.waitForTimeout(400);
  const d = await page.evaluate(() => ({ a: document.querySelectorAll('#adminTbody [data-assign]').length, s: document.querySelectorAll('#adminTbody [data-share]').length, old: ['data-edit', 'data-backfill', 'data-del'].map(k => document.querySelectorAll(`#adminTbody [${k}]`).length), ths: [...document.querySelectorAll('#page-admin_exams thead th')].map(t => t.textContent.trim()), ov: (() => { const w = document.querySelector('#page-admin_exams .tableWrap'); return w.scrollWidth - w.clientWidth; })(), titleW: Math.round(document.querySelector('#adminTbody tr td').getBoundingClientRect().width) }));
  check('shareExam: admin_exams ทุกแถวมีปุ่ม "ฝากการบ้าน" + "แชร์ลิงก์" (คอลัมน์ "ส่งให้ลูก") และปุ่มเดิมครบ ไม่ล้นจอ', d.a === 2 && d.s === 2 && d.old.every(n => n === 2) && d.ths.includes('ส่งให้ลูก') && d.ov <= 0, JSON.stringify(d));
  check('shareExam: จอกว้าง (1440px) คอลัมน์ชื่อชุดกว้างพอ ไม่ถูกบีบจนตัดคำทีละคำ (≥200px)', d.titleW >= 200, String(d.titleW));
  await page.click('#adminTbody [data-assign="sa1"]');
  const mod = await page.evaluate(() => ({ has: !!document.getElementById('assignModal'), txt: (document.getElementById('assignModal') || {}).textContent || '' }));
  check('shareExam: กด "ฝากการบ้าน" → เปิด modal ส่งการบ้านของข้อสอบนั้น (ชื่อข้อสอบ + รายชื่อเด็ก + ปุ่มส่งให้)', mod.has && /ตะลุยโจทย์ วิทย์ A ชุด 1/.test(mod.txt) && /ณนนท์/.test(mod.txt) && /ส่งให้/.test(mod.txt), mod.txt.replace(/\s+/g, ' ').slice(0, 200));
  await page.evaluate(() => [...document.querySelectorAll('#assignModal button')].find(b => b.textContent.trim() === 'ส่งให้').click());
  await page.waitForTimeout(200);
  const asg = await page.evaluate(() => (Store.load().assignments || []).map(a => [a.examId, a.assignedTo, a.status]));
  check('shareExam: กด "ส่งให้" → เกิดการบ้านของเด็ก (examId/ชื่อ/pending) ตามระบบเดิม', asg.length === 1 && asg[0][0] === 'sa1' && asg[0][1] === 'ณนนท์' && asg[0][2] === 'pending', JSON.stringify(asg));
  await page.evaluate(() => document.getElementById('assignModal')?.remove());
  await page.click('#adminTbody [data-assign="sa2"]');
  check('shareExam: ข้อสอบที่ซ่อนอยู่ → เตือนครู (ไม่บล็อก) ตอนฝากการบ้าน', /ซ่อนอยู่/.test(await toastText(page)), await toastText(page));
  await page.evaluate(() => document.getElementById('assignModal')?.remove());

  // 2) แชร์ลิงก์: navigator.share เรียกด้วยลิงก์หน้าจริง (แม้เปิดจาก localhost/preview), fallback คัดลอก, ยกเลิกไม่แจ้ง error
  const setup = (mode) => page.evaluate((mode) => {
    window.__shared = []; window.__copied = []; window.__prompts = [];
    window.prompt = (m, t) => { window.__prompts.push(t); return null; };
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copied.push(t); } }, configurable: true });
    if (mode === 'ok') navigator.share = async (x) => { window.__shared.push(x); };
    else if (mode === 'abort') navigator.share = async (x) => { window.__shared.push(x); const e = new Error('x'); e.name = 'AbortError'; throw e; };
    else if (mode === 'fail') navigator.share = async (x) => { window.__shared.push(x); throw new Error('boom'); };
    else navigator.share = undefined;
  }, mode);
  await setup('ok');
  await page.click('#adminTbody [data-share="sa1"]'); await page.waitForTimeout(100);
  const sh = await page.evaluate(() => ({ n: window.__shared.length, d: window.__shared[0], here: location.origin + location.pathname }));
  check('shareExam: กด "แชร์ลิงก์" → เมนูแชร์ได้ลิงก์หน้าจริงเสมอ (ไม่ใช่ URL ของหน้าที่เปิดอยู่) + ชื่อ/ข้อความ', sh.n === 1 && sh.d.url === PROD + '?exam=sa1' && !sh.here.startsWith(PROD) && /ตะลุยโจทย์ วิทย์ A ชุด 1/.test(sh.d.title) && /PIN/.test(sh.d.text), JSON.stringify(sh));
  await setup('none');
  await page.click('#adminTbody [data-share="sa1"]'); await page.waitForTimeout(100);
  const cp = await page.evaluate(() => window.__copied);
  check('shareExam: เบราว์เซอร์ไม่มีเมนูแชร์ → คัดลอกข้อความ+ลิงก์ลงคลิปบอร์ด + toast', cp.length === 1 && cp[0].includes(PROD + '?exam=sa1') && /คัดลอก/.test(await toastText(page)), JSON.stringify(cp));
  await setup('abort');
  await page.click('#adminTbody [data-share="sa1"]'); await page.waitForTimeout(100);
  check('shareExam: ผู้ใช้ปิดเมนูแชร์ (AbortError) → ไม่คัดลอก/ไม่แจ้ง error', (await page.evaluate(() => window.__copied.length)) === 0, '');
  await setup('fail');
  await page.click('#adminTbody [data-share="sa1"]'); await page.waitForTimeout(150);
  check('shareExam: แชร์ล้มเหลวจริง → ถอยไปคัดลอกลิงก์ให้', (await page.evaluate(() => window.__copied.length)) === 1, '');
  await setup('ok');
  await page.click('#adminTbody [data-share="sa2"]');
  check('shareExam: แชร์ข้อสอบที่ซ่อนอยู่ → เตือนครู (ยังแชร์ได้)', /ซ่อนอยู่/.test(await toastText(page)) && (await page.evaluate(() => window.__shared.length)) === 1, await toastText(page));
  // ปุ่มคัดลอกลิงก์เดิมในหน้ารายการข้อสอบก็ใช้ลิงก์หน้าจริงเหมือนกัน
  await setup('none');
  await page.evaluate(() => copyExamLink({ dataset: { examid: 'sa1', title: 'ชุด 1' } }, { stopPropagation() {} }));
  await page.waitForTimeout(100);
  check('shareExam: ปุ่มคัดลอกลิงก์เดิม (หน้ารายการข้อสอบ) ใช้ลิงก์หน้าจริงด้วย', (await page.evaluate(() => window.__copied.map(t => t.includes('https://smitharnonwattana-svg.github.io/Quiz-app/?exam=sa1')))).every(Boolean) && (await page.evaluate(() => window.__copied.length)) >= 1, '');
  await ctx.close();

  // 3) มือถือ 390px: การ์ดมี 2 ปุ่ม ไม่ล้นจอ
  const { ctx: cm, page: pm } = await newSeededPage({ file: SH_FILE, cache: cache(), viewport: { width: 390, height: 844 } });
  await pm.evaluate(() => navigate('admin_exams')); await pm.waitForTimeout(400);
  const mo = await pm.evaluate(() => ({ a: document.querySelectorAll('[data-assign]').length, s: document.querySelectorAll('[data-share]').length, ov: document.getElementById('page-admin_exams').scrollWidth - innerWidth, h: Math.round(document.querySelector('[data-share]').getBoundingClientRect().height) }));
  check('shareExam: มือถือ 390px การ์ดข้อสอบมี 2 ปุ่ม (กดง่าย ≥36px) ไม่ล้นจอ', mo.a === 2 && mo.s === 2 && mo.ov <= 0 && mo.h >= 36, JSON.stringify(mo));
  await cm.close();

  // 4) ลิงก์ ?exam=ID: จำข้อสอบข้ามรีโหลดอัตโนมัติ, หมดอายุ, แบนเนอร์ทั่วไป, ล็อกอินแล้วพาไปข้อสอบ + "กำลังโหลด"
  const { ctx: c4, page: p4 } = await newSeededPage({ file: SH_FILE + '?exam=sa1', cache: baseCache(), viewport: { width: 390, height: 844 } });
  const boot = await p4.evaluate(() => ({ pend: window._pendingExamId, ls: JSON.parse(localStorage.getItem('nanont:pendingExam') || 'null'), hint: getComputedStyle(document.getElementById('loginExamHint')).display, title: document.getElementById('loginExamHintTitle').textContent, url: location.search }));
  check('shareExam: เปิดลิงก์ ?exam=ID → จำ id (หน่วยความจำ + localStorage), ตัด ?exam= ออกจากแถบ URL, แบนเนอร์ login ขึ้นข้อความทั่วไปเมื่อเครื่องไม่มีข้อมูลข้อสอบ', boot.pend === 'sa1' && boot.ls && boot.ls.id === 'sa1' && boot.hint === 'block' && boot.title === 'ข้อสอบที่ครูส่งให้' && boot.url === '', JSON.stringify(boot));
  const logout = () => p4.evaluate(() => { localStorage.removeItem('appSession'); sessionStorage.removeItem('appSession'); });
  await logout(); // เครื่องของเด็กที่ยังไม่ได้ล็อกอิน (ถ้าล็อกอินอยู่แล้วจะถูกพาเข้าข้อสอบทันที — ตรวจแยกด้านล่าง)
  await p4.goto(BASE + '/' + SH_FILE + '?_v=123', { waitUntil: 'domcontentloaded' }); await p4.waitForTimeout(600);
  const rl = await p4.evaluate(() => window._pendingExamId);
  check('shareExam: แอปรีโหลดตัวเองตอนอัปเวอร์ชัน (?_v=) → ยังจำข้อสอบที่จะเปิดได้ (เดิมหายเพราะ ?exam= ถูกตัด)', rl === 'sa1', String(rl));
  await logout();
  await p4.goto(BASE + '/' + SH_FILE, { waitUntil: 'domcontentloaded' }); await p4.waitForTimeout(600);
  const plain = await p4.evaluate(() => window._pendingExamId || null);
  check('shareExam: เปิดแอปตามปกติภายหลัง (ไม่มี ?exam=/?_v=) → ไม่ถูกพาไปข้อสอบเก่า', plain === null, String(plain));
  await p4.evaluate(() => localStorage.setItem('nanont:pendingExam', JSON.stringify({ id: 'sa1', ts: Date.now() - 11 * 60 * 1000 })));
  await logout();
  await p4.goto(BASE + '/' + SH_FILE + '?_v=456', { waitUntil: 'domcontentloaded' }); await p4.waitForTimeout(600);
  check('shareExam: ค่าที่จำไว้เกิน 10 นาที → ไม่ใช้', (await p4.evaluate(() => window._pendingExamId || null)) === null, '');
  await logout();
  await p4.goto(BASE + '/' + SH_FILE + '?exam=sa1', { waitUntil: 'domcontentloaded' }); await p4.waitForTimeout(800);
  await p4.evaluate(() => { _pinVal = '134140'; doLogin(); }); // PIN ครู (PIN เด็กมาจากรายชื่อสมาชิกซึ่งเครื่องทดสอบที่ยังไม่โหลดข้อมูลไม่มี)
  await p4.waitForTimeout(500);
  const lg = await p4.evaluate(() => ({ page: window._currentPage, ls: localStorage.getItem('nanont:pendingExam'), txt: document.getElementById('examDetailWrap').textContent.replace(/\s+/g, ' '), cloud: !!Store._cloudLoaded }));
  check('shareExam: ใส่ PIN แล้วพาไปหน้าข้อสอบ + ล้างค่าที่จำ; เครื่องใหม่ยังไม่โหลดข้อมูล → "กำลังโหลดข้อมูล" (ไม่ใช่ "ไม่พบข้อสอบ")', lg.page === 'exam' && lg.ls === null && /กำลังโหลดข้อมูล/.test(lg.txt) && !/ไม่พบข้อสอบ/.test(lg.txt), JSON.stringify(lg));
  // เด็กล็อกอินอยู่แล้ว (เซสชันยังอยู่) เปิดลิงก์ → เข้าหน้าข้อสอบทันที (ไม่ต้องใส่ PIN ซ้ำ) และล้างค่าที่จำ
  await p4.evaluate(() => localStorage.setItem('appSession', JSON.stringify({ role: 'teacher', name: 'Admin', ts: Date.now() })));
  await p4.goto(BASE + '/' + SH_FILE + '?exam=sa1', { waitUntil: 'domcontentloaded' }); await p4.waitForTimeout(800);
  const direct = await p4.evaluate(() => ({ page: window._currentPage, ls: localStorage.getItem('nanont:pendingExam') }));
  check('shareExam: เปิดลิงก์ตอนล็อกอินอยู่แล้ว → เข้าหน้าข้อสอบทันที + ล้างค่าที่จำ', direct.page === 'exam' && direct.ls === null, JSON.stringify(direct));
  await p4.evaluate(() => { Store._cloudLoaded = true; navigate('exam', { id: 'sa1' }); });
  check('shareExam: โหลดเสร็จแล้วยังไม่มีข้อสอบนี้จริง → "ไม่พบข้อสอบ"', /ไม่พบข้อสอบ/.test(await p4.evaluate(() => document.getElementById('examDetailWrap').textContent)), '');
  await c4.close();
  check('shareExam: ไม่มี error ในหน้า', errs.length === 0, JSON.stringify(errs));

  // 5) (v48.78p) ฝากการบ้านห้ามส่งซ้ำ: ส่งแล้วปุ่ม "ส่งให้" เปลี่ยนเป็น "ยกเลิก"
  const cache5 = () => baseCache({
    exams: [mk('sa1', "ชุด 'ทดสอบ' \"อัญประกาศ\"", true), mk('sa2', 'ชุดสอง', true), mk('sa3', 'ชุดสาม', true), mk('sa4', 'ชุดสี่', true)],
    questions: { sa1: mkQ(), sa2: mkQ(), sa3: mkQ(), sa4: mkQ() },
    members: [{ pin: '311257', name: 'ณนนท์' }, { pin: '222222', name: 'Tester' }],
  });
  const { ctx: c5, page: p5 } = await newSeededPage({ file: SH_FILE, cache: cache5(), viewport: { width: 1440, height: 900 } });
  const errs5 = []; p5.on('pageerror', e => errs5.push(e.message));
  await p5.evaluate(() => { window._homeRenders = 0; const r = window.renderHome; window.renderHome = function () { window._homeRenders++; return r && r.apply(this, arguments); }; });
  const T1 = "ชุด 'ทดสอบ' \"อัญประกาศ\"";
  const openM = (id, title) => p5.evaluate(([id, title]) => { _showAssignModal(id, title, 'วิทยาศาสตร์'); }, [id, title]);
  const rowOf = (name) => p5.evaluate((name) => {
    const m = document.getElementById('assignModal'); if (!m) return null;
    const row = [...m.querySelectorAll('[data-asg-row]')].find(r => r.dataset.asgRow === name);
    return row ? { txt: row.textContent.replace(/\s+/g, ' ').trim(), btns: [...row.querySelectorAll('button')].map(b => b.textContent.trim()) } : null;
  }, name);
  const clickIn = (name, label) => p5.evaluate(([name, label]) => {
    const row = [...document.querySelectorAll('#assignModal [data-asg-row]')].find(r => r.dataset.asgRow === name);
    [...row.querySelectorAll('button')].find(b => b.textContent.trim() === label).click();
  }, [name, label]);
  const pend = (ex) => p5.evaluate((ex) => (Store.load().assignments || []).filter(a => a.status === 'pending' && (!ex || a.examId === ex)).map(a => a.assignedTo), ex);

  await openM('sa1', T1);
  let r1 = await rowOf('ณนนท์');
  check('assignDup: ยังไม่เคยส่ง → มีปุ่ม "ส่งให้" (ชื่อชุดมี \' และ " ปุ่มต้องไม่พัง)', r1 && r1.btns.length === 1 && r1.btns[0] === 'ส่งให้', JSON.stringify(r1));
  await clickIn('ณนนท์', 'ส่งให้'); await p5.waitForTimeout(150);
  const a1 = await p5.evaluate(() => (Store.load().assignments || []).map(a => [a.examId, a.examTitle, a.assignedTo, a.status]));
  check('assignDup: กด "ส่งให้" บนชื่อชุดที่มี \' และ " → สร้างการบ้านถูก (ชื่อ/ชุดครบ)', a1.length === 1 && a1[0][0] === 'sa1' && a1[0][1] === T1 && a1[0][2] === 'ณนนท์' && a1[0][3] === 'pending', JSON.stringify(a1));

  await openM('sa1', T1);
  r1 = await rowOf('ณนนท์'); const rt = await rowOf('Tester');
  check('assignDup: ส่งแล้ว → แถวเด็กเป็น "ส่งแล้ว" + ปุ่ม "ยกเลิก" เท่านั้น (ไม่มี "ส่งให้")', r1 && /ส่งแล้ว/.test(r1.txt) && r1.btns.length === 1 && r1.btns[0] === 'ยกเลิก', JSON.stringify(r1));
  check('assignDup: เด็กคนอื่นที่ยังไม่ได้รับ ยังเห็น "ส่งให้" ตามเดิม', rt && rt.btns.length === 1 && rt.btns[0] === 'ส่งให้', JSON.stringify(rt));
  await p5.evaluate(() => document.getElementById('assignModal').remove());
  await openM('sa2', 'ชุดสอง');
  check('assignDup: ข้อสอบอีกชุดที่ยังไม่ส่ง → ณนนท์ยังเห็น "ส่งให้"', (await rowOf('ณนนท์')).btns.join() === 'ส่งให้', '');
  await p5.evaluate(() => document.getElementById('assignModal').remove());

  // กันซ้ำที่ตัวสร้าง (กดรัว / modal ค้างจากอีกเครื่อง)
  await p5.evaluate((t) => { _assignToStudent('ณนนท์', 'sa1', t, 'วิทยาศาสตร์'); _assignToStudent('ณนนท์', 'sa1', t, 'วิทยาศาสตร์'); }, T1);
  const dupToast = await toastText(p5);
  check('assignDup: เรียกส่งซ้ำชุดเดิม → ไม่สร้างซ้ำ (pending ชุดนั้นยังเท่ากับ 1) + toast บอกว่าส่งไปแล้ว', (await pend('sa1')).length === 1 && /ไปแล้ว/.test(dupToast), dupToast);

  // ยกเลิกจาก modal
  await openM('sa1', T1);
  await p5.evaluate(() => { window.confirm = () => true; });
  const hr0 = await p5.evaluate(() => window._homeRenders);
  await clickIn('ณนนท์', 'ยกเลิก'); await p5.waitForTimeout(200);
  const cs = await p5.evaluate(() => ({ st: (Store.load().assignments || []).map(a => a.status), modal: !!document.getElementById('assignModal'), hr: window._homeRenders, page: window._currentPage }));
  check('assignDup: กด "ยกเลิก" (ยืนยัน) → การบ้านเป็น cancelled, modal ปิด, toast ยืนยัน, ไม่ re-render หน้าแรก', cs.st.length === 1 && cs.st[0] === 'cancelled' && !cs.modal && /ยกเลิกการบ้านแล้ว/.test(await toastText(p5)) && cs.hr === hr0, JSON.stringify([cs, hr0]));
  await openM('sa1', T1);
  check('assignDup: ยกเลิกแล้ว → กลับเป็นปุ่ม "ส่งให้" และส่งใหม่ได้ (ได้ pending ใหม่ 1 รายการ)', (await rowOf('ณนนท์')).btns.join() === 'ส่งให้', '');
  await clickIn('ณนนท์', 'ส่งให้'); await p5.waitForTimeout(150);
  check('assignDup: ส่งใหม่หลังยกเลิก → pending ชุดนี้ = 1', (await pend('sa1')).length === 1, JSON.stringify(await pend('sa1')));

  // ปฏิเสธ confirm → ไม่ยกเลิก
  await openM('sa1', T1);
  await p5.evaluate(() => { window.confirm = () => false; });
  await clickIn('ณนนท์', 'ยกเลิก'); await p5.waitForTimeout(150);
  check('assignDup: ปฏิเสธ confirm → การบ้านยังอยู่ และ modal ยังเปิด', (await pend('sa1')).length === 1 && (await p5.evaluate(() => !!document.getElementById('assignModal'))), '');
  await p5.evaluate(() => document.getElementById('assignModal').remove());

  // ค้างครบ 3 ชุด: ชุดที่ส่งแล้วต้องยังเห็นปุ่มยกเลิก, ชุดใหม่เห็นข้อความเต็ม
  await p5.evaluate(() => { _assignToStudent('ณนนท์', 'sa2', 'ชุดสอง', 'วิทยาศาสตร์'); _assignToStudent('ณนนท์', 'sa3', 'ชุดสาม', 'วิทยาศาสตร์'); });
  await openM('sa1', T1);
  const full1 = await rowOf('ณนนท์');
  await p5.evaluate(() => document.getElementById('assignModal').remove());
  await openM('sa4', 'ชุดสี่');
  const full4 = await rowOf('ณนนท์');
  await p5.evaluate(() => document.getElementById('assignModal').remove());
  check('assignDup: ค้างครบ 3 ชุด → ชุดที่ส่งอยู่แล้วยังเห็น "ยกเลิก"; ชุดใหม่เห็น "มีการบ้านค้างอยู่ 3 ชุดแล้ว" (ไม่มีปุ่ม)', full1.btns.join() === 'ยกเลิก' && full4.btns.length === 0 && /ค้างอยู่ 3 ชุด/.test(full4.txt), JSON.stringify([full1, full4]));

  // เด็กทำเสร็จ (done) แล้ว → ฝากทำซ้ำได้
  await p5.evaluate(() => { const s = Store.load(); s.assignments.forEach(a => { if (a.examId === 'sa2') a.status = 'done'; }); Store.save(s); });
  await openM('sa2', 'ชุดสอง');
  check('assignDup: การบ้านที่เด็กทำเสร็จแล้ว (done) ไม่นับว่าส่งอยู่ → ฝากอีกรอบได้', (await rowOf('ณนนท์')).btns.join() === 'ส่งให้', '');
  await p5.evaluate(() => document.getElementById('assignModal').remove());

  // ปุ่มฝากการบ้านจากหน้ารายการข้อสอบของครู (#page-exams) ใช้ modal เดียวกัน
  await p5.evaluate(() => navigate('exams')); await p5.waitForTimeout(400);
  const hasBtn = await p5.evaluate(() => !!document.querySelector('#page-exams [onclick*="_showAssignModal"], #page-exams [data-assign]'));
  if (hasBtn) {
    await p5.evaluate(() => (document.querySelector('#page-exams [onclick*="_showAssignModal"], #page-exams [data-assign]')).click());
    await p5.waitForTimeout(150);
    check('assignDup: หน้ารายการข้อสอบของครู เปิด modal เดียวกัน (มีแถวเด็ก data-asg-row)', await p5.evaluate(() => document.querySelectorAll('#assignModal [data-asg-row]').length) === 2, '');
  }
  await c5.close();
  check('assignDup: ไม่มี error ในหน้า', errs5.length === 0, JSON.stringify(errs5));
}

// ─────────────────────────────────────────────────────────────────
// Section: liveView (v48.79p/v48.80p → production v48.64, ชี้ index.html) — "ดูสด" ระดับ 1: เครื่องลูกส่งสถานะขึ้น live_<ชื่อ> ระหว่างทำข้อสอบ, ครูดูจากหน้า Admin
// ครอบทุกโหมด (จับเวลา mc/กรอกตัวเลข/ถ่วงน้ำหนัก/ข้อ 5 ตัวเลือก/ข้อฟรี, ฝึกซ้อม, คนละครึ่ง, ครึ่งหลัง, แก้จุดอ่อน),
// resume, ออกจากแอป, ส่ง/ออก/ล้มเหลว, throttle, ไม่ส่งตัวเลือกที่เลือก, และฝั่งครูทุกสถานะ (Firestore ปลอม 2 หน้าใน context เดียว)
// ─────────────────────────────────────────────────────────────────
currentSection = 'liveView';
{
  const LV_FILE = 'index.html';
  const NSL = '127_0_0_1_';
  const FAKE = new URL('./fake-firestore.js', import.meta.url).pathname;
  const mq = (id, no, correct, extra = {}) => ({ id, no, number: no, page: 1, correct, choices: { A: 'a', B: 'b', C: 'c', D: 'd' }, ...extra });
  const exams = [
    mkExam('e1', 'ชุดทดสอบสด', 'คณิตศาสตร์', { questionCount: 6, durationSeconds: 600 }),
    mkExam('e2', 'ชุดถ่วงน้ำหนัก', 'คณิตศาสตร์', { questionCount: 3, durationSeconds: 300, weighted: true }),
    mkExam('e3', 'ชุดกรอกตัวเลข', 'คณิตศาสตร์', { questionCount: 3, durationSeconds: 300, examType: 'fillblank-num', numDigits: 3 }),
  ];
  const storeLV = () => baseCache({
    exams,
    questions: {
      e1: [mq('q1', 1, 'A'), mq('q2', 2, 'B'), mq('q3', 3, 'C'), mq('q4', 4, ''), mq('q5', 5, 'A', { isFree: true }), mq('q6', 6, 'E', { optCount: 5 })],
      e2: [mq('w1', 1, 'A', { points: 2 }), mq('w2', 2, 'B', { points: 3 }), mq('w3', 3, 'C', { points: 5 })],
      e3: [mq('n1', 1, '12'), mq('n2', 2, '345'), mq('n3', 3, '7')],
    },
    members: [{ pin: '311257', name: 'ณนนท์' }, { pin: '222222', name: 'Tester' }],
  });
  async function newCtx() {
    const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 } });
    await ctx.route('**/firebasejs/**', r => r.abort());
    await ctx.addInitScript({ path: FAKE });
    await ctx.addInitScript(({ st, id }) => { if (localStorage.getItem('__fakeFS') === null) localStorage.setItem('__fakeFS', JSON.stringify({ [id]: { _d: JSON.stringify(st), _ts: 1 } })); }, { st: storeLV(), id: NSL + 'mainStore' });
    return ctx;
  }
  async function openAs(ctx, role, name, errs) {
    const page = await ctx.newPage(); page.on('dialog', d => d.accept());
    if (errs) page.on('pageerror', e => errs.push(e.message));
    await page.goto(BASE + '/' + LV_FILE, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof Store !== 'undefined' && Store._cloudLoaded === true, {}, { timeout: 8000 }).catch(() => {});
    await page.evaluate(({ role, name }) => { sessionStorage.setItem('appSession', JSON.stringify({ role, name, ts: Date.now() })); document.getElementById('offlineBanner')?.remove(); MemeScore.show = (a, b, cb) => { if (cb) cb(); }; window.confirm = () => true; }, { role, name });
    return page;
  }
  const take = async (page, params) => {
    await page.evaluate((p) => navigate('take', p), params);
    await page.waitForTimeout(700);
    if (await page.$('.takeOverlay button[data-val="good"]')) { await page.click('.takeOverlay button[data-val="good"]'); }
    await page.waitForTimeout(400);
  };
  const doc = (page, name = 'ณนนท์') => page.evaluate(([id]) => { const d = __fakeFS.get(id); return d ? JSON.parse(d._d) : null; }, [NSL + 'live_' + name]);
  const pick = (page, i) => page.evaluate((i) => { [...document.querySelectorAll('#takeChoices .choice')][i].click(); }, i);
  const nextQ = (page) => page.click('#takeNextBtn');
  const WL = ['mode', 'examId', 'examTitle', 'subject', 'examType', 'weighted', 'startedAt', 'pauseOffset', 'durSec', 'quota', 'cur', 'nos', 'ans', 'ok', 'bad', 'nk', 'free', 'unsure', 'skipped', 'changes', 'score', 'scoreTotal', 'qElapsed', 'v', 'name', 'state', 'awaySince', 'ts', 'badPick', 'exitedAt']; // v48.97p: + badPick (ตัวเลือกที่เลือกเฉพาะข้อที่ผิด), exitedAt (ลูกกดออกก่อนส่ง)

  // ── 1) จับเวลาปกติ mc: ถูก/ผิด/ไม่มีเฉลย/ข้อฟรี/ข้อ 5 ตัวเลือก/ข้าม/ไม่แน่ใจ/เปลี่ยนคำตอบ ──
  {
    const errs = []; const ctx = await newCtx();
    const child = await openAs(ctx, 'student', 'ณนนท์', errs);
    await take(child, { id: 'e1', takerName: 'ณนนท์' });
    const d0 = await doc(child);
    check('liveView: เริ่มทำข้อสอบ → มีเอกสาร live_ณนนท์ สถานะ active (ชื่อชุด/จำนวนข้อ/เวลาตามชุด)', d0 && d0.state === 'active' && d0.mode === 'timed' && d0.durSec === 600 && d0.nos.length === 6 && d0.cur === 1 && d0.examTitle === 'ชุดทดสอบสด' && d0.name === 'ณนนท์', JSON.stringify(d0));
    await pick(child, 0); await nextQ(child);            // ข้อ 1 ตอบ A (ถูก)
    await nextQ(child);                                   // ข้อ 2 ข้าม
    await pick(child, 0); await child.click('#takeUnsureBtn'); await nextQ(child); // ข้อ 3 ตอบ A (ผิด เฉลย C) + ไม่แน่ใจ
    await pick(child, 1); await nextQ(child);            // ข้อ 4 ไม่มีเฉลยในระบบ → ตอบแล้ว (ตรวจไม่ได้)
    await nextQ(child);                                   // ข้อ 5 ข้อฟรี ไม่ตอบ
    await pick(child, 4);                                 // ข้อ 6 (5 ตัวเลือก) เลือก จ = ถูก
    await child.waitForTimeout(2200);
    const d1 = await doc(child);
    check('liveView: ถูก/ผิด/ไม่มีเฉลย/ข้อฟรี/ข้าม/ไม่แน่ใจ ตรงกับสูตร submit (ok[1,6] bad[3] nk[4] free[5] skipped[2] unsure[3] ans[1,3,4,6] cur 6)', JSON.stringify([d1.ok, d1.bad, d1.nk, d1.free, d1.skipped, d1.unsure, d1.ans, d1.cur]) === JSON.stringify([[1, 6], [3], [4], [5], [2], [3], [1, 3, 4, 6], 6]), JSON.stringify(d1));
    check('liveView: คะแนนสด = ถูก 2 + ข้อฟรี 1 = 3 จาก 6 (เหมือนสูตรตอนส่งจริง)', d1.score === 3 && d1.scoreTotal === 6, JSON.stringify([d1.score, d1.scoreTotal]));
    check('liveView: เอกสารมีเฉพาะฟิลด์สถานะ — มีตัวเลือกที่เลือก "เฉพาะข้อที่ผิด" (badPick) ไม่มีเฉลย/answers/chosen (กันรั่ว)', Object.keys(d1).every(k => WL.includes(k)) && !/"answers"|"chosen"|"correct"|"choices"/.test(JSON.stringify(d1)), Object.keys(d1).filter(k => !WL.includes(k)).join());
    check('liveView: มีเวลาต่อข้อ (qElapsed) ของข้อที่แวะดู', d1.qElapsed && typeof d1.qElapsed === 'object', JSON.stringify(d1.qElapsed));
    // เปลี่ยนคำตอบข้อ 1 → ถูกกลายเป็นผิด + นับจำนวนครั้งที่เปลี่ยน
    await child.evaluate(() => document.querySelectorAll('#takeNums button')[0].click()); await child.waitForTimeout(150);
    await pick(child, 1); await child.waitForTimeout(2200);
    const d2 = await doc(child);
    check('liveView: เปลี่ยนคำตอบข้อ 1 (A→B) → ย้ายจากถูกเป็นผิด + changes=1 + score ลด', JSON.stringify([d2.ok, d2.bad, d2.changes, d2.score]) === JSON.stringify([[6], [1, 3], 1, 2]), JSON.stringify(d2));
    // กดซ้ำ = ยกเลิกคำตอบ → ออกจาก ans
    await pick(child, 1); await child.waitForTimeout(2200);
    check('liveView: ยกเลิกคำตอบ (กดซ้ำ) → ข้อนั้นออกจากตอบแล้ว', !(await doc(child)).ans.includes(1), '');
    // ── สถานะ "ออกจากแอป" ──
    await child.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.__vis || 'visible' }); window.__vis = 'hidden'; document.dispatchEvent(new Event('visibilitychange')); });
    await child.waitForTimeout(400);
    const da = await doc(child);
    check('liveView: พับแอป/ล็อกจอ → state "away" ทันที + awaySince', da.state === 'away' && typeof da.awaySince === 'number', JSON.stringify([da.state, da.awaySince]));
    await child.evaluate(() => { window.__vis = 'visible'; document.dispatchEvent(new Event('visibilitychange')); }); await child.waitForTimeout(400);
    const db2 = await doc(child);
    check('liveView: กลับเข้าแอป → กลับเป็น active และเคลียร์ awaySince', db2.state === 'active' && db2.awaySince === null, JSON.stringify([db2.state, db2.awaySince]));
    // ── ส่งข้อสอบ: submitting → done ──
    await child.click('#takeSubmitBtn'); await child.waitForTimeout(500);
    check('liveView: กดส่ง → "กำลังส่งคำตอบ" (submitting) ระหว่างตอบอารมณ์หลังสอบ', (await doc(child)).state === 'submitting', '');
    await child.evaluate(() => { document.querySelector('body > div[style*="fixed"] button[data-val="ok"]')?.click(); }); await child.waitForTimeout(300);
    await child.evaluate(() => { document.querySelector('[data-n="3"]')?.click(); document.querySelector('#_predConfirm')?.click(); }); await child.waitForTimeout(1500);
    const dd = await doc(child);
    const attId = await child.evaluate(() => Store.load().attempts[0] && Store.load().attempts[0].id);
    check('liveView: บันทึกผลสอบสำเร็จ → state "done" + attemptId ตรงกับผลสอบที่บันทึก + คะแนน', dd && dd.state === 'done' && dd.attemptId === attId && typeof dd.score === 'number' && dd.usedSeconds >= 0, JSON.stringify(dd && [dd.state, dd.attemptId, attId, dd.score]));
    check('liveView: หลังส่งแล้วออกไปหน้ารีวิว → เอกสาร done ไม่ถูกลบ (ครูยังเห็นผล)', (await doc(child)) && (await child.evaluate(() => window._currentPage)) === 'review', await child.evaluate(() => window._currentPage));
    // ฝั่งครู: การ์ด done + ปุ่มดูผล
    const teacher = await openAs(ctx, 'teacher', 'Admin', errs);
    await teacher.evaluate(() => navigate('admin_live')); await teacher.waitForTimeout(700);
    const tcard = await teacher.evaluate(() => ({ txt: document.getElementById('liveList').innerText.replace(/\s+/g, ' '), btn: !!document.querySelector('[data-lv-review]') }));
    check('liveView: ครูเห็นการ์ด "ส่งข้อสอบแล้ว" + ปุ่ม "ดูผลละเอียด" → เปิดหน้ารีวิวของผลสอบนั้น', /ส่งข้อสอบแล้ว/.test(tcard.txt) && tcard.btn, tcard.txt.slice(0, 160));
    await teacher.click('[data-lv-review]'); await teacher.waitForTimeout(400);
    check('liveView: กดดูผลละเอียด → หน้า review ของ attemptId นั้น', (await teacher.evaluate(() => [window._currentPage, window._currentParams && window._currentParams.attemptId])).join() === 'review,' + attId, '');
    check('liveView: ไม่มี error ในหน้า (โหมดจับเวลา)', errs.length === 0, JSON.stringify(errs));
    await ctx.close();
  }

  // ── 2) ถ่วงน้ำหนัก / กรอกตัวเลข ──
  {
    const errs = []; const ctx = await newCtx();
    const c1 = await openAs(ctx, 'student', 'ณนนท์', errs);
    await take(c1, { id: 'e2', takerName: 'ณนนท์' });
    await pick(c1, 0); await nextQ(c1); await pick(c1, 0); await nextQ(c1); await pick(c1, 2); await c1.waitForTimeout(2200);
    const w = await doc(c1);
    check('liveView: ถ่วงน้ำหนัก → คะแนนสดเป็นแต้ม (ถูกข้อ 2 + 5 = 7 จาก 10) และตั้งธง weighted', w.weighted === true && w.score === 7 && w.scoreTotal === 10 && JSON.stringify(w.ok) === '[1,3]' && JSON.stringify(w.bad) === '[2]', JSON.stringify([w.weighted, w.score, w.scoreTotal, w.ok, w.bad]));
    await c1.close();
    const c2 = await openAs(ctx, 'student', 'ณนนท์', errs);
    await take(c2, { id: 'e3', takerName: 'ณนนท์' });
    const key = (t) => c2.evaluate((t) => { [...document.querySelectorAll('.numKeypadBtn')].find(b => b.textContent === t).click(); }, t);
    await key('1'); await key('2'); await nextQ(c2); await key('3'); await key('4'); await key('4'); await nextQ(c2);
    await c2.waitForTimeout(2200);
    const f = await doc(c2);
    check('liveView: กรอกตัวเลข (คีย์แพด ไม่ผ่าน render) → ถูก [1] ผิด [2] ตามค่าตัวเลข และข้อที่ยังไม่กรอก = ไม่ตอบ', f.examType === 'fillblank-num' && JSON.stringify([f.ok, f.bad, f.ans]) === JSON.stringify([[1], [2], [1, 2]]) && f.cur === 3, JSON.stringify(f));
    check('liveView: ไม่มี error ในหน้า (ถ่วงน้ำหนัก/กรอกตัวเลข)', errs.length === 0, JSON.stringify(errs));
    await ctx.close();
  }

  // ── 3) ฝึกซ้อม / คนละครึ่ง / ครึ่งหลัง ──
  {
    const errs = []; const ctx = await newCtx();
    const pr = await openAs(ctx, 'student', 'ณนนท์', errs);
    await take(pr, { id: 'e1', takerName: 'ณนนท์', practice: true });
    await pick(pr, 0); await pr.waitForTimeout(2200);
    const dp = await doc(pr);
    check('liveView: โหมดฝึกซ้อม → mode=practice ไม่มีลิมิตเวลา (durSec 0) แต่ยังส่งสถานะ/ถูกผิด', dp.mode === 'practice' && dp.durSec === 0 && JSON.stringify(dp.ok) === '[1]', JSON.stringify([dp.mode, dp.durSec, dp.ok]));
    const tp = await openAs(ctx, 'teacher', 'Admin', errs);
    await tp.evaluate(() => navigate('admin_live')); await tp.waitForTimeout(700);
    const pt = await tp.evaluate(() => document.getElementById('liveList').innerText.replace(/\s+/g, ' '));
    check('liveView: ครูเห็นโหมดฝึกซ้อม → "ใช้เวลาไปแล้ว" (นับขึ้น) ไม่มี "เวลาที่เหลือ"/จังหวะเวลา + ป้ายโหมด', /ฝึกซ้อม/.test(pt) && /ใช้เวลาไปแล้ว/.test(pt) && !/เวลาที่เหลือ/.test(pt) && !/จังหวะเวลา/.test(pt), pt.slice(0, 220));
    await pr.close(); await tp.close();

    const hf = await openAs(ctx, 'student', 'ณนนท์', errs);
    await take(hf, { id: 'e1', takerName: 'ณนนท์', half: true });
    await pick(hf, 0); await nextQ(hf); await pick(hf, 0); await hf.waitForTimeout(2200);   // ข้อ 1 ถูก, ข้อ 2 ผิด
    const dh = await doc(hf);
    check('liveView: คนละครึ่ง → mode=half, โควตา=ครึ่งของ 6 = 3, เวลาครึ่งชุด 300 วิ, คะแนนเต็ม = โควตา', dh.mode === 'half' && dh.quota === 3 && dh.durSec === 300 && dh.scoreTotal === 3, JSON.stringify([dh.mode, dh.quota, dh.durSec, dh.scoreTotal]));
    check('liveView: คนละครึ่ง → นับเฉพาะข้อที่ตอบ (ข้อฟรีที่ยังไม่ตอบไม่ได้แต้ม): ถูก 1 → คะแนน 1', dh.score === 1 && JSON.stringify(dh.bad) === '[2]', JSON.stringify([dh.score, dh.bad]));
    const th = await openAs(ctx, 'teacher', 'Admin', errs);
    await th.evaluate(() => navigate('admin_live')); await th.waitForTimeout(700);
    const ht = await th.evaluate(() => document.getElementById('liveList').innerText.replace(/\s+/g, ' '));
    check('liveView: ครูเห็นคนละครึ่ง → ป้าย "คนละครึ่ง" + "ตอบ 2/3" (นับตามโควตา)', /คนละครึ่ง/.test(ht) && /ตอบ 2\/3/.test(ht), ht.slice(0, 260));
    await hf.close(); await th.close();

    const h2 = await openAs(ctx, 'student', 'ณนนท์', errs);
    await take(h2, { id: 'e1', takerName: 'ณนนท์', half2: true, qids: ['q4', 'q5', 'q6'], parentAttemptId: 'att_parent' });
    await h2.waitForTimeout(1200);
    const d2h = await doc(h2);
    check('liveView: ครึ่งหลัง (qids ย่อย) → mode=half2 และรายข้อเป็นเฉพาะข้อที่เหลือ [4,5,6]', d2h.mode === 'half2' && JSON.stringify(d2h.nos) === '[4,5,6]' && d2h.cur === 4, JSON.stringify([d2h.mode, d2h.nos, d2h.cur]));
    check('liveView: ไม่มี error ในหน้า (ฝึกซ้อม/คนละครึ่ง/ครึ่งหลัง)', errs.length === 0, JSON.stringify(errs));
    await ctx.close();
  }

  // ── 4) แก้จุดอ่อน (initPractice) ──
  {
    const errs = []; const ctx = await newCtx();
    const w = await openAs(ctx, 'student', 'ณนนท์', errs);
    await w.evaluate(() => WeaknessTracker.updateWeaknessAfterSubmit({ examId: 'e1', examTitle: 'ชุดทดสอบสด', examSubject: 'คณิตศาสตร์', takerName: 'ณนนท์', perQuestion: [1, 2].map(n => ({ no: n, isCorrect: false, chosen: 'D', correct: n === 1 ? 'A' : 'B', tags: [], subTags: [], topic: '' })) }));
    const wc = await w.evaluate(() => WeaknessTracker.getActiveWeaknessesForUser('ณนนท์').length);
    await w.evaluate(() => navigate('practice', { examId: 'e1' })); await w.waitForTimeout(900);
    const d0 = await doc(w);
    check('liveView: แก้จุดอ่อน → mode=weakness รายข้อ = ข้อจุดอ่อน, ไม่มีลิมิตเวลา (เตรียมจุดอ่อน ' + wc + ' ข้อ)', wc === 2 && d0 && d0.mode === 'weakness' && d0.durSec === 0 && JSON.stringify(d0.nos) === '[1,2]' && d0.state === 'active', JSON.stringify(d0));
    await w.evaluate(() => { [...document.querySelectorAll('#pracChoices .choice')][0].click(); document.getElementById('pracConfirmBtn').click(); });   // ข้อ 1 ตอบ A ถูก
    await w.waitForTimeout(2200);
    const d1 = await doc(w);
    check('liveView: แก้จุดอ่อน → ผลที่กดยืนยัน = ถูก [1], คะแนนสด 1/2', JSON.stringify([d1.ok, d1.bad, d1.score, d1.scoreTotal]) === JSON.stringify([[1], [], 1, 2]), JSON.stringify(d1));
    await w.evaluate(() => document.getElementById('pracNextBtn').click()); await w.waitForTimeout(300);
    await w.evaluate(() => { [...document.querySelectorAll('#pracChoices .choice')][0].click(); document.getElementById('pracConfirmBtn').click(); });   // ข้อ 2 ตอบ A ผิด
    await w.waitForTimeout(2200);
    check('liveView: แก้จุดอ่อน → ข้อที่ผิดขึ้นเป็นผิด [2]', JSON.stringify((await doc(w)).bad) === '[2]', '');
    await w.evaluate(() => document.getElementById('pracNextBtn').click()); await w.waitForTimeout(1200);   // เสร็จสิ้น
    const dd = await doc(w);
    check('liveView: แก้จุดอ่อนเสร็จ → state done + attemptId ขึ้นต้น prac_ + คะแนน 1/2', dd && dd.state === 'done' && /^prac_/.test(dd.attemptId || '') && dd.score === 1 && dd.total === 2, JSON.stringify(dd && [dd.state, dd.attemptId, dd.score, dd.total]));
    // ออกกลางคันไม่ส่ง → ลบ
    const w2 = await openAs(ctx, 'student', 'Tester', errs);
    await w2.evaluate(() => WeaknessTracker.updateWeaknessAfterSubmit({ examId: 'e1', examTitle: 'ชุดทดสอบสด', examSubject: 'คณิตศาสตร์', takerName: 'Tester', perQuestion: [{ no: 1, isCorrect: false, chosen: 'D', correct: 'A', tags: [], subTags: [], topic: '' }] }));
    await w2.evaluate(() => navigate('practice', { examId: 'e1' })); await w2.waitForTimeout(900);
    const t0 = await doc(w2, 'Tester');
    await w2.evaluate(() => document.getElementById('pracExitBtn').click()); await w2.waitForTimeout(500);
    check('liveView: ออกจากแก้จุดอ่อนกลางคัน → เอกสารสดถูกลบ', t0 && !(await doc(w2, 'Tester')), '');
    check('liveView: ไม่มี error ในหน้า (แก้จุดอ่อน)', errs.length === 0, JSON.stringify(errs));
    await ctx.close();
  }

  // ── 5) resume / ออกกลางคัน / ครูทดสอบ / ล้มเหลวเงียบ / throttle / quiet ──
  {
    const errs = []; const ctx = await newCtx();
    const c = await openAs(ctx, 'student', 'ณนนท์', errs);
    await take(c, { id: 'e1', takerName: 'ณนนท์' });
    await pick(c, 0); await c.waitForTimeout(2200);
    const s0 = (await doc(c)).startedAt;
    // resume: รีโหลดหน้า แล้วกด "ทำต่อ"
    await c.reload({ waitUntil: 'domcontentloaded' });
    await c.waitForFunction(() => typeof Store !== 'undefined' && Store._cloudLoaded === true, {}, { timeout: 8000 }).catch(() => {});
    await c.evaluate(() => { sessionStorage.setItem('appSession', JSON.stringify({ role: 'student', name: 'ณนนท์', ts: Date.now() })); document.getElementById('offlineBanner')?.remove(); window.confirm = () => true; });
    await c.evaluate(() => navigate('take', { id: 'e1', takerName: 'ณนนท์' })); await c.waitForTimeout(800);
    const pop = await c.$('#_resumeOverlay');
    await c.evaluate(() => [...document.querySelectorAll('#_resumeOverlay button')].find(b => /ทำต่อ/.test(b.textContent)).click()); await c.waitForTimeout(2200);
    const dr = await doc(c);
    check('liveView: resume (รีโหลดแล้ว "ทำต่อ") → ส่งสถานะต่อจากเดิม: startedAt เดิม + คำตอบเดิมยังอยู่ + active', !!pop && dr.state === 'active' && dr.startedAt === s0 && JSON.stringify(dr.ok) === '[1]' && dr.pauseOffset >= 0, JSON.stringify([!!pop, dr.state, dr.startedAt === s0, dr.ok]));
    // ออกกลางคัน (ปุ่มออก) — ตอบแล้ว 1 ข้อ → v48.97p: ค้างสถานะล่าสุด state:'exited' (เดิมลบเอกสาร)
    await c.evaluate(() => document.getElementById('takeExitBtn').click()); await c.waitForTimeout(600);
    const dx = await doc(c);
    check('liveView: กดออกจากการทำข้อสอบ (ตอบแล้ว 1 ข้อ) → เอกสารสดค้างไว้ state:exited + exitedAt + ข้อมูลล่าสุด (ok[1])', !!dx && dx.state === 'exited' && typeof dx.exitedAt === 'number' && JSON.stringify(dx.ok) === '[1]', JSON.stringify(dx));
    // เปลี่ยนหน้ากลางคัน → ลบ (ออกแล้วคำตอบยังค้างไว้ให้ resume → ล้างก่อนเริ่มรอบใหม่)
    await c.evaluate(() => localStorage.removeItem('nanont:takeResume:ณนนท์'));
    await take(c, { id: 'e1', takerName: 'ณนนท์' });
    check('liveView: เริ่มรอบใหม่ → ส่งสถานะใหม่ (active) เขียนทับ exited (ไม่มี exitedAt ค้าง)', (await doc(c)) && (await doc(c)).state === 'active' && !('exitedAt' in (await doc(c))), '');
    await c.evaluate(() => navigate('home')); await c.waitForTimeout(500);
    check('liveView: เปลี่ยนไปหน้าอื่นกลางคัน (navigate) ทั้งที่ยังไม่ตอบสักข้อ → เอกสารสดถูกลบ (ไม่เหลือการ์ดว่าง)', !(await doc(c)), '');
    // throttle + quiet
    await c.evaluate(() => localStorage.removeItem('nanont:takeResume:ณนนท์'));
    await take(c, { id: 'e1', takerName: 'ณนนท์' });
    await c.evaluate(() => { document.getElementById('fbSyncStatus').textContent = 'KEEP'; __fakeFS.log.length = 0; });
    await c.waitForTimeout(3500);
    const idle = await c.evaluate(() => __fakeFS.log.filter(l => l.op === 'set' && l.id.includes('_live_')).length);
    check('liveView: ว่างเฉยๆ ไม่ส่งถี่ (3.5 วิ ≤ 2 ครั้ง — heartbeat ทุก 10 วิ)', idle <= 2, String(idle));
    await c.evaluate(() => { __fakeFS.log.length = 0; });
    for (let i = 0; i < 5; i++) { await pick(c, i % 4); await c.waitForTimeout(120); }
    await c.waitForTimeout(2500);
    const burst = await c.evaluate(() => __fakeFS.log.filter(l => l.op === 'set' && l.id.includes('_live_')).length);
    check('liveView: กดตอบรัว 5 ครั้งใน 1 วิ → รวมส่งไม่เกิน 3 ครั้ง (debounce)', burst >= 1 && burst <= 3, String(burst));
    check('liveView: เขียนแบบ quiet — ไม่แตะข้อความสถานะ sync (#fbSyncStatus)', (await c.evaluate(() => document.getElementById('fbSyncStatus').textContent)) === 'KEEP', '');
    // เขียนล้มเหลว → ข้อสอบยังทำได้ปกติ ไม่มี error
    await c.evaluate(() => { __fakeFS.failWrites = true; });
    await pick(c, 2); await nextQ(c); await pick(c, 1); await c.waitForTimeout(2500);
    const okLocal = await c.evaluate(() => Object.keys(_takeState.answers).length);
    check('liveView: เขียนขึ้น cloud ล้มเหลว → ข้อสอบยังทำต่อได้ปกติ (บันทึกคำตอบในเครื่อง) และไม่มี error', okLocal >= 2 && errs.length === 0, JSON.stringify([okLocal, errs]));
    await c.evaluate(() => { __fakeFS.failWrites = false; });
    await c.close();
    // ครูทดสอบทำข้อสอบเอง (ไม่มีชื่อผู้ทำ) → ไม่ส่งสถานะสด
    const tch = await openAs(ctx, 'teacher', 'Admin', errs);
    await tch.evaluate(() => { Object.keys(__fakeFS.all()).filter(k => k.includes('_live_')).forEach(k => __fakeFS.del(k)); }); // ล้างเอกสารสดที่ค้างจากเด็กที่ปิดหน้าไปเฉยๆ
    await tch.evaluate(() => navigate('take', { id: 'e1' })); await tch.waitForTimeout(1500);
    const anyLive = await tch.evaluate(() => Object.keys(__fakeFS.all()).filter(k => k.includes('_live_')).length);
    check('liveView: ครูทดสอบทำข้อสอบเองโดยไม่มีชื่อผู้ทำ → ไม่สร้างเอกสารสด', anyLive === 0, String(anyLive));
    await ctx.close();
  }

  // ── 6) ฝั่งครู: ทุกสถานะ / นาฬิกา / ซ่อน / ลบ / เรียลไทม์ / สิทธิ์ ──
  {
    const errs = []; const ctx = await newCtx();
    const T = await openAs(ctx, 'teacher', 'Admin', errs);
    const now = await T.evaluate(() => Date.now());
    const mkDoc = (name, over) => ({ v: 1, name, mode: 'timed', examId: 'e1', examTitle: 'ชุดจำลอง ' + name, subject: 'คณิตศาสตร์', examType: 'mc', weighted: false, startedAt: now - 600e3, pauseOffset: 60, durSec: 900, quota: 0, cur: 4, nos: [1, 2, 3, 4, 5, 6, 7, 8], ans: [1, 2, 3], ok: [1, 2], bad: [3], nk: [], free: [], unsure: [2], skipped: [], changes: 2, score: 2, scoreTotal: 8, qElapsed: { 1: 20, 2: 95, 3: 40 }, state: 'active', awaySince: null, ts: now - 4e3, ...over });
    const put = (name, d) => T.evaluate(([id, d]) => __fakeFS.put(id, { _d: JSON.stringify(d), _ts: Date.now() }), [NSL + 'live_' + name, d]);
    await put('ก_active', mkDoc('ก_active'));
    await put('ข_stale', mkDoc('ข_stale', { ts: now - 120e3 }));
    await put('ค_done', mkDoc('ค_done', { state: 'done', ts: now - 60e3, attemptId: 'attX', usedSeconds: 700, score: 4, scoreTotal: 8 }));
    await put('ง_old', mkDoc('ง_old', { ts: now - 7 * 3600e3 }));
    await put('จ_olddone', mkDoc('จ_olddone', { state: 'done', ts: now - 3 * 3600e3, attemptId: 'attY' }));
    await put('ฉ_away', mkDoc('ฉ_away', { state: 'away', awaySince: now - 70e3, ts: now - 3e3, examTitle: 'ชุดจำลอง ฉ_away' }));
    await T.evaluate(() => navigate('admin')); await T.waitForTimeout(900);
    const ban = await T.evaluate(() => ({ disp: getComputedStyle(document.getElementById('adminLiveBanner')).display, txt: document.getElementById('adminLiveBanner').innerText.replace(/\s+/g, ' '), chip: document.getElementById('adminLiveChip').innerText }));
    check('liveView: ครู (หน้า Admin) → แบนเนอร์เขียว "2 คนกำลังทำข้อสอบอยู่" (active + away; ไม่นับ ขาดการเชื่อมต่อ/ส่งแล้ว/เก่า) + ชิปที่เมนู', ban.disp === 'flex' && /2 คนกำลังทำข้อสอบอยู่/.test(ban.txt) && ban.chip === '2 คนกำลังทำ', JSON.stringify(ban));
    await T.evaluate(() => navigate('admin_live')); await T.waitForTimeout(700);
    const pg = await T.evaluate(() => ({ cards: [...document.querySelectorAll('#liveList [data-lv-card]')].map(c => c.dataset.lvCard + ':' + c.dataset.status), txt: document.getElementById('liveList').innerText.replace(/\s+/g, ' '), rem: document.querySelector('[data-lv-card$="ก_active"] [data-lv="rem"]')?.textContent, remStale: document.querySelector('[data-lv-card$="ข_stale"] [data-lv="rem"]')?.parentElement.textContent }));
    check('liveView: ครูเห็นการ์ดเฉพาะที่ยังไม่หมดอายุ (active/stale/done/away) — ซ่อน active เก่าเกิน 6 ชม. และ done เกิน 2 ชม.', pg.cards.length === 4 && pg.cards.some(c => /ก_active:active/.test(c)) && pg.cards.some(c => /ข_stale:stale/.test(c)) && pg.cards.some(c => /ค_done:done/.test(c)) && pg.cards.some(c => /ฉ_away:away/.test(c)) && !/ง_old|จ_olddone/.test(pg.cards.join()), JSON.stringify(pg.cards));
    const remSec = (t) => { const m = /(\d+):(\d+)/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : -1; };
    check('liveView: เวลาที่เหลือคำนวณจาก startedAt/durSec/pauseOffset (900 − (600 − 60) = 360 วิ ±3) และเดินต่อทุกวินาที', Math.abs(remSec(pg.rem) - 360) <= 3, pg.rem);
    await T.waitForTimeout(2100);
    check('liveView: นาฬิกาเดินลงเอง (ผ่าน ~2 วิ ลดลง ≥ 2)', remSec(await T.evaluate(() => document.querySelector('[data-lv-card$="ก_active"] [data-lv="rem"]').textContent)) <= remSec(pg.rem) - 2, '');
    check('liveView: ขาดการเชื่อมต่อ (ไม่ได้ยินเกิน 45 วิ) → ป้ายเทา + เวลาเป็นค่าประมาณ (~)', /ขาดการเชื่อมต่อ/.test(pg.txt) && /ประมาณการ/.test(pg.txt) && /~/.test(pg.remStale || ''), (pg.remStale || '') + ' | ' + pg.txt.slice(0, 100));
    check('liveView: ออกจากแอป → ป้ายเหลือง + บอกว่าเวลายังเดินอยู่', /ออกจากแอป \(พับ\/ล็อกจอ\)/.test(pg.txt) && /ยังเดินอยู่/.test(pg.txt), '');
    check('liveView: การ์ดแสดงข้อปัจจุบัน/ถูก/ผิด/ผังรายข้อ/ข้อที่ใช้เวลานานสุด/จังหวะเวลา', /ถูก ✓/.test(pg.txt) && /ผิด ✗/.test(pg.txt) && /ภาพรวมรายข้อ/.test(pg.txt) && /ข้อที่ใช้เวลานานสุด/.test(pg.txt) && /จังหวะเวลา/.test(pg.txt), pg.txt.slice(0, 200));
    const pills = await T.evaluate(() => { const c = document.querySelector('[data-lv-card$="ก_active"]'); return { ok: c.querySelectorAll('.lvPill.ok').length, bad: c.querySelectorAll('.lvPill.bad').length, cur: c.querySelectorAll('.lvPill.cur').length, unsure: c.querySelectorAll('.lvPill sup').length, total: c.querySelectorAll('.lvPill').length }; });
    check('liveView: ผังรายข้อ: เขียว 2 / แดง 1 / ข้อปัจจุบัน 1 / ไม่แน่ใจ 1 / ทั้งหมด 8', JSON.stringify(pills) === JSON.stringify({ ok: 2, bad: 1, cur: 1, unsure: 1, total: 8 }), JSON.stringify(pills));
    // ลบรายการ stale → ลบ doc จริง
    await T.evaluate(() => document.querySelector('[data-lv-del$="ข_stale"]').click()); await T.waitForTimeout(400);
    check('liveView: ครูกด "ลบรายการนี้" (ขาดการเชื่อมต่อ) → การ์ดหาย + เอกสารถูกลบจาก cloud', !(await T.evaluate((id) => __fakeFS.get(id), NSL + 'live_ข_stale')) && !(await T.evaluate(() => document.querySelector('[data-lv-card$="ข_stale"]'))), '');
    // เรียลไทม์: เด็กใหม่โผล่ / เอกสารถูกลบแล้วหาย
    await put('ช_new', mkDoc('ช_new', { ts: Date.now() })); await T.waitForTimeout(600);
    check('liveView: เรียลไทม์ — เอกสารใหม่โผล่เป็นการ์ดเองโดยไม่ต้องรีเฟรช', !!(await T.evaluate(() => document.querySelector('[data-lv-card$="ช_new"]'))), '');
    await T.evaluate((id) => __fakeFS.del(id), NSL + 'live_ช_new'); await T.waitForTimeout(600);
    check('liveView: เรียลไทม์ — เอกสารถูกลบ → การ์ดหายเอง', !(await T.evaluate(() => document.querySelector('[data-lv-card$="ช_new"]'))), '');
    // สถานะเปลี่ยนตามเวลา: active → ขาดการเชื่อมต่อ เองเมื่อเงียบเกิน 45 วิ
    await put('ซ_aging', mkDoc('ซ_aging', { ts: Date.now() - 43e3 })); await T.waitForTimeout(500);
    const before = await T.evaluate(() => document.querySelector('[data-lv-card$="ซ_aging"]').dataset.status);
    await T.waitForTimeout(3300);
    const after = await T.evaluate(() => document.querySelector('[data-lv-card$="ซ_aging"]').dataset.status);
    check('liveView: เงียบเกิน 45 วิ → การ์ดเปลี่ยนจาก active เป็น stale เอง (ไม่ต้องมีข้อมูลใหม่)', before === 'active' && after === 'stale', before + '→' + after);
    // ออกจากหน้า admin/admin_live/หน้าแรก → หยุดฟัง (v48.81p: หน้าแรกของครูฟังด้วย จึงทดสอบด้วยหน้าสถิติ)
    await T.evaluate(() => navigate('stats')); await T.waitForTimeout(300);
    await put('ฌ_after', mkDoc('ฌ_after', { ts: Date.now() })); await T.waitForTimeout(500);
    check('liveView: ออกไปหน้าอื่น (ไม่ใช่ admin/admin_live/หน้าแรก) → หยุดฟังและเคลียร์ (ไม่โหลดเอกสารสดเมื่อไม่ได้ดู)', (await T.evaluate(() => LiveView._docs.size)) === 0, '');
    // หน้าว่าง
    await T.evaluate(() => { Object.keys(__fakeFS.all()).filter(k => k.includes('_live_')).forEach(k => __fakeFS.del(k)); navigate('admin_live'); }); await T.waitForTimeout(600);
    check('liveView: ไม่มีใครทำข้อสอบ → หน้าว่าง "ตอนนี้ไม่มีใครกำลังทำข้อสอบ" และแบนเนอร์ซ่อน', /ตอนนี้ไม่มีใครกำลังทำข้อสอบ/.test(await T.evaluate(() => document.getElementById('liveList').innerText)), '');
    await T.evaluate(() => navigate('admin')); await T.waitForTimeout(500);
    check('liveView: แบนเนอร์ซ่อนเมื่อไม่มีใครทำ + ชิปที่เมนูซ่อน', (await T.evaluate(() => [getComputedStyle(document.getElementById('adminLiveBanner')).display, getComputedStyle(document.getElementById('adminLiveChip')).display].join())) === 'none,none', '');
    // มือถือ 390: ไม่ล้นจอ
    await put('ฎ_m', mkDoc('ฎ_m', { ts: Date.now(), nos: Array.from({ length: 50 }, (_, i) => i + 1), ok: [1, 2, 3], bad: [4], ans: [1, 2, 3, 4, 5] }));
    // v48.80p: จัดกระชับ — เด็ก 1 คน 50 ข้อ ต้องอยู่ในจอเดียว ไม่ต้องเลื่อนขึ้นลง (จอ Mac 1470×744 / iPad แนวนอน 1180×820 / มือถือ 390×844)
    const fit = async (w, h) => { await T.setViewportSize({ width: w, height: h }); await T.evaluate(() => navigate('admin_live')); await T.waitForTimeout(600); return T.evaluate(() => ({ bottom: Math.round(document.querySelector('#liveList [data-lv-card]:last-child').getBoundingClientRect().bottom + scrollY), ih: innerHeight, ow: document.documentElement.scrollWidth - innerWidth, cards: document.querySelectorAll('#liveList [data-lv-card]').length })); };
    const f1 = await fit(1470, 744), f2 = await fit(1180, 820), f3 = await fit(390, 844);
    check('liveView: จอ Mac 1470×744 — หน้าดูสด (50 ข้อ) พอดีจอเดียว ไม่ต้องเลื่อนขึ้นลง', f1.cards === 1 && f1.bottom <= f1.ih && f1.ow <= 0, JSON.stringify(f1));
    check('liveView: iPad แนวนอน 1180×820 — พอดีจอเดียว', f2.bottom <= f2.ih && f2.ow <= 0, JSON.stringify(f2));
    check('liveView: มือถือ 390×844 — พอดีจอเดียวและไม่ล้นจอแนวนอน', f3.bottom <= f3.ih && f3.ow <= 0, JSON.stringify(f3));
    const ov = f3.ow;
    // นักเรียนเข้า admin_live ไม่ได้
    const S = await openAs(ctx, 'student', 'ณนนท์', errs);
    await S.evaluate(() => navigate('admin_live')); await S.waitForTimeout(400);
    check('liveView: นักเรียนเปิดหน้าดูสดไม่ได้ → เด้งกลับหน้าแรก และไม่ฟังเอกสารสด', (await S.evaluate(() => [window._currentPage, LiveView._docs.size].join())) === 'home,0', await S.evaluate(() => window._currentPage));
    check('liveView: ไม่มี error ในหน้า (ฝั่งครู)', errs.length === 0, JSON.stringify(errs));
    await ctx.close();
  }

  // ── 7) (v48.81p) กล่อง "กำลังทำข้อสอบ" สดบนหน้าแรกของครู ──
  {
    const errs = []; const ctx = await newCtx();
    const T = await openAs(ctx, 'teacher', 'Admin', errs);
    const now = await T.evaluate(() => Date.now());
    const mk = (name, over) => ({ v: 1, name, mode: 'timed', examId: 'e1', examTitle: 'ชุดหน้าแรก ' + name, subject: 'คณิตศาสตร์', examType: 'mc', weighted: false, startedAt: now - 600e3, pauseOffset: 60, durSec: 900, quota: 0, cur: 4, nos: [1, 2, 3, 4, 5, 6, 7, 8], ans: [1, 2, 3], ok: [1, 2], bad: [3], nk: [], free: [], unsure: [], skipped: [], changes: 0, score: 2, scoreTotal: 8, qElapsed: {}, state: 'active', awaySince: null, ts: Date.now(), ...over });
    const put = (name, d) => T.evaluate(([id, d]) => __fakeFS.put(id, { _d: JSON.stringify(d), _ts: Date.now() }), [NSL + 'live_' + name, d]);
    const box = () => T.evaluate(() => { const b = document.getElementById('homeLiveBox'); return b ? { items: b.querySelectorAll('.hlItem').length, txt: b.innerText.replace(/\s+/g, ' '), inCard: !!b.closest('#whoopSection'), shown: getComputedStyle(b).display !== 'none' } : null; });
    await T.evaluate(() => navigate('home')); await T.waitForTimeout(700);
    const b0 = await box();
    check('homeLive: ไม่มีใครทำข้อสอบ → หน้าแรกครูไม่มีกล่องสด (ช่องว่าง/ซ่อน)', b0 && b0.items === 0 && !b0.shown, JSON.stringify(b0));
    await put('ณนนท์', mk('ณนนท์')); await T.waitForTimeout(700);
    const b1 = await box();
    check('homeLive: เด็กเริ่มทำ → กล่องโผล่เองในการ์ดสมาชิก (ไม่ต้องรีเฟรช) พร้อมชื่อ/ชุด/ข้อ/ถูกผิด/เวลาที่เหลือ', b1.items === 1 && b1.inCard && b1.shown && /ณนนท์ กำลังทำข้อสอบ/.test(b1.txt) && /ชุดหน้าแรก ณนนท์/.test(b1.txt) && /ข้อ 4\/8/.test(b1.txt) && /✓2 ✗1/.test(b1.txt) && /เหลือ/.test(b1.txt) && /ดูสด/.test(b1.txt), JSON.stringify(b1));
    const t1 = await T.evaluate(() => document.querySelector('#homeLiveBox [data-lv="rem"]').textContent);
    await T.waitForTimeout(2100);
    const t2 = await T.evaluate(() => document.querySelector('#homeLiveBox [data-lv="rem"]').textContent);
    const sec = (t) => { const m = /(\d+):(\d+)/.exec(t); return m ? +m[1] * 60 + +m[2] : -1; };
    check('homeLive: เวลาที่เหลือในกล่องเดินเองทุกวินาที', sec(t2) <= sec(t1) - 2 && Math.abs(sec(t1) - 360) <= 3, t1 + ' → ' + t2);
    await T.evaluate(() => renderHome()); await T.waitForTimeout(200);
    check('homeLive: หน้าแรกถูก render ใหม่ (soft refresh) → กล่องยังอยู่', (await box()).items === 1, '');
    await T.evaluate(() => [...document.querySelectorAll('#whoopSection button')].find(b => b.textContent.trim() === 'Tester').click()); await T.waitForTimeout(300);
    check('homeLive: กดแท็บสมาชิกคนอื่น → กล่องยังอยู่ (แสดงทุกคนที่กำลังทำ ไม่ขึ้นกับแท็บที่เลือก)', (await box()).items === 1, JSON.stringify(await box()));
    await put('Tester', mk('Tester', { state: 'away', awaySince: Date.now() - 30e3, mode: 'practice', durSec: 0 })); await T.waitForTimeout(700);
    const b2 = await box();
    check('homeLive: 2 คนพร้อมกัน → 2 แถว; คนที่พับแอป → เหลือง "ออกจากแอป" + โหมดไม่จับเวลาแสดง "ใช้ไป"', b2.items === 2 && /Tester ออกจากแอป/.test(b2.txt) && /ใช้ไป/.test(b2.txt) && (await T.evaluate(() => document.querySelectorAll('#homeLiveBox .hlItem.away').length)) === 1, JSON.stringify(b2));
    await put('ค_stale', mk('ค_stale', { ts: Date.now() - 120e3 }));
    await put('ง_done', mk('ง_done', { state: 'done', attemptId: 'attZ' })); await T.waitForTimeout(700);
    check('homeLive: ขาดการเชื่อมต่อ/ส่งแล้ว → ไม่แสดงในกล่องหน้าแรก (กันขึ้นค้าง)', (await box()).items === 2 && !/ค_stale|ง_done/.test((await box()).txt), JSON.stringify(await box()));
    await put('จ_3', mk('จ_3')); await T.waitForTimeout(700);
    const b3 = await box();
    check('homeLive: เกิน 2 คน → แสดง 2 แถว + "อีก 1 คนกำลังทำข้อสอบ"', b3.items === 2 && /อีก 1 คนกำลังทำข้อสอบ/.test(b3.txt), JSON.stringify(b3));
    await T.evaluate((ids) => ids.forEach(id => __fakeFS.del(id)), [NSL + 'live_จ_3', NSL + 'live_Tester']); await T.waitForTimeout(700);
    check('homeLive: เด็กส่ง/ออก (เอกสารถูกลบ) → แถวหายเอง', (await box()).items === 1, JSON.stringify(await box()));
    await T.evaluate(() => document.querySelector('#homeLiveBox .hlItem').click()); await T.waitForTimeout(500);
    check('homeLive: กดกล่อง → เข้าหน้าดูสด (admin_live) ทันที', (await T.evaluate(() => window._currentPage)) === 'admin_live', await T.evaluate(() => window._currentPage));
    // มือถือ 390: กล่องลงบรรทัดใหม่เต็มกว้าง ไม่ล้นจอ
    await T.setViewportSize({ width: 390, height: 844 });
    await T.evaluate(() => navigate('home')); await T.waitForTimeout(700);
    const mob = await T.evaluate(() => { const b = document.getElementById('homeLiveBox'); const r = b.getBoundingClientRect(); const it = b.querySelector('.hlItem').getBoundingClientRect(); const card = document.getElementById('whoopSection').getBoundingClientRect(); const go = b.querySelector('.hlItem .tm').getBoundingClientRect(); return { ow: document.documentElement.scrollWidth - innerWidth, w: Math.round(r.width), items: b.querySelectorAll('.hlItem').length, itemRight: Math.round(it.right), goRight: Math.round(go.right), cardRight: Math.round(card.right) }; });
    check('homeLive: มือถือ 390px → กล่องเต็มกว้างใต้คำคม อยู่ในขอบการ์ด (เห็นเวลาที่เหลือครบ) ไม่ล้นจอ', mob.items === 1 && mob.ow <= 0 && mob.w >= 280 && mob.itemRight <= mob.cardRight && mob.goRight <= mob.cardRight, JSON.stringify(mob));
    // นักเรียน: ไม่มีกล่อง ไม่ฟัง
    const S = await openAs(ctx, 'student', 'ณนนท์', errs);
    await S.evaluate(() => navigate('home')); await S.waitForTimeout(700);
    check('homeLive: นักเรียนหน้าแรก → ไม่มีกล่องสด และไม่ฟังเอกสารสด', (await S.evaluate(() => [document.querySelectorAll('#homeLiveBox .hlItem').length, LiveView._docs.size].join())) === '0,0', '');
    check('homeLive: ไม่มี error ในหน้า', errs.length === 0, JSON.stringify(errs));
    await ctx.close();
  }
}

// ─────────────────────────────────────────────────────────────────
// Section: hardMode (v48.82p/v48.83p → production v48.66) — โหมดยาก "ซ่อนตัวเลือก": PDF โหมดยาก + พิมพ์คำตอบเทียบ hardAnswer, ปุ่ม "ไม่มีคำตอบ",
// ข้อรอตรวจ (counted:false), ครูตรวจเอง, คำนวณใหม่, จุดอ่อน (ผิดไม่สร้าง), สถิติ "(hard mode)", resume, หน้ากรอกเฉลย
// ─────────────────────────────────────────────────────────────────
currentSection = 'hardMode';
{
  const HM_FILE = 'index.html';
  const hq = (id, no, correct, hard) => ({ id, no, number: no, page: 1, correct, choices: { A: 'a', B: 'b', C: 'c', D: 'd' }, ...(hard != null ? { hardAnswer: hard } : {}) });
  const cacheH = () => baseCache({
    exams: [
      mkExam('h1', 'ชุดยาก', 'คณิตศาสตร์', { questionCount: 5, durationSeconds: 600, pdfUrl: 'https://x/q.pdf', hardPdfUrl: 'https://x/hard.pdf' }),
      mkExam('n1', 'ชุดปกติ', 'คณิตศาสตร์', { questionCount: 1, pdfUrl: 'https://x/n.pdf' }),
    ],
    questions: { h1: [hq('q1', 1, 'A', '12'), hq('q2', 2, 'B', '1/2|0.5'), hq('q3', 3, 'C', 'ไม่มี'), hq('q4', 4, 'D'), hq('q5', 5, 'A', '45')], n1: mkQ() },
    members: [{ pin: '311257', name: 'ณนนท์' }],
  });
  const stubPdf = (page) => page.evaluate(() => { document.getElementById('offlineBanner')?.remove(); window.__pdfUrls = []; PdfViewer.create = () => ({ loadUrl: async (u) => { window.__pdfUrls.push(u); }, setPage() {}, destroy() {} }); window.confirm = () => true; MemeScore.show = (a, b, cb) => { if (cb) cb(); }; });
  const key = (page, t) => page.evaluate((t) => { [...document.querySelectorAll('#takeChoices .numKeypadBtn')].find(b => b.textContent === t).click(); }, t);
  const disp = (page) => page.evaluate(() => document.querySelector('#takeChoices .hardAnsInput').value);
  const nextQ = (page) => page.click('#takeNextBtn');

  // 1) ตัวเทียบคำตอบ
  {
    const { ctx, page } = await newSeededPage({ file: HM_FILE, cache: cacheH() });
    const r = await page.evaluate(() => [
      isAnswerCorrect('๑๒', '12', 'hard'), isAnswerCorrect(' 1 2 ', '12', 'hard'), isAnswerCorrect('0.50', '0.5', 'hard'), isAnswerCorrect('07', '7', 'hard'),
      isAnswerCorrect('−5', '-5', 'hard'), isAnswerCorrect('1,000', '1000', 'hard'), isAnswerCorrect('0.5', '1/2|0.5', 'hard'), isAnswerCorrect('1/2', '1/2|0.5', 'hard'),
      isAnswerCorrect('2/4', '1/2', 'hard'), isAnswerCorrect('', '12', 'hard'), isAnswerCorrect('12', '', 'hard'), isAnswerCorrect('NONE', 'ไม่มี', 'hard'),
      isAnswerCorrect('NONE', 'none', 'hard'), isAnswerCorrect('NONE', '∅', 'hard'), isAnswerCorrect('-', 'ไม่มี', 'hard'), isAnswerCorrect('NONE', '0', 'hard'),
      isAnswerCorrect('13', '12', 'hard'), isAnswerCorrect('A', 'A', 'mc'), isAnswerCorrect('12', '012', 'fillblank-num')]);
    const exp = [true, true, true, true, true, true, true, true, false, false, false, true, true, true, false, false, false, true, true];
    check('hardMode: ตัวเทียบคำตอบ — เลขไทย/ช่องว่าง/0.50=0.5/07=7/ลบทุกแบบ/ลูกน้ำพันหลัก/หลายแบบด้วย | /เศษส่วนไม่เทียบค่า/ว่าง=ผิด/"ไม่มีคำตอบ"/"-" ไม่ใช่ไม่มีคำตอบ; โหมดเดิมไม่เปลี่ยน', JSON.stringify(r) === JSON.stringify(exp), JSON.stringify(r));
    await ctx.close();
  }

  // 2) หน้าเริ่มทำ: สวิตช์เฉพาะชุดที่มี PDF โหมดยาก
  {
    const { ctx, page } = await newSeededPage({ file: HM_FILE, cache: cacheH(), role: 'student', name: 'ณนนท์' });
    await page.evaluate(() => navigate('exam', { id: 'n1' })); await page.waitForTimeout(200);
    check('hardMode: ชุดที่ไม่มี PDF โหมดยาก → หน้าเริ่มทำไม่มีสวิตช์ (เหมือนเดิม)', !(await page.$('#examHardToggle')), '');
    await page.evaluate(() => navigate('exam', { id: 'h1' })); await page.waitForTimeout(200);
    await page.click('#examHardToggleRow');
    const st = await page.evaluate(() => ({ on: document.getElementById('examHardToggle').checked, row: document.getElementById('examHardToggleRow').classList.contains('on'), half: document.getElementById('examStartHalfBtn').disabled, t: document.getElementById('examStartBtn').textContent }));
    check('hardMode: เปิดสวิตช์ → ปุ่มจับเวลา/ฝึกซ้อมขึ้น "โหมดยาก", ปุ่มคนละครึ่งปิด', st.on && st.row && st.half && /โหมดยาก/.test(st.t), JSON.stringify(st));
    await stubPdf(page);
    await page.click('#examStartBtn'); await page.waitForTimeout(600);
    check('hardMode: กดเริ่ม (สวิตช์เปิด) → เข้าหน้าทำข้อสอบด้วย hard:true', (await page.evaluate(() => [window._currentPage, !!(window._currentParams && window._currentParams.hard)].join())) === 'take,true', '');
    await ctx.close();
  }

  // 3) ทำข้อสอบโหมดยาก (นักเรียน) → ส่ง → ผลสอบ
  {
    const errs = [];
    const { ctx, page } = await newSeededPage({ file: HM_FILE, cache: cacheH(), role: 'student', name: 'ณนนท์' });
    page.on('pageerror', e => errs.push(e.message));
    await stubPdf(page);
    await page.evaluate(() => navigate('take', { id: 'h1', takerName: 'ณนนท์', hard: true })); await page.waitForTimeout(500);
    if (await page.$('.takeOverlay button[data-val="good"]')) await page.click('.takeOverlay button[data-val="good"]');
    await page.waitForTimeout(400);
    const ui = await page.evaluate(() => ({ title: document.getElementById('takeExamTitle').textContent, pdf: window.__pdfUrls, keys: [...document.querySelectorAll('#takeChoices .numKeypadBtn')].map(b => b.textContent), none: !!document.querySelector('#takeChoices .hardNoneBtn'), choices: document.querySelectorAll('#takeChoices .choice').length }));
    check('hardMode: หน้าทำ — หัว [โหมดยาก], โหลด PDF โหมดยาก (ไม่ใช่ไฟล์เดิม), ไม่มีตัวเลือก ก-ง, แป้นมี . / − ⌫ ล้าง + ปุ่มไม่มีคำตอบ', /^\[โหมดยาก\]/.test(ui.title) && ui.pdf.includes('https://x/hard.pdf') && !ui.pdf.includes('https://x/q.pdf') && ui.choices === 0 && ['.', '/', '−', '⌫', 'ล้าง', '0'].every(k => ui.keys.includes(k)) && ui.none, JSON.stringify(ui));
    await key(page, '1'); await key(page, '2');
    check('hardMode: พิมพ์ผ่านแป้น → ช่องแสดง 12 และปุ่มเลขข้อขึ้นว่าตอบแล้ว', (await disp(page)) === '12' && (await page.evaluate(() => document.querySelectorAll('#takeNums button')[0].style.background)).length > 0, await disp(page));
    await nextQ(page);
    await key(page, '−'); await key(page, '1'); await key(page, '−');
    check('hardMode: เครื่องหมายลบใส่ได้เฉพาะตัวแรก', (await disp(page)) === '-1', await disp(page));
    await key(page, 'ล้าง'); await key(page, '1'); await key(page, '/'); await key(page, '2');
    await nextQ(page);
    await page.click('#takeChoices .hardNoneBtn');
    const n1 = await page.evaluate(() => ({ v: document.querySelector('#takeChoices .hardAnsInput').value, on: document.querySelector('#takeChoices .hardNoneBtn').classList.contains('on'), dim: document.querySelector('#takeChoices .numKeypad').classList.contains('isNone') }));
    check('hardMode: กด "ไม่มีคำตอบ" → ช่องแสดง ∅ ไม่มีคำตอบ ปุ่มเป็นสถานะกด แป้นตัวเลขจาง', n1.v === '∅ ไม่มีคำตอบ' && n1.on && n1.dim, JSON.stringify(n1));
    await key(page, '5');
    check('hardMode: จาก "ไม่มีคำตอบ" กดเลข → เริ่มพิมพ์ใหม่ (5)', (await disp(page)) === '5', await disp(page));
    await key(page, '⌫'); await page.click('#takeChoices .hardNoneBtn'); await page.click('#takeChoices .hardNoneBtn'); await page.click('#takeChoices .hardNoneBtn');
    check('hardMode: กดซ้ำสลับเปิด/ปิด แล้วเปิดค้าง = ไม่มีคำตอบ', (await disp(page)) === '∅ ไม่มีคำตอบ', await disp(page));
    await nextQ(page);
    await key(page, '7'); await nextQ(page); // ข้อ 4 ยังไม่มีเฉลยโหมดยาก → รอตรวจ; ข้อ 5 ปล่อยว่าง
    await page.evaluate(() => { window.__subTry = 1; }); await page.click('#takeSubmitBtn'); await page.waitForTimeout(400);
    await page.evaluate(() => { document.querySelector('body > div[style*="fixed"] button[data-val="ok"]')?.click(); }); await page.waitForTimeout(300);
    await page.evaluate(() => { document.querySelector('[data-n="3"]')?.click(); document.querySelector('#_predConfirm')?.click(); }); await page.waitForTimeout(900);
    const att = await page.evaluate(() => { const a = Store.load().attempts.find(x => x.examId === 'h1'); return a && { id: a.id, hard: a.hardMode, type: a.examType, score: a.score, total: a.total, pq: a.perQuestion.map(p => [p.no, p.chosen, p.correct, p.isCorrect, p.counted, !!p.pending]) }; });
    check('hardMode: ส่งแล้ว → ผลสอบ hardMode/examType hard, เฉลยที่บันทึก = hardAnswer, ไม่มีคำตอบเก็บเป็น NONE', att && att.hard === true && att.type === 'hard' && JSON.stringify(att.pq[0]) === JSON.stringify([1, '12', '12', true, true, false]) && att.pq[1][3] === true && att.pq[2][1] === 'NONE' && att.pq[2][3] === true, JSON.stringify(att));
    check('hardMode: ข้อที่ยังไม่มีเฉลย = รอตรวจ (counted:false, pending) ไม่นับคะแนนและคะแนนเต็ม → 3/4', att && JSON.stringify(att.pq[3].slice(3)) === JSON.stringify([false, false, true]) && att.score === 3 && att.total === 4 && att.pq[4][3] === false && att.pq[4][4] === true, JSON.stringify(att && [att.score, att.total, att.pq[3], att.pq[4]]));
    const weak = await page.evaluate(() => WeaknessTracker.getActiveWeaknessesForUser('ณนนท์').map(w => w.questionNo));
    check('hardMode: ข้อที่ผิด/ข้าม/รอตรวจในโหมดยากไม่สร้างจุดอ่อนใหม่', weak.length === 0, JSON.stringify(weak));
    check('hardMode: ไม่มี error ในหน้า (ทำข้อสอบ)', errs.length === 0, JSON.stringify(errs));
    // จุดอ่อนเดิม: ถูกในโหมดยากช่วยปลดได้
    await page.evaluate(() => { WeaknessTracker.updateWeaknessAfterSubmit({ examId: 'h1', examTitle: 'ชุดยาก', examSubject: 'คณิตศาสตร์', takerName: 'ณนนท์', submittedAt: '2026-01-01T00:00:00Z', perQuestion: [{ no: 1, isCorrect: false, chosen: 'B', correct: 'A', tags: [], subTags: [] }] }); });
    const before = await page.evaluate(() => WeaknessTracker.getActiveWeaknessesForUser('ณนนท์').length);
    await page.evaluate(() => WeaknessTracker.updateWeaknessAfterSubmit({ examId: 'h1', takerName: 'ณนนท์', hardMode: true, perQuestion: [{ no: 1, isCorrect: true, counted: true }, { no: 2, isCorrect: false, counted: true }] }));
    const after = await page.evaluate(() => WeaknessTracker.getActiveWeaknessesForUser('ณนนท์').map(w => w.questionNo));
    check('hardMode: ตอบถูกในโหมดยาก → ปลดจุดอ่อนเดิม (ข้อ 1) แต่ผิด (ข้อ 2) ไม่สร้างใหม่', before === 1 && after.length === 0, JSON.stringify([before, after]));
    // 4) หน้าทบทวน + ครูตรวจเอง + คำนวณใหม่ + สถิติ
    await page.evaluate(() => { sessionStorage.setItem('appSession', JSON.stringify({ role: 'teacher', name: 'Admin', ts: Date.now() })); });
    await page.evaluate((id) => navigate('review', { attemptId: id }), att.id); await page.waitForTimeout(500);
    const rv = await page.evaluate(() => ({ title: document.getElementById('reviewTitle').textContent, score: document.getElementById('reviewScore').textContent, ticks: document.querySelectorAll('#reviewQList .hardTick').length, txt: document.getElementById('reviewQList').innerText.replace(/\s+/g, ' ') }));
    check('hardMode: หน้าทบทวน (ครู) — "(hard mode)", คะแนนบอกรอตรวจ, แสดงที่ตอบ/เฉลยเป็นข้อความ (∅ ไม่มีคำตอบ, ยังไม่มีเฉลย, รอตรวจ) + ปุ่มตรวจเอง', /\(hard mode\)/.test(rv.title) && /3\/4/.test(rv.score) && /รอตรวจ 1 ข้อ/.test(rv.score) && rv.ticks === 5 && /∅ ไม่มีคำตอบ/.test(rv.txt) && /ยังไม่มีเฉลย/.test(rv.txt) && /รอตรวจ/.test(rv.txt), JSON.stringify(rv).slice(0, 400));
    const tick = (no, v) => page.evaluate(([no, v]) => document.querySelector(`#reviewQList .hardTick[data-tick-no="${no}"] button[data-v="${v}"]`).click(), [no, v]);
    const sc = () => page.evaluate((id) => { const a = Store.load().attempts.find(x => x.id === id); return [a.score, a.total, a.perQuestion.map(p => p.manual || '').join(',')]; }, att.id);
    await tick(4, 'ok'); await page.waitForTimeout(200);
    check('hardMode: ครูกด ✓ ข้อรอตรวจ → นับเป็นถูก คะแนน 4/5', JSON.stringify(await sc()) === JSON.stringify([4, 5, ',,,ok,']), JSON.stringify(await sc()));
    await tick(4, 'clr'); await page.waitForTimeout(200);
    check('hardMode: กดล้าง → กลับเป็นรอตรวจ คะแนน 3/4', JSON.stringify(await sc()) === JSON.stringify([3, 4, ',,,,']), JSON.stringify(await sc()));
    await tick(1, 'bad'); await page.waitForTimeout(200);
    check('hardMode: ครูกด ✗ ข้อที่ระบบให้ถูก → 2/4 และป้าย "ครูตรวจ: ผิด"', JSON.stringify(await sc()) === JSON.stringify([2, 4, 'bad,,,,']) && /ครูตรวจ: ผิด/.test(await page.evaluate(() => document.getElementById('reviewQList').innerText)), JSON.stringify(await sc()));
    await page.evaluate(() => { const s = Store.load(); s.questions.h1.find(q => q.id === 'q4').hardAnswer = '7'; Store.save(s); });
    await page.evaluate(() => document.getElementById('reviewRecalcBtn').click()); await page.waitForTimeout(600);
    check('hardMode: คำนวณคะแนนใหม่ — ใช้เฉลยโหมดยากปัจจุบัน (ข้อ 4 ได้เฉลยแล้วถูก) และคงคำตัดสินที่ครูตรวจเอง (ข้อ 1 ผิด) → 3/5', JSON.stringify(await sc()) === JSON.stringify([3, 5, 'bad,,,,']), JSON.stringify(await sc()));
    await page.evaluate(() => navigate('stats')); await page.waitForTimeout(600);
    check('hardMode: หน้าสถิติ — ชื่อชุดมี "(hard mode)"', /ชุดยาก \(hard mode\)/.test(await page.evaluate(() => document.getElementById('page-stats').innerText)), '');
    const shot = await page.evaluate((id) => { const m = buildAttemptSummary(Store.load().attempts.find(x => x.id === id), Store.load()); return [m.title, m.typeLabel, m.rows.find(r => r.no === 3).chosen]; }, att.id);
    check('hardMode: รูปสรุปผลสอบ — ชื่อ "(hard mode)", ประเภท "พิมพ์คำตอบเอง (โหมดยาก)", แสดงไม่มีคำตอบเป็นข้อความ', /\(hard mode\)/.test(shot[0]) && /โหมดยาก/.test(shot[1]) && shot[2] === '∅ ไม่มีคำตอบ', JSON.stringify(shot));
    // นักเรียนไม่เห็นปุ่มตรวจเอง
    await page.evaluate(() => { sessionStorage.setItem('appSession', JSON.stringify({ role: 'student', name: 'ณนนท์', ts: Date.now() })); });
    await page.evaluate((id) => navigate('review', { attemptId: id }), att.id); await page.waitForTimeout(400);
    check('hardMode: นักเรียนดูหน้าทบทวน → ไม่มีปุ่มตรวจเอง', (await page.evaluate(() => document.querySelectorAll('#reviewQList .hardTick').length)) === 0, '');
    await ctx.close();
  }

  // 5) ฝึกซ้อม + โหมดปกติไม่กระทบ + resume
  {
    const errs = [];
    const { ctx, page } = await newSeededPage({ file: HM_FILE, cache: cacheH(), role: 'student', name: 'ณนนท์' });
    page.on('pageerror', e => errs.push(e.message));
    await stubPdf(page);
    await page.evaluate(() => navigate('take', { id: 'h1', takerName: 'ณนนท์' })); await page.waitForTimeout(500);
    if (await page.$('.takeOverlay button[data-val="good"]')) await page.click('.takeOverlay button[data-val="good"]');
    await page.waitForTimeout(400);
    check('hardMode: ชุดเดียวกันเริ่มแบบปกติ → ตัวเลือก ก-ง + PDF เดิม (ไม่ใช่โหมดยาก)', (await page.evaluate(() => [document.querySelectorAll('#takeChoices .choice').length, window.__pdfUrls.includes('https://x/q.pdf'), !document.querySelector('#takeChoices .hardAnsInput')].join())) === '4,true,true', '');
    await page.evaluate(() => { cleanupTake(); localStorage.removeItem('nanont:takeResume:ณนนท์'); navigate('take', { id: 'h1', takerName: 'ณนนท์', practice: true, hard: true }); }); await page.waitForTimeout(500);
    if (await page.$('.takeOverlay button[data-val="good"]')) await page.click('.takeOverlay button[data-val="good"]');
    await page.waitForTimeout(400);
    check('hardMode: ฝึกซ้อม + โหมดยาก → หัว [ฝึกซ้อม · โหมดยาก] + แป้นพิมพ์', (await page.evaluate(() => [/ฝึกซ้อม · โหมดยาก/.test(document.getElementById('takeExamTitle').textContent), !!document.querySelector('#takeChoices .hardAnsInput')].join())) === 'true,true', '');
    await key(page, '4'); await key(page, '2'); await page.waitForTimeout(1300);
    const rs = await page.evaluate(() => JSON.parse(localStorage.getItem('nanont:takeResume:ณนนท์') || 'null'));
    check('hardMode: บันทึกทำค้างพร้อมธงโหมดยาก', rs && rs.hardMode === true && rs.practiceMode === true, JSON.stringify(rs && [rs.hardMode, rs.practiceMode]));
    await page.evaluate(() => { cleanupTake(); navigate('take', { id: 'h1', takerName: 'ณนนท์', practice: true, hard: true }); }); await page.waitForTimeout(500);
    const pop = !!(await page.$('#_resumeOverlay'));
    await page.evaluate(() => [...document.querySelectorAll('#_resumeOverlay button')].find(b => /ทำต่อ/.test(b.textContent)).click()); await page.waitForTimeout(400);
    check('hardMode: กลับมาทำต่อ (resume) โหมดเดิม → คำตอบเดิม 42 ยังอยู่ในโหมดยาก', pop && (await disp(page)) === '42', String(pop));
    await page.evaluate(() => { cleanupTake(); navigate('take', { id: 'h1', takerName: 'ณนนท์', practice: true }); }); await page.waitForTimeout(500);
    check('hardMode: ทำค้างโหมดยากแต่เริ่มแบบปกติ → ไม่เอาคำตอบโหมดยากมาปน (ถามก่อนเริ่มใหม่)', !(await page.$('#_resumeOverlay')) && (await page.evaluate(() => document.querySelectorAll('#takeChoices .choice').length)) === 4, '');
    // มือถือ 390
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => { cleanupTake(); localStorage.removeItem('nanont:takeResume:ณนนท์'); navigate('take', { id: 'h1', takerName: 'ณนนท์', hard: true }); }); await page.waitForTimeout(500);
    if (await page.$('.takeOverlay button[data-val="good"]')) await page.click('.takeOverlay button[data-val="good"]');
    await page.waitForTimeout(400);
    const mob = await page.evaluate(() => { const kp = document.querySelector('#takeChoices .numKeypad'); const nb = document.querySelector('#takeChoices .hardNoneBtn').getBoundingClientRect(); return { cols: getComputedStyle(kp).gridTemplateColumns.split(' ').length, ow: document.documentElement.scrollWidth - innerWidth, noneRight: Math.round(nb.right), w: innerWidth }; });
    check('hardMode: มือถือ 390px — แป้น 4 คอลัมน์ ปุ่มไม่มีคำตอบอยู่ในจอ ไม่ล้นแนวนอน', mob.cols === 4 && mob.ow <= 0 && mob.noneRight <= mob.w, JSON.stringify(mob));
    const fitM = await page.evaluate(() => { const r = document.querySelector('#takeChoices .hardNoneBtn').getBoundingClientRect(); const right = document.querySelector('#page-take .takeRight').getBoundingClientRect(); return { noneBottom: Math.round(r.bottom), rightBottom: Math.round(right.bottom), isHard: document.querySelector('#page-take .takeRoot').classList.contains('isHard'), body: document.body.classList.contains('takeHard') }; });
    check('hardMode: มือถือ — โซนล่างขยาย (isHard) จนปุ่มไม่มีคำตอบไม่ถูกตัด', fitM.isHard && fitM.body && fitM.noneBottom <= fitM.rightBottom, JSON.stringify(fitM));
    await page.evaluate(() => { window.confirm = () => true; document.getElementById('takeExitBtn').click(); }); await page.waitForTimeout(300);
    check('hardMode: ออกจากหน้าทำข้อสอบ → ล้างคลาสโหมดยากของหน้า (ปุ่มกระดาษทดกลับตำแหน่งเดิม)', !(await page.evaluate(() => document.body.classList.contains('takeHard'))), '');
    check('hardMode: ไม่มี error ในหน้า (ฝึกซ้อม/resume/มือถือ)', errs.length === 0, JSON.stringify(errs));
    await ctx.close();
  }

  // 6) หน้ากรอกเฉลย (ครู)
  {
    const errs = [];
    const { ctx, page } = await newSeededPage({ file: HM_FILE, cache: baseCache({ exams: [mkExam('e5', 'ชุดตั้งค่า', 'คณิตศาสตร์', { questionCount: 3, pdfUrl: 'https://x/a.pdf' })], questions: { e5: [hq('a1', 1, 'A'), hq('a2', 2, 'B'), hq('a3', 3, 'C')] } }), viewport: { width: 1180, height: 820 } });
    page.on('pageerror', e => errs.push(e.message));
    await page.evaluate(() => { PdfViewer.create = () => ({ loadUrl: async () => {}, setPage() {}, destroy() {} }); window.confirm = () => true; });
    await page.evaluate(() => navigate('admin_editor', { id: 'e5' })); await page.waitForTimeout(500);
    await page.evaluate(() => { document.getElementById('offlineBanner')?.remove(); const box = document.getElementById('editorHardBox'); if (!box.offsetParent) document.getElementById('editorSetHead').click(); box.open = true; });
    await page.waitForTimeout(150);
    const c0 = await page.evaluate(() => [document.getElementById('editorHardCount').textContent, document.querySelectorAll('#editorHardList input[data-hard-i]').length]);
    check('hardMode: หน้ากรอกเฉลยมีส่วน "โหมดยาก" — ตัวนับ "ยังไม่มี PDF · กรอกเฉลยแล้ว 0 / 3" + ช่องรายข้อ 3 ช่อง', /ยังไม่มี PDF/.test(c0[0]) && /0 \/ 3/.test(c0[0]) && c0[1] === 3, JSON.stringify(c0));
    await page.fill('#editorHardPaste', '12\n1/2|0.5\n');
    await page.click('#editorHardPasteBtn'); await page.waitForTimeout(150);
    await page.evaluate(() => document.querySelector('#editorHardList [data-hard-none="2"]').click());
    const vals = await page.evaluate(() => [...document.querySelectorAll('#editorHardList input[data-hard-i]')].map(i => i.value));
    check('hardMode: วางหลายข้อ (บรรทัดละข้อ) เติมตามลำดับ + ปุ่ม ∅ ตั้งข้อ 3 เป็น "ไม่มี"', JSON.stringify(vals) === JSON.stringify(['12', '1/2|0.5', 'ไม่มี']) && (await page.evaluate(() => window._editorDirty)) === true, JSON.stringify(vals));
    await page.fill('#editorHardPdfUrl', 'https://x/hard5.pdf'); await page.click('#editorHardPdfUrlBtn'); await page.waitForTimeout(150);
    await page.click('#editorSave'); await page.waitForTimeout(150);
    const saved = await page.evaluate(() => { const s = Store.load(); return [s.exams.find(e => e.id === 'e5').hardPdfUrl, s.questions.e5.map(q => q.hardAnswer), s.questions.e5.map(q => q.correct), document.getElementById('editorHardCount').textContent]; });
    check('hardMode: บันทึก → PDF โหมดยาก + เฉลยโหมดยากรายข้อลง store, เฉลย ก-ง เดิมไม่เปลี่ยน, ตัวนับครบ', saved[0] === 'https://x/hard5.pdf' && JSON.stringify(saved[1]) === JSON.stringify(['12', '1/2|0.5', 'ไม่มี']) && JSON.stringify(saved[2]) === JSON.stringify(['A', 'B', 'C']) && /PDF ✓/.test(saved[3]) && /3 \/ 3/.test(saved[3]), JSON.stringify(saved));
    check('hardMode: ไม่มี error ในหน้า (หน้ากรอกเฉลย)', errs.length === 0, JSON.stringify(errs));
    await ctx.close();
  }

  // 7) (v48.83p) ชุดประเภท "พิมพ์คำตอบ (โหมดยาก)" — โหมดยากอย่างเดียว เฉลยอยู่ใน q.correct
  {
    const errs = [];
    const hoCache = () => baseCache({
      exams: [mkExam('ho', 'ชุดพิมพ์ล้วน', 'คณิตศาสตร์', { questionCount: 3, durationSeconds: 600, examType: 'hard', pdfUrl: 'https://x/only.pdf' })],
      questions: { ho: [{ id: 'k1', no: 1, number: 1, page: 1, correct: '12' }, { id: 'k2', no: 2, number: 2, page: 1, correct: '1/2|0.5' }, { id: 'k3', no: 3, number: 3, page: 1, correct: '' }] },
      members: [{ pin: '311257', name: 'ณนนท์' }],
    });
    // 7a) หน้าสร้างข้อสอบ: ปุ่มประเภทที่ 3 → สร้างแบบไม่มีตัวเลือก
    const { ctx: c0, page: p0 } = await newSeededPage({ file: HM_FILE, cache: baseCache({ subjectTopics: { 'คณิตศาสตร์': [] } }) });
    p0.on('pageerror', e => errs.push(e.message));
    await p0.evaluate(() => navigate('admin_new')); await p0.waitForTimeout(300);
    const btns = await p0.evaluate(() => [...document.querySelectorAll('#newExamTypeBtns .examTypeBtn')].map(b => b.dataset.val));
    await p0.evaluate(() => { document.querySelector('#newExamTypeBtns .examTypeBtn[data-val="hard"]').click(); const sel = document.getElementById('newSubjectSelect'); sel.value = 'คณิตศาสตร์'; if (window._onNewSubjectChange) window._onNewSubjectChange('คณิตศาสตร์'); document.getElementById('newTitle').value = 'ชุดใหม่พิมพ์ล้วน'; document.getElementById('newQCount').value = '4'; const ph = document.getElementById('newCreatePlaceholder'); if (ph) ph.checked = true; });
    await p0.evaluate(() => document.getElementById('newCreateBtn').click()); await p0.waitForTimeout(400);
    const made = await p0.evaluate(() => { const e = (Store._cache.exams || []).find(x => x.title === 'ชุดใหม่พิมพ์ล้วน'); return e && { type: e.examType, qs: (Store._cache.questions[e.id] || []).map(q => [q.correct, !!q.choices]) }; });
    check('hardOnly: หน้าสร้างมีประเภทที่ 3 "พิมพ์คำตอบ" → สร้างชุด examType hard ไม่มีตัวเลือก เฉลยว่าง', JSON.stringify(btns) === JSON.stringify(['mc', 'fillblank-num', 'hard']) && made && made.type === 'hard' && made.qs.length === 4 && made.qs.every(x => x[0] === '' && !x[1]), JSON.stringify([btns, made]));
    await c0.close();
    // 7b) หน้ากรอกเฉลย: ช่องข้อความ + ∅ + ไม่มีส่วนพับโหมดยาก + ปุ่มลัด ก-ง ไม่ทำงาน
    const { ctx: c1, page: p1 } = await newSeededPage({ file: HM_FILE, cache: hoCache(), viewport: { width: 1180, height: 820 } });
    p1.on('pageerror', e => errs.push(e.message));
    await p1.evaluate(() => { PdfViewer.create = () => ({ loadUrl: async () => {}, setPage() {}, destroy() {} }); document.getElementById('offlineBanner')?.remove(); });
    await p1.evaluate(() => navigate('admin_editor', { id: 'ho' })); await p1.waitForTimeout(500);
    const ed = await p1.evaluate(() => ({ inputs: [...document.querySelectorAll('input[data-field="correctText"]')].map(i => i.value), btns: document.querySelectorAll('.correctBtns').length, hardBox: getComputedStyle(document.getElementById('editorHardBox')).display, badge: document.getElementById('editorTypeBadge').textContent }));
    check('hardOnly: หน้ากรอกเฉลย — ช่องเฉลยเป็นข้อความ (ค่าเดิม 12, 1/2|0.5) ไม่มีปุ่ม ก-ง, ไม่มีส่วนพับโหมดยาก, ป้ายประเภทพิมพ์คำตอบ', JSON.stringify(ed.inputs) === JSON.stringify(['12', '1/2|0.5', '']) && ed.btns === 0 && ed.hardBox === 'none' && /พิมพ์คำตอบ/.test(ed.badge), JSON.stringify(ed));
    await p1.fill('input[data-field="correctText"] >> nth=2', '−3/4');
    await p1.evaluate(() => { document.querySelectorAll('[data-field="correctNone"]')[0].click(); });
    await p1.evaluate(() => { document.activeElement && document.activeElement.blur(); document.dispatchEvent(new KeyboardEvent('keydown', { key: '2', code: 'Digit2', bubbles: true })); });
    await p1.click('#editorSave'); await p1.waitForTimeout(150);
    const sv = await p1.evaluate(() => Store.load().questions.ho.map(q => q.correct));
    check('hardOnly: พิมพ์เฉลยข้อความ + ∅ = "ไม่มี" + ปุ่มลัด 2 ไม่เปลี่ยนเฉลยเป็น B → บันทึกลง q.correct', JSON.stringify(sv) === JSON.stringify(['ไม่มี', '1/2|0.5', '−3/4']), JSON.stringify(sv));
    await c1.close();
    // 7c) หน้าเริ่มทำ + ทำข้อสอบ + จุดอ่อน
    const { ctx: c2, page: p2 } = await newSeededPage({ file: HM_FILE, cache: hoCache(), role: 'student', name: 'ณนนท์' });
    p2.on('pageerror', e => errs.push(e.message));
    await stubPdf(p2);
    await p2.evaluate(() => navigate('exam', { id: 'ho' })); await p2.waitForTimeout(200);
    const dt = await p2.evaluate(() => ({ toggle: !!document.getElementById('examHardToggle'), half: getComputedStyle(document.getElementById('examStartHalfBtn')).display, t: document.getElementById('examStartBtn').textContent }));
    check('hardOnly: หน้าเริ่มทำ — ไม่มีสวิตช์ ไม่มีปุ่มคนละครึ่ง ปุ่มเริ่มขึ้น "โหมดยาก"', !dt.toggle && dt.half === 'none' && /โหมดยาก/.test(dt.t), JSON.stringify(dt));
    await p2.click('#examStartBtn'); await p2.waitForTimeout(500);
    if (await p2.$('.takeOverlay button[data-val="good"]')) await p2.click('.takeOverlay button[data-val="good"]');
    await p2.waitForTimeout(400);
    check('hardOnly: หน้าทำ — PDF ไฟล์หลัก + แป้นพิมพ์ (ไม่มี ก-ง)', (await p2.evaluate(() => [window.__pdfUrls.includes('https://x/only.pdf'), !!document.querySelector('#takeChoices .hardAnsInput'), document.querySelectorAll('#takeChoices .choice').length, /^\[โหมดยาก\]/.test(document.getElementById('takeExamTitle').textContent)].join())) === 'true,true,0,true', '');
    await key(p2, '1'); await key(p2, '3'); await nextQ(p2); await key(p2, '.'); await key(p2, '5'); await nextQ(p2); await key(p2, '9');
    await p2.click('#takeSubmitBtn'); await p2.waitForTimeout(400);
    await p2.evaluate(() => { document.querySelector('body > div[style*="fixed"] button[data-val="ok"]')?.click(); }); await p2.waitForTimeout(300);
    await p2.evaluate(() => { document.querySelector('[data-n="1"]')?.click(); document.querySelector('#_predConfirm')?.click(); }); await p2.waitForTimeout(900);
    const at = await p2.evaluate(() => { const a = Store.load().attempts.find(x => x.examId === 'ho'); return a && { hard: a.hardMode, only: a.hardOnly, type: a.examType, score: a.score, total: a.total, pq: a.perQuestion.map(p => [p.chosen, p.isCorrect, p.counted]) }; });
    check('hardOnly: ส่งแล้ว → hardMode+hardOnly, เทียบกับ q.correct (13 ผิด, .5 = 0.5 ถูก), ข้อไม่มีเฉลย = รอตรวจ → 1/2', at && at.hard && at.only && at.type === 'hard' && at.score === 1 && at.total === 2 && JSON.stringify(at.pq) === JSON.stringify([['13', false, true], ['.5', true, true], ['9', false, false]]), JSON.stringify(at));
    const wk = await p2.evaluate(() => WeaknessTracker.getActiveWeaknessesForUser('ณนนท์').filter(w => w.examId === 'ho').map(w => w.questionNo));
    check('hardOnly: ข้อที่ผิดในชุดพิมพ์ล้วนสร้างจุดอ่อน (ข้อ 1) แต่ข้อรอตรวจไม่สร้าง', JSON.stringify(wk) === '[1]', JSON.stringify(wk));
    // 7d) โหมดแก้จุดอ่อน: แป้นพิมพ์ + ไม่มีคำตอบ
    await p2.evaluate(() => navigate('practice', { examId: 'ho' })); await p2.waitForTimeout(700);
    const pr = await p2.evaluate(() => ({ inp: !!document.querySelector('#pracChoices .hardAnsInput'), none: !!document.querySelector('#pracChoices .hardNoneBtn'), choices: document.querySelectorAll('#pracChoices .choice').length, confirmDis: document.getElementById('pracConfirmBtn').disabled }));
    check('hardOnly: แก้จุดอ่อน — แป้นพิมพ์ + ปุ่มไม่มีคำตอบ (ไม่มี ก-ง), ปุ่มยืนยันปิดจนพิมพ์', pr.inp && pr.none && pr.choices === 0 && pr.confirmDis, JSON.stringify(pr));
    await p2.evaluate(() => { const k = t => [...document.querySelectorAll('#pracChoices .numKeypadBtn')].find(b => b.textContent === t).click(); k('1'); k('2'); document.getElementById('pracConfirmBtn').click(); });
    await p2.waitForTimeout(300);
    const pf = await p2.evaluate(() => ({ fb: document.getElementById('pracFeedback').textContent, res: _pracState && _pracState.results[0] }));
    check('hardOnly: แก้จุดอ่อนพิมพ์ 12 ถูก → ✅ และผลเป็น correct', /ถูกต้อง/.test(pf.fb) && pf.res === 'correct', JSON.stringify(pf));
    // 7e) คำนวณใหม่ใช้ q.correct ปัจจุบัน
    await p2.evaluate(() => { _pracState && cleanupPractice(); sessionStorage.setItem('appSession', JSON.stringify({ role: 'teacher', name: 'Admin', ts: Date.now() })); const s = Store.load(); s.questions.ho.find(q => q.id === 'k3').correct = '9'; Store.save(s); });
    const aid = await p2.evaluate(() => Store.load().attempts.find(x => x.examId === 'ho' && x.hardOnly).id);
    await p2.evaluate((id) => navigate('review', { attemptId: id }), aid); await p2.waitForTimeout(500);
    await p2.evaluate(() => document.getElementById('reviewRecalcBtn').click()); await p2.waitForTimeout(600);
    check('hardOnly: คำนวณคะแนนใหม่ใช้เฉลยปัจจุบันใน q.correct (ข้อ 3 ได้เฉลย 9 → ถูก) → 2/3', JSON.stringify(await p2.evaluate((id) => { const a = Store.load().attempts.find(x => x.id === id); return [a.score, a.total]; }, aid)) === '[2,3]', '');
    await c2.close();
    // 7f) บันทึกย้อนหลัง
    const { ctx: c3, page: p3 } = await newSeededPage({ file: HM_FILE, cache: hoCache() });
    p3.on('pageerror', e => errs.push(e.message));
    await p3.evaluate(() => { document.getElementById('offlineBanner')?.remove(); window.confirm = () => true; navigate('admin_exams'); }); await p3.waitForTimeout(400);
    await p3.evaluate(() => document.querySelector('[data-backfill="ho"]').click()); await p3.waitForTimeout(300);
    await p3.evaluate(() => { const t = document.getElementById('backfillTaker'); if (t && !t.value) { t.value = t.options[1] ? t.options[1].value : 'ณนนท์'; } const d = document.getElementById('backfillDate'); if (d && !d.value) d.value = '2026-10-01'; const ins = [...document.querySelectorAll('#backfillRows input[data-qid]')]; ins[0].value = '12'; ins[1].value = 'ไม่มี'; ins.forEach(i => i.dispatchEvent(new Event('input'))); });
    await p3.evaluate(() => saveBackfillAttempt()); await p3.waitForTimeout(300);
    const bf = await p3.evaluate(() => { const a = Store.load().attempts.find(x => x.examId === 'ho'); return a && { only: a.hardOnly, score: a.score, total: a.total, pending: a.perQuestion.filter(p => p.pending).length }; });
    check('hardOnly: บันทึกย้อนหลัง — ช่องข้อความ, 12 ถูก / "ไม่มี" ผิด (เฉลย 1/2|0.5), ข้อไม่มีเฉลยรอตรวจ → 1/2', bf && bf.only && bf.score === 1 && bf.total === 2 && bf.pending === 1, JSON.stringify(bf));
    await c3.close();
    check('hardOnly: ไม่มี error ในหน้า', errs.length === 0, JSON.stringify(errs));
  }
}

// ─────────────────────────────────────────────────────────────────
// Section: practiceSet (v48.84p → production v48.67, ชี้ index.html) — ฝึกซ้อมแบบ "ตั้งเป้าเอง": ปุ่มฝึกซ้อมเปิดแผ่นเลือก (ทั้งชุด/ตั้งเป้า N ข้อ M นาที),
// หน้าทำเฉพาะข้อของรอบ นับถอยหลัง หมดเวลาส่งเอง, คะแนนนับเฉพาะข้อที่ทำ, ข้อที่ยังไม่ทำซ่อนเฉลย, ทำต่อรวมเป็นผลเดียว, ขอดูเฉลยเลย, resume
// ─────────────────────────────────────────────────────────────────
currentSection = 'practiceSet';
{
  const PS_FILE = 'index.html';
  const pq = (id, no, correct) => ({ id, no, number: no, page: 1, correct, choices: { A: 'a', B: 'b', C: 'c', D: 'd' } });
  const cacheP = () => baseCache({
    exams: [
      mkExam('p1', 'ชุดฝึก', 'คณิตศาสตร์', { questionCount: 6, durationSeconds: 1200, pdfUrl: 'https://x/q.pdf' }),
      mkExam('p2', 'ชุดสอง', 'คณิตศาสตร์', { questionCount: 2, durationSeconds: 600, pdfUrl: 'https://x/q2.pdf' }),
    ],
    questions: { p1: [pq('q1', 1, 'A'), pq('q2', 2, 'B'), pq('q3', 3, 'C'), pq('q4', 4, 'D'), pq('q5', 5, 'A'), pq('q6', 6, 'B')], p2: [pq('r1', 1, 'A'), pq('r2', 2, 'B')] },
    members: [{ pin: '311257', name: 'ณนนท์' }],
  });
  const stubPdf = (page) => page.evaluate(() => { const st = document.createElement('style'); st.textContent = '#offlineBanner{display:none!important;pointer-events:none!important}'; document.head.appendChild(st); PdfViewer.create = () => ({ loadUrl: async () => {}, setPage() {}, destroy() {} }); window.confirm = () => true; MemeScore.show = (a, b, cb) => { if (cb) cb(); }; });
  const mood = async (page) => { await page.waitForTimeout(450); await page.evaluate(() => document.getElementById('offlineBanner')?.remove()); if (await page.$('.takeOverlay button[data-val="good"]')) await page.click('.takeOverlay button[data-val="good"]'); await page.waitForTimeout(300); };
  const pick = (page, l) => page.evaluate((l) => { [...document.querySelectorAll('#takeChoices .choice')].find(el => el.textContent.trim() === ({ A: 'ก', B: 'ข', C: 'ค', D: 'ง' })[l]).click(); }, l);
  const nextQ = (page) => page.click('#takeNextBtn');
  const submit = async (page) => {
    await page.click('#takeSubmitBtn'); await page.waitForTimeout(400);
    await page.evaluate(() => { document.querySelector('body > div[style*="fixed"] button[data-val="ok"]')?.click(); }); await page.waitForTimeout(300);
    await page.evaluate(() => { document.querySelector('[data-n="1"]')?.click(); document.querySelector('#_predConfirm')?.click(); }); await page.waitForTimeout(900);
  };
  const setAtt = (page, ex) => page.evaluate((ex) => { const l = Store.load().attempts.filter(a => a.examId === ex); const a = l[0]; return a && { n: l.length, id: a.id, set: a.practiceSet, prac: a.practiceMode, score: a.score, total: a.total, pqLen: a.perQuestion.length, uncounted: a.perQuestion.filter(p => p.counted === false).map(p => p.no), rounds: a.practiceRounds, done: !!a.setDoneAt, used: a.usedSeconds }; }, ex);
  const toExams = async (page) => { await page.evaluate(() => navigate('exams')); await page.waitForTimeout(300); await page.evaluate(() => { document.getElementById('offlineBanner')?.remove(); document.querySelector('#examsSubjGrid [data-subj="คณิตศาสตร์"]')?.click(); }); await page.waitForTimeout(300); };
  const errs = [];
  const { ctx, page } = await newSeededPage({ file: PS_FILE, cache: cacheP(), role: 'student', name: 'ณนนท์' });
  page.on('pageerror', e => errs.push(e.message));
  await stubPdf(page);

  // 1) แผ่นเลือกโหมดฝึกซ้อม
  await page.evaluate(() => navigate('exam', { id: 'p1' })); await page.waitForTimeout(200);
  await page.click('#examStartPracticeBtn'); await page.waitForTimeout(150);
  const sh = await page.evaluate(() => ({ open: !!document.getElementById('practiceSetSheet'), whole: !!document.getElementById('psWhole'), n: document.getElementById('psN').value, m: document.getElementById('psM').value, page: window._currentPage }));
  check('practiceSet: กดฝึกซ้อม → เปิดแผ่นเลือก (ยังไม่เข้าหน้าทำ) มี "ฝึกทั้งชุด" + ตั้งเป้า ค่าเริ่มต้น 6 ข้อ (ไม่เกินชุด) / 20 นาที (ตามเวลาชุด)', sh.open && sh.whole && sh.n === '6' && sh.m === '20' && sh.page === 'exam', JSON.stringify(sh));
  for (let i = 0; i < 3; i++) await page.click('#psNMinus');
  const sh2 = await page.evaluate(() => ({ n: document.getElementById('psN').value, m: document.getElementById('psM').value, btn: document.getElementById('psStart').textContent }));
  check('practiceSet: ลดเหลือ 3 ข้อ → เวลาแนะนำปรับตาม (10 นาที) ปุ่ม "เริ่ม · ตอบได้ 3 ข้อ · 10 นาที"', sh2.n === '3' && sh2.m === '10' && /เริ่ม · ตอบได้ 3 ข้อ · 10 นาที/.test(sh2.btn), JSON.stringify(sh2));
  await page.click('#psMPlus');
  check('practiceSet: กด + เวลา → 15 นาที (ตั้งเองแล้วเปลี่ยนจำนวนข้อไม่ทับ)', await page.evaluate(() => { document.getElementById('psNPlus').click(); document.getElementById('psNMinus').click(); return document.getElementById('psM').value; }) === '15', '');
  await page.click('#psMMinus');

  // 2) รอบ 1: ตอบได้ 3 ข้อ ใน 10 นาที — เห็นทุกข้อ เลือกตอบข้อไหนก็ได้ (v48.89p)
  const goNo = (page, no) => page.evaluate((no) => { [...document.querySelectorAll('#takeNums .numBtn')].find(b => b.textContent.trim() === String(no)).click(); }, no);
  const qbar = (page) => page.evaluate(() => document.getElementById('takeQNoWrap').textContent.trim());
  await page.click('#psStart'); await mood(page);
  const tk = await page.evaluate(() => ({ page: window._currentPage, title: document.getElementById('takeExamTitle').textContent, n: _takeState.qsList.length, timer: document.getElementById('takeTimer').textContent, sheet: !!document.getElementById('practiceSetSheet') }));
  check('practiceSet: เริ่ม → เห็นทุกข้อ (6) หัว "[ฝึกซ้อม · ตอบได้ 3 ข้อ 10 นาที]" แถบ "ตอบ 0/3" นาฬิกานับถอยหลังจาก 10:00, แผ่นปิด', tk.page === 'take' && /ฝึกซ้อม · ตอบได้ 3 ข้อ 10 นาที/.test(tk.title) && tk.n === 6 && (await qbar(page)) === 'ตอบ 0/3' && /^(10:00|09:5\d)$/.test(tk.timer) && !tk.sheet, JSON.stringify(tk));
  await page.evaluate(() => { window.__t = []; const t0 = window.toast; window.toast = (m) => { window.__t.push(m); return t0 && t0(m); }; });
  await pick(page, 'A'); await goNo(page, 2); await pick(page, 'C'); await goNo(page, 4); await pick(page, 'D'); // ข้อ 1 ถูก, ข้อ 2 ผิด, ข้อ 4 ถูก
  const full = await qbar(page);
  await goNo(page, 5); await pick(page, 'A');
  const blk = await page.evaluate(() => ({ a5: _takeState.answers.q5 || null, toast: window.__t.some(m => /ครบ 3 ข้อแล้ว/.test(m)) }));
  check('practiceSet: ตอบข้อ 1, 2, 4 (ข้ามลำดับได้) แถบ "ตอบ 3/3" → ข้อที่ 4 (ข้อ 5) ถูกบล็อก + แจ้ง "ครบ 3 ข้อแล้ว"', full === 'ตอบ 3/3' && !blk.a5 && blk.toast, JSON.stringify({ full, blk }));
  await goNo(page, 4); await pick(page, 'D'); await goNo(page, 5); await pick(page, 'A'); // ยกเลิกข้อ 4 แล้วไปตอบข้อ 5 แทน
  const sw = await page.evaluate(() => Object.keys(_takeState.answers).filter(k => _takeState.answers[k]).sort());
  check('practiceSet: ยกเลิกคำตอบข้อ 4 (กดซ้ำ) แล้วตอบข้อ 5 แทนได้', JSON.stringify(sw) === '["q1","q2","q5"]', JSON.stringify(sw));
  await submit(page);
  let a = await setAtt(page, 'p1');
  check('practiceSet: ส่งรอบ 1 → ผลเดียว practiceSet ครอบทุกข้อ (6) คะแนนนับเฉพาะข้อที่ทำ 2/3, ข้อ 3, 4, 6 counted:false', a && a.set === true && a.prac === true && a.score === 2 && a.total === 3 && a.pqLen === 6 && JSON.stringify(a.uncounted) === '[3,4,6]' && a.rounds === 1 && !a.done, JSON.stringify(a));
  const weak = await page.evaluate(() => WeaknessTracker.getActiveWeaknessesForUser('ณนนท์').filter(w => w.examId === 'p1').map(w => w.questionNo));
  check('practiceSet: จุดอ่อน = เฉพาะข้อที่ทำผิด (ข้อ 2) ข้อที่ยังไม่ทำไม่นับ', JSON.stringify(weak) === '[2]', JSON.stringify(weak));
  const rv = await page.evaluate(() => ({ page: window._currentPage, locks: (document.getElementById('reviewQList').textContent.match(/ยังไม่ได้ตอบ/g) || []).length, cont: getComputedStyle(document.getElementById('reviewSetContinueBtn')).display !== 'none' ? document.getElementById('reviewSetContinueBtn').textContent : '', reveal: getComputedStyle(document.getElementById('reviewRevealBtn')).display !== 'none' ? document.getElementById('reviewRevealBtn').textContent : '', line: document.getElementById('reviewHalfCombinedLine').textContent, title: document.getElementById('reviewTitle').textContent }));
  check('practiceSet: หน้าทบทวน (เด็ก) — ข้อที่ยังไม่ทำ 3 ข้อล็อกเฉลย, ปุ่ม "ทำต่อ (3 ข้อ)" + "ขอดูเฉลยเลย", บรรทัด "ทำแล้ว 3/6 · ค้าง 3"', rv.page === 'review' && rv.locks === 3 && /ค้าง \(3 ข้อ\)/.test(rv.cont) && /ขอดูเฉลยเลย/.test(rv.reveal) && /ทำแล้ว 3\/6 ข้อ · ค้าง 3 ข้อ/.test(rv.line) && /ตั้งเป้า/.test(rv.title), JSON.stringify(rv));

  // 3) การ์ดข้อสอบ → pill ทำต่อ → แผ่นโหมดทำต่อ → รอบ 2 (เห็นเฉพาะข้อค้าง 3, 4, 6)
  await toExams(page);
  const pill = await page.evaluate(() => { const b = document.querySelector('.pset-badge[data-examid="p1"]'); return b ? b.textContent.replace(/\s+/g, ' ').trim() : null; });
  check('practiceSet: การ์ดข้อสอบมี pill "ฝึกค้าง เหลือ 3 ข้อ ทำต่อ"', pill && /เหลือ 3 ข้อ/.test(pill), String(pill));
  await page.click('.pset-badge[data-examid="p1"]'); await page.waitForTimeout(300);
  const sh3 = await page.evaluate(() => ({ page: window._currentPage, open: !!document.getElementById('practiceSetSheet'), whole: !!document.getElementById('psWhole'), info: document.getElementById('psPendingInfo')?.textContent, n: document.getElementById('psN').value, btn: document.getElementById('psStart').textContent }));
  check('practiceSet: กด pill → หน้าเริ่มทำเปิดแผ่น "ทำต่อ" (ทำแล้ว 3/6 · ค้าง 3) ไม่มีปุ่มฝึกทั้งชุด ค่าเริ่ม 3 ข้อ', sh3.page === 'exam' && sh3.open && !sh3.whole && /ทำแล้ว 3\/6 ข้อ · ค้าง 3 ข้อ/.test(sh3.info) && sh3.n === '3' && /ทำต่อ · ตอบได้ 3 ข้อ/.test(sh3.btn), JSON.stringify(sh3));
  await page.click('#psNMinus'); // รอบนี้ตอบได้ 2 ข้อ
  await page.click('#psStart'); await mood(page);
  const tk2 = await page.evaluate(() => ({ ids: _takeState.qsList.map(q => q.no), parent: _takeState.setParentId }));
  check('practiceSet: รอบ 2 = เห็นเฉพาะข้อค้าง (3, 4, 6) ผูกกับเซ็ตเดิม แถบ "ตอบ 0/2"', JSON.stringify(tk2.ids) === '[3,4,6]' && tk2.parent === a.id && (await qbar(page)) === 'ตอบ 0/2', JSON.stringify(tk2));
  await pick(page, 'C'); await goNo(page, 4); await pick(page, 'A'); // ข้อ 3 ถูก, ข้อ 4 ผิด
  await submit(page);
  a = await setAtt(page, 'p1');
  check('practiceSet: ส่งรอบ 2 → รวมเข้าผลเดิม (ไม่มีผลใหม่) คะแนน 3/5, ค้างข้อ 6, 2 รอบ, เวลารวม', a && a.n === 1 && a.score === 3 && a.total === 5 && JSON.stringify(a.uncounted) === '[6]' && a.rounds === 2 && !a.done && a.used >= 0, JSON.stringify(a));

  // 4) resume กลางรอบ: เริ่มรอบ 3 (ข้อ 6) ตอบแล้วออก → การ์ดมี "ฝึกซ้อมค้างอยู่" นับถอยหลัง → ทำต่อได้ข้อเดิม
  await page.evaluate(() => navigate('exam', { id: 'p1', practiceSheet: true })); await page.waitForTimeout(300);
  await page.click('#psStart'); await mood(page);
  await pick(page, 'A'); await page.waitForTimeout(1200);
  await page.click('#takeExitBtn'); await page.waitForTimeout(400); await toExams(page);
  const rb = await page.evaluate(() => { const b = document.querySelector('.resume-badge[data-resumeid="p1"]'); return b ? { t: b.textContent.replace(/\s+/g, ' '), set: b.dataset.setsec } : null; });
  check('practiceSet: ออกกลางรอบ → การ์ดมี "ฝึกซ้อมค้างอยู่ · เวลาเหลือ" (นับถอยหลังตามเวลาที่ตั้ง) และไม่มี pill ซ้ำ', rb && /ฝึกซ้อมค้างอยู่/.test(rb.t) && /เวลาเหลือ/.test(rb.t) && Number(rb.set) > 0 && !(await page.$('.pset-badge[data-examid="p1"]')), JSON.stringify(rb));
  await page.click('.resume-badge[data-resumeid="p1"]'); await page.waitForTimeout(500);
  await page.evaluate(() => [...document.querySelectorAll('#_resumeOverlay button')].find(b => /ทำต่อ/.test(b.textContent)).click()); await page.waitForTimeout(400);
  const rs = await page.evaluate(() => ({ ids: _takeState.qsList.map(q => q.no), ans: _takeState.answers, set: _takeState.practiceSet, setN: _takeState.setN, timer: document.getElementById('takeTimer').textContent }));
  check('practiceSet: ทำต่อจาก resume → ได้ข้อเดิม (6) คำตอบเดิม โควตาเดิม และยังเป็นเซ็ตนับถอยหลัง', JSON.stringify(rs.ids) === '[6]' && rs.ans.q6 === 'A' && rs.set === true && rs.setN === 1 && /^\d\d:\d\d$/.test(rs.timer) && rs.timer !== '00:00', JSON.stringify(rs));
  await pick(page, 'B');
  await submit(page);
  a = await setAtt(page, 'p1');
  check('practiceSet: ครบทุกข้อ → setDoneAt, 3 รอบ, คะแนน 4/6', a && a.n === 1 && a.done && a.rounds === 3 && a.score === 4 && a.total === 6 && a.uncounted.length === 0, JSON.stringify(a));
  const rv2 = await page.evaluate(() => ({ locks: (document.getElementById('reviewQList').textContent.match(/ยังไม่ได้ตอบ/g) || []).length, cont: getComputedStyle(document.getElementById('reviewSetContinueBtn')).display, line: document.getElementById('reviewHalfCombinedLine').textContent }));
  check('practiceSet: หน้าทบทวนหลังครบ — เห็นเฉลยทุกข้อ ไม่มีปุ่มทำต่อ "ฝึกครบทั้งชุดแล้ว (3 รอบ)"', rv2.locks === 0 && rv2.cont === 'none' && /ฝึกครบทั้งชุดแล้ว \(3 รอบ\)/.test(rv2.line), JSON.stringify(rv2));
  await toExams(page);
  check('practiceSet: ครบแล้ว pill หายจากการ์ด', !(await page.$('.pset-badge[data-examid="p1"]')), '');

  // 5) ขอดูเฉลยเลย (ชุด p2) + หมดเวลาส่งเอง
  await page.evaluate(() => navigate('exam', { id: 'p2' })); await page.waitForTimeout(200);
  await page.click('#examStartPracticeBtn'); await page.click('#psNMinus'); await page.click('#psStart'); await mood(page);
  await pick(page, 'A');
  await page.evaluate(() => { _takeState.startedAt -= 6 * 60 * 1000; }); await page.waitForTimeout(800); // 5 นาที (1 ข้อของชุด 10 นาที/2 ข้อ) → หมดเวลา
  await page.evaluate(() => { document.querySelector('body > div[style*="fixed"] button[data-val="ok"]')?.click(); }); await page.waitForTimeout(300);
  await page.evaluate(() => { document.querySelector('[data-n="1"]')?.click(); document.querySelector('#_predConfirm')?.click(); }); await page.waitForTimeout(900);
  let b = await setAtt(page, 'p2');
  check('practiceSet: หมดเวลา → ส่งอัตโนมัติ (ผล 1/1, ค้างข้อ 2)', b && b.set && b.score === 1 && b.total === 1 && JSON.stringify(b.uncounted) === '[2]', JSON.stringify(b));
  await page.evaluate((id) => navigate('review', { attemptId: id }), b.id); await page.waitForTimeout(400);
  await page.click('#reviewRevealBtn'); await page.waitForTimeout(400);
  const rv3 = await page.evaluate((id) => ({ rev: !!Store.load().attempts.find(x => x.id === id).revealedAt, locks: (document.getElementById('reviewQList').textContent.match(/ยังไม่ได้ตอบ/g) || []).length, cont: getComputedStyle(document.getElementById('reviewSetContinueBtn')).display, pend: !!findPendingPractice(Store.load(), 'p2', 'ณนนท์') }), b.id);
  check('practiceSet: "ขอดูเฉลยเลย" → เปิดเฉลยข้อที่ยังไม่ทำ, จบเซ็ต (ไม่ค้าง ไม่มีปุ่มทำต่อ)', rv3.rev && rv3.locks === 0 && rv3.cont === 'none' && !rv3.pend, JSON.stringify(rv3));

  // 6) ฝึกทั้งชุดแบบเดิมไม่เปลี่ยน
  await page.evaluate(() => navigate('exam', { id: 'p2' })); await page.waitForTimeout(200);
  await page.click('#examStartPracticeBtn'); await page.click('#psWhole'); await mood(page);
  const wh = await page.evaluate(() => ({ title: document.getElementById('takeExamTitle').textContent, tot: document.getElementById('takeQTotal')?.textContent, set: _takeState.practiceSet, prac: _takeState.practiceMode, timer: document.getElementById('takeTimer').textContent }));
  check('practiceSet: "ฝึกทั้งชุด" = ฝึกซ้อมแบบเดิม (ทั้งชุด, นับขึ้นจาก 00:00, ไม่ใช่เซ็ต)', /^\[ฝึกซ้อม\] /.test(wh.title) && wh.tot === '2' && wh.prac && !wh.set && /^00:0\d$/.test(wh.timer), JSON.stringify(wh));
  await page.click('#takeExitBtn'); await page.waitForTimeout(200);
  await page.evaluate(() => { localStorage.removeItem(Object.keys(localStorage).find(k => k.startsWith('nanont:takeResume:')) || '_'); });

  // 7) ครูเปิดหน้าทบทวนเซ็ตที่ยังค้าง → เห็นทุกข้อ
  await page.evaluate(() => navigate('exam', { id: 'p2', practiceSheet: true })); await page.waitForTimeout(300);
  await page.click('#psStart'); await mood(page); await pick(page, 'B'); await submit(page);
  b = await setAtt(page, 'p2');
  await page.evaluate(() => { sessionStorage.setItem('appSession', JSON.stringify({ role: 'teacher', name: 'Admin', ts: Date.now() })); });
  await page.evaluate((id) => navigate('review', { attemptId: id }), b.id); await page.waitForTimeout(400);
  const tv = await page.evaluate(() => ({ locks: (document.getElementById('reviewQList').textContent.match(/ยังไม่ได้ตอบ/g) || []).length, cont: getComputedStyle(document.getElementById('reviewSetContinueBtn')).display }));
  check('practiceSet: เซ็ตใหม่หลังเปิดเฉลยเซ็ตเก่า → ค้างได้อีก; ครูเปิดดู → เห็นเฉลยทุกข้อ ไม่มีปุ่มทำต่อ', b.n === 2 && b.set && JSON.stringify(b.uncounted) === '[2]' && tv.locks === 0 && tv.cont === 'none', JSON.stringify([b, tv]));
  check('practiceSet: ไม่มี error ในหน้า', errs.length === 0, JSON.stringify(errs));
  await ctx.close();

  // 8) มือถือ 390: แผ่นไม่ล้นจอ
  {
    const { ctx: c2, page: p2 } = await newSeededPage({ file: PS_FILE, cache: cacheP(), role: 'student', name: 'ณนนท์', viewport: { width: 390, height: 844 } });
    await stubPdf(p2);
    await p2.evaluate(() => navigate('exam', { id: 'p1' })); await p2.waitForTimeout(200);
    await p2.click('#examStartPracticeBtn'); await p2.waitForTimeout(150);
    const m = await p2.evaluate(() => { const box = document.querySelector('#practiceSetSheet > div').getBoundingClientRect(); const st = document.getElementById('psStart').getBoundingClientRect(); return { l: box.left, r: box.right, sw: document.documentElement.scrollWidth, stB: st.bottom }; });
    check('practiceSet: มือถือ 390 — แผ่นอยู่ในจอ ไม่ล้นแนวนอน ปุ่มเริ่มมองเห็น', m.l >= 0 && m.r <= 390 && m.sw <= 390 && m.stB <= 844, JSON.stringify(m));
    await c2.close();
  }

  // 9) โหมดยาก (สวิตช์) + ตั้งเป้า
  {
    const hc = cacheP(); hc.exams[0].hardPdfUrl = 'https://x/hard.pdf'; hc.questions.p1.forEach((q, i) => { q.hardAnswer = String(i + 1); });
    const { ctx: c3, page: p3 } = await newSeededPage({ file: PS_FILE, cache: hc, role: 'student', name: 'ณนนท์' });
    const e3 = []; p3.on('pageerror', e => e3.push(e.message));
    await stubPdf(p3);
    await p3.evaluate(() => navigate('exam', { id: 'p1' })); await p3.waitForTimeout(200);
    await p3.click('#examHardToggleRow'); await p3.click('#examStartPracticeBtn');
    for (let i = 0; i < 4; i++) await p3.click('#psNMinus');
    await p3.click('#psStart'); await mood(p3);
    const h = await p3.evaluate(() => ({ hard: _takeState.hardMode, set: _takeState.practiceSet, n: _takeState.qsList.length, title: document.getElementById('takeExamTitle').textContent }));
    const kp = (k) => p3.evaluate((k) => { [...document.querySelectorAll('#takeChoices .numKeypadBtn')].find(b => b.textContent === k).click(); }, k);
    const go = (no) => p3.evaluate((no) => { [...document.querySelectorAll('#takeNums .numBtn')].find(b => b.textContent.trim() === String(no)).click(); }, no);
    await kp('1'); await go(3); await kp('9'); await go(4); await kp('4'); // ข้อ 1 ถูก, ข้อ 3 ผิด, ข้อ 4 → เกินโควตา 2 ข้อ
    const hq = await p3.evaluate(() => ({ a4: _takeState.answers.q4 || null, bar: document.getElementById('takeQNoWrap').textContent.trim() }));
    await submit(p3);
    const ha = await p3.evaluate(() => { const a = Store.load().attempts.find(x => x.examId === 'p1'); return a && { hard: a.hardMode, set: a.practiceSet, score: a.score, total: a.total, pend: findPendingPractice(Store.load(), 'p1', 'ณนนท์').qids.length }; });
    check('practiceSet: โหมดยาก + ตั้งเป้า (ตอบได้ 2 ข้อ) → เห็นทุกข้อ, พิมพ์ข้อที่ 3 ไม่ได้ (โควตา), ผลเซ็ตโหมดยาก 1/2 ค้าง 4 ข้อ', h.hard && h.set && h.n === 6 && /โหมดยาก/.test(h.title) && !hq.a4 && hq.bar === 'ตอบ 2/2' && ha && ha.hard && ha.set && ha.score === 1 && ha.total === 2 && ha.pend === 4 && e3.length === 0, JSON.stringify([h, hq, ha, e3]));
    await c3.close();
  }
}

// ─────────────────────────────────────────────────────────────────
// Section: scratchSave (v48.85p → production v48.67, ชี้ index.html) — กระดาษทดแยกรายข้อ: 1 ข้อ = 1 แผ่น (กลับมาข้อเดิมเห็นรอยเดิม),
// เก็บ IndexedDB ระหว่างทำ (resume ได้), หลังส่ง → คิวอัปโหลด JPEG ครอบส่วนที่เขียน → attempt.scratch[qid], หน้าทบทวนปุ่ม "ดูทด" + จุดบนชิป
// ─────────────────────────────────────────────────────────────────
currentSection = 'scratchSave';
{
  const SC_FILE = 'index.html';
  const sq = (id, no, correct) => ({ id, no, number: no, page: 1, correct, choices: { A: 'a', B: 'b', C: 'c', D: 'd' } });
  const cacheS = () => baseCache({
    exams: [mkExam('s1', 'ชุดทด', 'คณิตศาสตร์', { questionCount: 3, durationSeconds: 900, pdfUrl: 'https://x/q.pdf' })],
    questions: { s1: [sq('q1', 1, 'A'), sq('q2', 2, 'B'), sq('q3', 3, 'C')] },
    members: [{ pin: '311257', name: 'ณนนท์' }],
  });
  const errs = [];
  const { ctx, page } = await newSeededPage({ file: SC_FILE, cache: cacheS(), role: 'student', name: 'ณนนท์' });
  page.on('pageerror', e => errs.push(e.message));
  await page.evaluate(() => { const st = document.createElement('style'); st.textContent = '#offlineBanner{display:none!important;pointer-events:none!important}'; document.head.appendChild(st); PdfViewer.create = () => ({ loadUrl: async () => {}, setPage() {}, destroy() {} }); window.confirm = () => true; MemeScore.show = (a, b, cb) => { if (cb) cb(); }; localStorage.removeItem('nanont:scratchPending'); });
  const mood = async () => { await page.waitForTimeout(450); if (await page.$('.takeOverlay button[data-val="good"]')) await page.click('.takeOverlay button[data-val="good"]'); await page.waitForTimeout(300); };
  const ink = () => page.evaluate(() => { const c = document.getElementById('scratchCanvas'); if (!c || !c.width) return 0; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; });
  const draw = async (x0, y0) => { const r = await page.evaluate(() => { const b = document.getElementById('scratchCanvas').getBoundingClientRect(); return { x: b.left, y: b.top }; }); await page.mouse.move(r.x + x0, r.y + y0); await page.mouse.down(); for (let i = 1; i <= 8; i++) await page.mouse.move(r.x + x0 + i * 12, r.y + y0 + i * 6); await page.mouse.up(); };
  const label = () => page.evaluate(() => document.getElementById('scratchQLabel')?.textContent || '');

  await page.evaluate(() => navigate('take', { id: 's1', takerName: 'ณนนท์' })); await mood();
  const hasPad = await page.evaluate(() => !!document.getElementById('scratchToggleBtn') && document.getElementById('scratchToggleBtn').classList.contains('visible'));
  check('scratchSave: หน้าทำมีปุ่มกระดาษทด (เบราว์เซอร์คอม)', hasPad, '');
  await page.click('#scratchToggleBtn'); await page.waitForTimeout(300);
  check('scratchSave: เปิดแผ่นทด → หัวแผ่นบอก "ข้อ 1"', (await label()) === 'ข้อ 1', await label());
  await draw(60, 60);
  const ink1 = await ink();
  await page.evaluate(() => document.querySelector('#takeNextBtn').click()); await page.waitForTimeout(250);
  const ink2a = await ink();
  check('scratchSave: ไปข้อ 2 → แผ่นใหม่ว่าง หัวบอก "ข้อ 2"', ink1 > 0 && ink2a === 0 && (await label()) === 'ข้อ 2', JSON.stringify([ink1, ink2a, await label()]));
  await draw(120, 140);
  await page.evaluate(() => document.querySelector('#takePrevBtn').click()); await page.waitForTimeout(400);
  const back1 = await ink();
  check('scratchSave: กลับข้อ 1 → เห็นรอยเดิมของข้อ 1', back1 > 0 && Math.abs(back1 - ink1) / ink1 < 0.2, JSON.stringify([ink1, back1]));
  await page.evaluate(() => document.querySelector('#takeNextBtn').click()); await page.evaluate(() => document.querySelector('#takeNextBtn').click()); await page.waitForTimeout(250);
  check('scratchSave: ข้อ 3 (ไม่ได้ทด) แผ่นว่าง', (await ink()) === 0, '');
  // ตอบแล้วส่ง (ยังไม่มี cloud → รอในคิว)
  await page.evaluate(() => { [...document.querySelectorAll('#takeChoices .choice')].find(el => el.textContent.trim() === 'ค').click(); });
  await page.evaluate(() => document.querySelector('#takeSubmitBtn').click()); await page.waitForTimeout(400);
  await page.evaluate(() => { document.querySelector('body > div[style*="fixed"] button[data-val="ok"]')?.click(); }); await page.waitForTimeout(300);
  await page.evaluate(() => { document.querySelector('[data-n="1"]')?.click(); document.querySelector('#_predConfirm')?.click(); }); await page.waitForTimeout(1200);
  const att = await page.evaluate(() => Store.load().attempts.find(a => a.examId === 's1'));
  const pend = await page.evaluate(() => JSON.parse(localStorage.getItem('nanont:scratchPending') || '[]'));
  check('scratchSave: ส่งแล้ว (ยังไม่มี cloud) → เข้าคิวเฉพาะข้อที่ทด (ข้อ 1, 2) ผูกกับผลสอบนี้', pend.length === 2 && pend.every(p => p.owner === att.id) && JSON.stringify(pend.map(p => p.qid).sort()) === '["q1","q2"]', JSON.stringify(pend));
  const rv = await page.evaluate(() => ({ page: window._currentPage, btns: [...document.querySelectorAll('#reviewQList .scratchViewBtn')].map(b => b.dataset.scrQid), dots: document.querySelectorAll('#reviewNavChips .chipScrDot').length, padOpen: document.getElementById('scratchPad').classList.contains('open') }));
  check('scratchSave: หน้าทบทวน — ปุ่ม "ดูทด" เฉพาะข้อ 1, 2 + จุดบนชิป 2 ข้อ (จากเครื่องนี้) แผ่นทดปิด', rv.page === 'review' && JSON.stringify(rv.btns) === '["q1","q2"]' && rv.dots === 2 && !rv.padOpen, JSON.stringify(rv));
  await page.click('#reviewQList .scratchViewBtn[data-scr-qid="q2"]'); await page.waitForTimeout(300);
  const vw = await page.evaluate(() => { const v = document.getElementById('scratchViewer'); return v && { t: v.textContent, src: v.querySelector('img').src.slice(0, 22), rowExp: !!document.querySelector('#rq-2.expanded') }; });
  check('scratchSave: กด "ดูทด" → หน้าต่างรูปกระดาษทดข้อ 2 (จากเครื่อง ยังไม่ขึ้น cloud)', vw && /กระดาษทด ข้อ 2/.test(vw.t) && /ยังไม่ขึ้น cloud/.test(vw.t) && vw.src.startsWith('blob:'), JSON.stringify(vw));
  await page.click('#scratchViewerClose');

  // อัปโหลดล้ม → ค้างคิว; สำเร็จ → URL เข้า attempt.scratch, ล้างคิว/IndexedDB
  await page.evaluate(() => { FirebaseSync.ready = () => true; FirebaseSync.saveDoc = async () => true; window.__up = []; FirebaseSync.uploadBlob = async () => { throw new Error('storage/unauthorized'); }; });
  await page.evaluate(() => ScratchSync.flush()); await page.waitForTimeout(300);
  check('scratchSave: อัปโหลดล้ม (เช่นกฎ Storage) → ยังค้างในคิวครบ ไม่หาย', (await page.evaluate(() => JSON.parse(localStorage.getItem('nanont:scratchPending') || '[]').length)) === 2, '');
  await page.evaluate(() => { FirebaseSync.uploadBlob = async (blob, name, type) => { const bm = await createImageBitmap(blob); window.__up.push({ name, type, btype: blob.type, size: blob.size, w: bm.width, h: bm.height }); return 'https://img.test/' + name; }; });
  await page.evaluate(() => ScratchSync.flush()); await page.waitForTimeout(500);
  const up = await page.evaluate(() => window.__up);
  const after = await page.evaluate((id) => ({ scratch: Store.load().attempts.find(a => a.id === id).scratch, pend: JSON.parse(localStorage.getItem('nanont:scratchPending') || '[]').length }), att.id);
  const idb = await page.evaluate(async (id) => [await PdfDB.get(scratchKey(id, 'q1')), await PdfDB.get(scratchKey(id, 'q2'))].filter(Boolean).length, att.id);
  check('scratchSave: อัปโหลดสำเร็จ → JPEG ครอบเฉพาะส่วนที่เขียน (กว้าง ≤ 900, เล็กกว่าแผ่นเต็ม) 2 ไฟล์', up.length === 2 && up.every(u => u.btype === 'image/jpeg' && u.type === 'image/jpeg' && u.w <= 900 && u.w < 400 && u.h < 300 && u.size > 0) && up.every(u => u.name.includes(att.id)), JSON.stringify(up));
  check('scratchSave: URL เก็บใน attempt.scratch[qid], คิวว่าง, ลบจาก IndexedDB แล้ว', after.scratch && /img\.test/.test(after.scratch.q1) && /img\.test/.test(after.scratch.q2) && after.pend === 0 && idb === 0, JSON.stringify([after, idb]));
  await page.evaluate((id) => navigate('review', { attemptId: id }), att.id); await page.waitForTimeout(400);
  await page.click('#reviewQList .scratchViewBtn[data-scr-qid="q1"]'); await page.waitForTimeout(200);
  check('scratchSave: หน้าทบทวนหลังขึ้น cloud → ดูทดจาก URL', (await page.evaluate(() => document.querySelector('#scratchViewer img').src)) === 'https://img.test/scratch_' + att.id + '_q1.jpg', '');
  await page.click('#scratchViewerClose');
  // ลบผลสอบ → ลบไฟล์ทดใน Storage
  await page.evaluate((id) => { window.__del = []; FirebaseSync.deleteStoragePdf = async (u) => { window.__del.push(u); }; Store.deleteRecords('attempts', [id]); }, att.id);
  check('scratchSave: ลบผลสอบ → สั่งลบรูปกระดาษทดทั้ง 2 ไฟล์', (await page.evaluate(() => window.__del.length)) === 2, '');

  // resume: ทดข้อ 2 แล้วออก → กลับมาทำต่อ เห็นรอยเดิม
  await page.evaluate(() => { FirebaseSync.ready = () => false; });
  await page.evaluate(() => navigate('take', { id: 's1', takerName: 'ณนนท์' })); await mood();
  await page.evaluate(() => document.querySelector('#takeNextBtn').click()); await page.waitForTimeout(200);
  if (!(await page.evaluate(() => document.getElementById('scratchPad').classList.contains('open')))) await page.click('#scratchToggleBtn');
  await page.waitForTimeout(300);
  await draw(80, 80);
  await page.evaluate(() => { [...document.querySelectorAll('#takeChoices .choice')].find(el => el.textContent.trim() === 'ข').click(); });
  await page.waitForTimeout(1300); // ให้ saveTakeResume บันทึก
  await page.evaluate(() => document.querySelector('#takeExitBtn').click()); await page.waitForTimeout(400);
  await page.evaluate(() => navigate('take', { id: 's1', takerName: 'ณนนท์' })); await page.waitForTimeout(500);
  await page.evaluate(() => [...document.querySelectorAll('#_resumeOverlay button')].find(b => /ทำต่อ/.test(b.textContent)).click()); await page.waitForTimeout(300);
  if (!(await page.evaluate(() => document.getElementById('scratchPad').classList.contains('open')))) await page.click('#scratchToggleBtn');
  await page.waitForTimeout(500);
  check('scratchSave: ออกกลางคันแล้ว "ทำต่อ" → กลับมาข้อ 2 เห็นรอยทดเดิม', (await label()) === 'ข้อ 2' && (await ink()) > 0, JSON.stringify([await label(), await ink()]));
  check('scratchSave: ไม่มี error ในหน้า', errs.length === 0, JSON.stringify(errs));
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section: scratchGallery (v48.86p → production v48.68, ชี้ index.html) — ปุ่มกระดาษทดจอใหญ่มีข้อความ (จอแคบเป็นไอคอน), หน้าผลการฝึกซ้อมไม่มีปุ่มรวมกระดาษทด,
// ส่งรูปทดที่ค้างในเครื่องทันทีเมื่อกลับเข้าแอป
// ─────────────────────────────────────────────────────────────────
currentSection = 'scratchGallery';
{
  const SG_FILE = 'index.html';
  const gq = (id, no, correct) => ({ id, no, number: no, page: 1, correct, choices: { A: 'a', B: 'b', C: 'c', D: 'd' } });
  const pqOf = (qid, no, chosen, correct) => ({ qid, no, page: 1, tags: [], subTags: [], topic: '', chosen, correct, isCorrect: chosen === correct, isFree: false, unsure: false, visited: true, elapsedMs: 3000, changes: 0 });
  const mkAtt = (id) => ({ id, examId: 'g1', examTitle: 'ชุดทดรูป', examSubject: 'คณิตศาสตร์', examType: 'mc', weighted: false, takerName: 'ณนนท์', startedAt: '2026-11-01T01:00:00Z', submittedAt: '2026-11-01T02:00:00Z', usedSeconds: 300, score: 1, total: 3, answers: { q1: 'A', q2: 'B' }, perQuestion: [pqOf('q1', 1, 'A', 'A'), pqOf('q2', 2, 'B', 'A'), pqOf('q3', 3, null, 'C')], practiceMode: true, halfMode: false, halfQuota: 0, visitOrder: [1, 2, 3], difficulty: 'develop', mood: null, feeling: null, prediction: null });
  const cacheG = () => baseCache({
    exams: [mkExam('g1', 'ชุดทดรูป', 'คณิตศาสตร์', { questionCount: 3, pdfUrl: 'https://x/q.pdf' })],
    questions: { g1: [gq('q1', 1, 'A'), gq('q2', 2, 'A'), gq('q3', 3, 'C')] },
    attempts: [mkAtt('ga2')], members: [{ pin: '311257', name: 'ณนนท์' }],
  });
  const errs = [];
  const { ctx, page } = await newSeededPage({ file: SG_FILE, cache: cacheG(), role: 'student', name: 'ณนนท์', viewport: { width: 1280, height: 800 } });
  page.on('pageerror', e => errs.push(e.message));
  await page.evaluate(() => {
    const st = document.createElement('style'); st.textContent = '#offlineBanner{display:none!important;pointer-events:none!important}'; document.head.appendChild(st);
    PdfViewer.create = () => ({ loadUrl: async () => {}, setPage() {}, destroy() {} }); window.confirm = () => true; MemeScore.show = (a, b, cb) => { if (cb) cb(); };
    localStorage.removeItem('nanont:scratchPending');
  });
  // 1) ปุ่มกระดาษทดบนหน้าทำ: จอใหญ่มีข้อความ, จอแคบเป็นไอคอน
  await page.evaluate(() => navigate('take', { id: 'g1', takerName: 'ณนนท์', practice: true })); await page.waitForTimeout(500);
  if (await page.$('.takeOverlay button[data-val="good"]')) await page.click('.takeOverlay button[data-val="good"]');
  await page.waitForTimeout(300);
  const tb = await page.evaluate(() => { const b = document.getElementById('scratchToggleBtn'); const s = b.querySelector('.scrBtnTxt'); return { vis: getComputedStyle(b).display !== 'none', txt: s && getComputedStyle(s).display !== 'none' ? s.textContent : '', w: b.getBoundingClientRect().width }; });
  check('scratchGallery: จอ 1280 — ปุ่มกระดาษทดบนหน้าทำเป็นแคปซูลมีข้อความ "กระดาษทด"', tb.vis && tb.txt === 'กระดาษทด' && tb.w > 80, JSON.stringify(tb));
  await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(200);
  const tbm = await page.evaluate(() => getComputedStyle(document.querySelector('#scratchToggleBtn .scrBtnTxt')).display);
  check('scratchGallery: จอแคบ (390) — ปุ่มเป็นไอคอนเดิม ไม่มีข้อความ', tbm === 'none', tbm);
  await page.evaluate(() => document.getElementById('takeExitBtn').click()); await page.waitForTimeout(300);
  await page.setViewportSize({ width: 1280, height: 800 });
  // 2) หน้าผลการฝึกซ้อมไม่มีปุ่มรวมกระดาษทด (ผู้ใช้ไม่ต้องการ)
  await page.evaluate(() => { Store._cache.attempts[0].scratch = { q1: 'https://img.test/a.jpg' }; navigate('stats'); }); await page.waitForTimeout(500);
  check('scratchGallery: การ์ดหน้าผลการฝึกซ้อมไม่มีปุ่มกระดาษทดรวม (มีเฉพาะดูเฉลย/รูปสรุป)', !(await page.$('#statsRows [data-scrgal]')) && !!(await page.$('#statsRows [data-review]')), '');
  // 3) รูปที่ค้างในเครื่อง ส่งทันทีเมื่อกลับเข้าแอป (ไม่ต้องรอรอบ 30 วิ)
  const fl = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 300; c.height = 120; const x = c.getContext('2d'); x.fillStyle = '#111'; x.fillRect(20, 20, 80, 30);
    await PdfDB.put(scratchKey('gx', 'q1'), { data: c.toDataURL('image/png'), w: 300, h: 120, no: 1, ts: Date.now() });
    localStorage.setItem('nanont:scratchPending', JSON.stringify([{ aid: 'gx', owner: 'ga2', qid: 'q1', no: 1 }]));
    window.__up2 = []; FirebaseSync.ready = () => true; FirebaseSync.saveDoc = async () => true;
    FirebaseSync.uploadBlob = async (b, name) => { window.__up2.push(name); return 'https://img.test/' + name; };
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise(r => setTimeout(r, 800));
    return { up: window.__up2, pend: JSON.parse(localStorage.getItem('nanont:scratchPending') || '[]').length, url: (Store.load().attempts.find(a => a.id === 'ga2').scratch || {}).q1 || '' };
  });
  check('scratchGallery: รูปค้างในเครื่อง → กลับเข้าแอป (visibilitychange) ส่งขึ้นทันที + ลิงก์เข้าผลสอบ', fl.up.length === 1 && fl.pend === 0 && /img\.test/.test(fl.url), JSON.stringify(fl));
  // 4) มือถือ 390: หน้าผลการฝึกซ้อมไม่ล้นจอ
  await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(300);
  await page.evaluate(() => navigate('stats')); await page.waitForTimeout(500);
  check('scratchGallery: มือถือ 390 — หน้าผลการฝึกซ้อมไม่ล้นจอ', (await page.evaluate(() => document.documentElement.scrollWidth)) <= 390, '');
  check('scratchGallery: ไม่มี error ในหน้า', errs.length === 0, JSON.stringify(errs));
  await ctx.close();
}

// ─────────────────────────────────────────────────────────────────
// Section: bugfix1103 (v48.88p → production v48.69, ชี้ index.html) — บั๊กจากรอบทดสอบหาบั๊ก 3 พ.ย.: ดูทดหลังอัปโหลด, พับแอปแล้วรอยทดหาย,
// resume รอบเก่าข้ามเป้า, วาดเร็วก่อนโหลดรอยเดิม, เริ่มชุดใหม่ไม่ปิดเซ็ตเดิม, การบ้านปิดเร็ว, สรุปโหมดยาก, ผล 0/0, ครูล้างตรวจ, ลบผลแล้วยังอัปโหลด, คิวติด
// ─────────────────────────────────────────────────────────────────
currentSection = 'bugfix1103';
{
  const BF_FILE = 'index.html';
  const bq = (id, no, correct, extra = {}) => ({ id, no, number: no, page: 1, correct, choices: { A: 'a', B: 'b', C: 'c', D: 'd' }, ...extra });
  const bex = (id, extra = {}) => mkExam(id, 'ชุด ' + id, 'คณิตศาสตร์', { questionCount: 4, durationSeconds: 1200, pdfUrl: 'https://x/q.pdf', ...extra });
  const STUB = () => {
    const st = document.createElement('style'); st.textContent = '#offlineBanner{display:none!important;pointer-events:none!important}'; document.head.appendChild(st);
    PdfViewer.create = () => ({ loadUrl: async () => {}, setPage() {}, destroy() {} }); window.confirm = () => true;
    window.__meme = []; MemeScore.show = (s, t, cb) => { window.__meme.push([s, t]); if (cb) cb(); };
    window.__toasts = []; const t0 = window.toast; window.toast = (m) => { window.__toasts.push(m); return t0 && t0(m); };
    localStorage.removeItem('nanont:scratchPending');
  };
  const openB = async (cache, opts = {}) => { const r = await newSeededPage({ file: BF_FILE, cache, role: opts.role || 'student', name: opts.name || 'ณนนท์', viewport: { width: 1280, height: 800 } }); r.errs = []; r.page.on('pageerror', e => r.errs.push(e.message)); await r.page.evaluate(STUB); return r; };
  const mood = async (p) => { await p.waitForTimeout(450); if (await p.$('.takeOverlay button[data-val="good"]')) await p.click('.takeOverlay button[data-val="good"]'); await p.waitForTimeout(300); };
  const pick = (p, l) => p.evaluate((l) => { [...document.querySelectorAll('#takeChoices .choice')].find(el => el.textContent.trim() === ({ A: 'ก', B: 'ข', C: 'ค', D: 'ง' })[l]).click(); }, l);
  const next = (p) => p.evaluate(() => document.getElementById('takeNextBtn').click());
  const submit = async (p) => { await p.evaluate(() => document.getElementById('takeSubmitBtn').click()); await p.waitForTimeout(400); await p.evaluate(() => { document.querySelector('body > div[style*="fixed"] button[data-val="ok"]')?.click(); }); await p.waitForTimeout(300); await p.evaluate(() => { (document.querySelector('[data-n="1"]') || document.querySelector('[data-n="0"]'))?.click(); document.querySelector('#_predConfirm')?.click(); }); await p.waitForTimeout(900); };
  const startSet = async (p, ex, n, m, beforeStart) => {
    await p.evaluate((ex) => navigate('exam', { id: ex }), ex); await p.waitForTimeout(250);
    await p.evaluate(() => document.getElementById('examStartPracticeBtn').click()); await p.waitForTimeout(150);
    if (beforeStart) await p.evaluate(beforeStart);
    await p.evaluate(([n, m]) => { if (n != null) { const a = document.getElementById('psN'); a.value = n; a.dispatchEvent(new Event('change')); } if (m != null) { const b = document.getElementById('psM'); b.value = m; b.dispatchEvent(new Event('change')); } document.getElementById('psStart').click(); }, [n == null ? null : String(n), m == null ? null : String(m)]); await mood(p);
  };
  const inkJs = () => { const c = document.getElementById('scratchCanvas'); if (!c || !c.width) return 0; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; };
  const drawOn = async (page, x0, y0) => { const r = await page.evaluate(() => { const b = document.getElementById('scratchCanvas').getBoundingClientRect(); return { x: b.left, y: b.top }; }); await page.mouse.move(r.x + x0, r.y + y0); await page.mouse.down(); for (let i = 1; i <= 6; i++) await page.mouse.move(r.x + x0 + i * 12, r.y + y0 + i * 5); await page.mouse.up(); };
  const openPad = async (p) => { if (!(await p.evaluate(() => document.getElementById('scratchPad').classList.contains('open')))) await p.click('#scratchToggleBtn'); await p.waitForTimeout(300); };
  const PNG1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
  const errsAll = [];

  // 1) "ดูทด" หลังอัปโหลดเสร็จ (หน้าทบทวนเปิดค้าง)
  {
    const { ctx, page, errs } = await openB(baseCache({ exams: [bex('b1')], questions: { b1: [bq('q1', 1, 'A'), bq('q2', 2, 'B')] }, members: [{ pin: '1', name: 'ณนนท์' }] }));
    await page.evaluate((png) => { FirebaseSync.ready = () => true; FirebaseSync.saveDoc = async () => true; FirebaseSync.uploadBlob = async () => png; }, PNG1);
    await page.evaluate(() => navigate('take', { id: 'b1', takerName: 'ณนนท์' })); await mood(page);
    await openPad(page); await drawOn(page, 60, 60); await pick(page, 'A');
    await submit(page); await page.waitForTimeout(2000);
    await page.evaluate(() => document.querySelector('#reviewQList .scratchViewBtn')?.click()); await page.waitForTimeout(400);
    const v = await page.evaluate(() => ({ viewer: !!document.getElementById('scratchViewer'), toasts: window.__toasts.filter(t => /ไม่พบรูป/.test(t)) }));
    check('bugfix1103: ดูทดหลังรูปขึ้น cloud เสร็จ (หน้าทบทวนเปิดค้าง) → เปิดรูปได้ ไม่ขึ้น "ไม่พบรูปกระดาษทด"', v.viewer && !v.toasts.length, JSON.stringify(v));
    errsAll.push(...errs); await ctx.close();
  }
  // 2) โหมดยาก มีข้อรอตรวจ → สรุป "ถูก 6/8"
  {
    const pqs = [], qs = [];
    for (let i = 1; i <= 10; i++) { pqs.push({ qid: 'q' + i, no: i, page: 1, chosen: '1', correct: i <= 8 ? (i <= 6 ? '1' : '2') : null, isCorrect: i <= 6, isFree: false, counted: i <= 8, ...(i > 8 ? { pending: true } : {}) }); qs.push(bq('q' + i, i, 'A', i <= 8 ? { hardAnswer: i <= 6 ? '1' : '2' } : {})); }
    const a = { id: 'ha', examId: 'hx', examTitle: 'ยาก', examSubject: 'คณิตศาสตร์', examType: 'hard', hardMode: true, takerName: 'ณนนท์', submittedAt: new Date().toISOString(), usedSeconds: 60, score: 6, total: 8, answers: {}, perQuestion: pqs, practiceMode: false, halfMode: false };
    const { ctx, page, errs } = await openB(baseCache({ exams: [bex('hx', { hardPdfUrl: 'https://x/h.pdf', questionCount: 10 })], questions: { hx: qs }, attempts: [a] }));
    await page.evaluate(() => navigate('review', { attemptId: 'ha' })); await page.waitForTimeout(500);
    const sum = await page.evaluate(() => document.getElementById('reviewSummaryLine').textContent);
    check('bugfix1103: โหมดยากมีข้อรอตรวจ 2 ข้อ → บรรทัดสรุปหน้าทบทวน "ถูก 6/8"', /ถูก 6\/8/.test(sum), sum);
    errsAll.push(...errs); await ctx.close();
  }
  // 3) เริ่มชุดใหม่ทั้งหมด → เซ็ตเดิมปิด / 6) การบ้านไม่ปิดจนเซ็ตครบ / 8ก) ไม่ตอบสักข้อ → ไม่บันทึก
  {
    const c = baseCache({ exams: [bex('b3'), bex('b6')], questions: { b3: [bq('q1', 1, 'A'), bq('q2', 2, 'B'), bq('q3', 3, 'C')], b6: [bq('q1', 1, 'A'), bq('q2', 2, 'B')] }, members: [{ pin: '1', name: 'ณนนท์' }], assignments: [{ id: 'as1', examId: 'b6', examTitle: 'ชุด b6', assignedTo: 'ณนนท์', status: 'pending', createdAt: new Date().toISOString() }] });
    const { ctx, page, errs } = await openB(c);
    // 8ก
    await startSet(page, 'b3', 2, 3); await submit(page);
    const z = await page.evaluate(() => ({ n: Store.load().attempts.filter(a => a.examId === 'b3').length, meme: window.__meme.length, page: window._currentPage, toast: window.__toasts.some(t => /ยังไม่ได้ตอบ/.test(t)) }));
    check('bugfix1103: ฝึกตั้งเป้าไม่ได้ตอบสักข้อแล้วส่ง → ไม่บันทึกผล 0/0, ไม่ขึ้นหน้าคะแนน, มีข้อความแจ้ง', z.n === 0 && z.meme === 0 && z.toast && z.page !== 'review', JSON.stringify(z));
    // 3
    await startSet(page, 'b3', 1, 3); await pick(page, 'A'); await submit(page);
    await page.evaluate(() => navigate('exam', { id: 'b3' })); await page.waitForTimeout(250);
    await page.evaluate(() => document.getElementById('examStartPracticeBtn').click()); await page.waitForTimeout(150);
    await page.evaluate(() => document.getElementById('psRestart').click()); await page.waitForTimeout(150);
    await page.evaluate(() => document.getElementById('psWhole').click()); await mood(page);
    await page.evaluate(() => document.getElementById('takeExitBtn').click()); await page.waitForTimeout(300);
    const still = await page.evaluate(() => !!findPendingPractice(Store.load(), 'b3', 'ณนนท์'));
    check('bugfix1103: "เริ่มชุดใหม่ทั้งหมด" แล้วเลือกฝึกทั้งชุด → เซ็ตเดิมปิด (ไม่ค้าง/เปิดเฉลย)', !still, '');
    await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('nanont:takeResume')).forEach(k => localStorage.removeItem(k)));
    // 6
    await startSet(page, 'b6', 1, 3); await pick(page, 'A'); await submit(page);
    const as1 = await page.evaluate(() => Store.load().assignments[0].status);
    await startSet(page, 'b6', 1, 3); await pick(page, 'B'); await submit(page);
    const as2 = await page.evaluate(() => Store.load().assignments[0].status);
    check('bugfix1103: การบ้าน + ฝึกตั้งเป้า → ยังค้างหลังรอบแรก, ปิดเมื่อทำครบเซ็ต', as1 === 'pending' && as2 === 'done', JSON.stringify([as1, as2]));
    errsAll.push(...errs); await ctx.close();
  }
  // 4) resume รอบเก่าไม่ถูกใช้กับเป้าใหม่
  {
    const { ctx, page, errs } = await openB(baseCache({ exams: [bex('b4')], questions: { b4: [bq('q1', 1, 'A'), bq('q2', 2, 'B'), bq('q3', 3, 'C'), bq('q4', 4, 'D')] }, members: [{ pin: '1', name: 'ณนนท์' }] }));
    await startSet(page, 'b4', 2, 5); await pick(page, 'A'); await page.waitForTimeout(1300);
    await page.evaluate(() => document.getElementById('takeExitBtn').click()); await page.waitForTimeout(300);
    await startSet(page, 'b4', 4, 20);
    await page.waitForTimeout(300);
    const s = await page.evaluate(() => ({ pop: !!document.getElementById('_resumeOverlay'), n: _takeState.qsList.length, ans: Object.keys(_takeState.answers).length, setMin: _takeState.setMin }));
    check('bugfix1103: ออกกลางรอบ (2 ข้อ 5 นาที) แล้วตั้งเป้าใหม่ 4 ข้อ 20 นาที → ไม่เด้ง "ทำต่อ" รอบเก่า, เริ่มใหม่ไม่มีคำตอบเก่า', !s.pop && s.n === 4 && s.ans === 0 && s.setMin === 20, JSON.stringify(s));
    errsAll.push(...errs); await ctx.close();
  }
  // 5) พับแอปขณะทดข้อปัจจุบัน → เปิดใหม่ทำต่อ รอยทดยังอยู่ / 7) วาดเร็วก่อนรอยเดิมโหลดเสร็จ → รอยเดิมไม่หาย
  {
    const c = baseCache({ exams: [bex('b5')], questions: { b5: [bq('q1', 1, 'A'), bq('q2', 2, 'B')] }, members: [{ pin: '1', name: 'ณนนท์' }] });
    const { ctx, page, errs } = await openB(c);
    await page.evaluate(() => navigate('take', { id: 'b5', takerName: 'ณนนท์' })); await mood(page);
    await openPad(page); await pick(page, 'A'); await drawOn(page, 60, 60); await page.waitForTimeout(1300);
    const ink1 = await page.evaluate(inkJs);
    await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('pagehide')); });
    await page.waitForTimeout(400);
    await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForTimeout(1800);
    await page.evaluate((c) => { sessionStorage.setItem('appSession', JSON.stringify({ role: 'student', name: 'ณนนท์', ts: Date.now() })); Store._cloudLoaded = true; Store._cache = c; }, c);
    await page.evaluate(STUB);
    await page.evaluate(() => { const g = PdfDB.get; PdfDB.get = (k) => new Promise(r => setTimeout(() => r(g(k)), 700)); });
    await page.evaluate(() => navigate('take', { id: 'b5', takerName: 'ณนนท์' })); await page.waitForTimeout(600);
    await page.evaluate(() => [...document.querySelectorAll('#_resumeOverlay button')].find(b => /ทำต่อ/.test(b.textContent))?.click()); await page.waitForTimeout(200);
    await openPad(page);
    await drawOn(page, 250, 250); // วาดทันทีก่อนรอยเดิม (โหลดช้า 700ms) เสร็จ
    await page.waitForTimeout(1400);
    const ink2 = await page.evaluate(inkJs);
    check('bugfix1103: พับแอปขณะทดข้อปัจจุบัน → เปิดใหม่ทำต่อ รอยเดิมยังอยู่ + วาดทันทีก่อนโหลดเสร็จรอยเดิมไม่หาย', ink1 > 0 && ink2 > ink1 * 1.5, JSON.stringify({ ink1, ink2 }));
    errsAll.push(...errs); await ctx.close();
  }
  // 9) ครูกด ✓ แล้ว "ล้าง" ข้อที่ยังไม่ได้ทำ (โหมดยาก+ตั้งเป้า)
  {
    const c = baseCache({ exams: [bex('b9', { hardPdfUrl: 'https://x/h.pdf' })], questions: { b9: [bq('q1', 1, 'A', { hardAnswer: '1' }), bq('q2', 2, 'B', { hardAnswer: '2' }), bq('q3', 3, 'C', { hardAnswer: '3' })] }, members: [{ pin: '1', name: 'ณนนท์' }] });
    const { ctx, page, errs } = await openB(c);
    await page.evaluate(() => navigate('exam', { id: 'b9' })); await page.waitForTimeout(250);
    await page.evaluate(() => { document.getElementById('examHardToggle').click(); document.getElementById('examStartPracticeBtn').click(); }); await page.waitForTimeout(150);
    await page.evaluate(() => { const a = document.getElementById('psN'); a.value = '1'; a.dispatchEvent(new Event('change')); document.getElementById('psStart').click(); }); await mood(page);
    await page.evaluate(() => [...document.querySelectorAll('#takeChoices .numKeypadBtn')].find(b => b.textContent === '1').click());
    await submit(page);
    const id = await page.evaluate(() => Store.load().attempts[0].id);
    const before = await page.evaluate((id) => { const a = Store.load().attempts.find(x => x.id === id); return [a.score, a.total]; }, id);
    await page.evaluate(() => sessionStorage.setItem('appSession', JSON.stringify({ role: 'teacher', name: 'Admin', ts: Date.now() })));
    await page.evaluate((id) => navigate('review', { attemptId: id }), id); await page.waitForTimeout(400);
    await page.evaluate(() => document.querySelector('#reviewQList .hardTick[data-tick-no="2"] button[data-v="ok"]')?.click()); await page.waitForTimeout(300);
    await page.evaluate(() => document.querySelector('#reviewQList .hardTick[data-tick-no="2"] button[data-v="clr"]')?.click()); await page.waitForTimeout(300);
    const after = await page.evaluate((id) => { const a = Store.load().attempts.find(x => x.id === id); return [a.score, a.total, a.perQuestion.find(p => p.no === 2).counted]; }, id);
    check('bugfix1103: ครูกด ✓ แล้ว "ล้าง" ข้อที่ลูกยังไม่ได้ทำ (ฝึกตั้งเป้า) → คะแนนกลับเท่าเดิม ข้อนั้นไม่นับ', after[0] === before[0] && after[1] === before[1] && after[2] === false, JSON.stringify({ before, after }));
    errsAll.push(...errs); await ctx.close();
  }
  // 10) ลบผลสอบที่รูปทดยังค้างคิว → ไม่อัปโหลด / 11) คิวไม่ติด: รูปแรกล้ม รูปถัดไปยังขึ้น / 8ข) ค่าเฉลี่ยสถิติข้ามผล 0/0
  {
    const att0 = (id, total, score) => ({ id, examId: 'bx', examTitle: 'ชุด bx', examSubject: 'คณิตศาสตร์', examType: 'mc', takerName: 'ณนนท์', submittedAt: new Date().toISOString(), usedSeconds: 60, score, total, answers: {}, perQuestion: [], practiceMode: false, halfMode: false });
    const c = baseCache({ exams: [bex('bx')], questions: { bx: [bq('q1', 1, 'A')] }, attempts: [att0('k1', 4, 3), att0('k2', 4, 2), att0('k0', 0, 0)], members: [{ pin: '1', name: 'ณนนท์' }] });
    const { ctx, page, errs } = await openB(c);
    const r = await page.evaluate(async (png) => {
      const cv = document.createElement('canvas'); cv.width = 200; cv.height = 80; const x = cv.getContext('2d'); x.fillStyle = '#111'; x.fillRect(10, 10, 60, 30);
      const rec = { data: cv.toDataURL('image/png'), w: 200, h: 80, no: 1, ts: Date.now() };
      await PdfDB.put(scratchKey('gone', 'q1'), rec); await PdfDB.put(scratchKey('k1', 'q1'), rec); await PdfDB.put(scratchKey('k2', 'q1'), rec);
      localStorage.setItem('nanont:scratchPending', JSON.stringify([{ aid: 'gone', owner: 'deleted_att', qid: 'q1', no: 1 }, { aid: 'k1', owner: 'k1', qid: 'q1', no: 1 }, { aid: 'k2', owner: 'k2', qid: 'q1', no: 1 }]));
      window.__up = []; FirebaseSync.ready = () => true; FirebaseSync.saveDoc = async () => true;
      FirebaseSync.uploadBlob = async (b, name) => { window.__up.push(name); if (name.includes('k1')) { const e = new Error('denied'); e.code = 'storage/unauthorized'; throw e; } return png; };
      await ScratchSync.flush();
      return { up: window.__up, pend: JSON.parse(localStorage.getItem('nanont:scratchPending') || '[]').map(x => x.owner), goneIdb: !!(await PdfDB.get(scratchKey('gone', 'q1'))), k2: !!(Store.load().attempts.find(a => a.id === 'k2').scratch || {}).q1 };
    }, PNG1);
    check('bugfix1103: คิวรูปทด — ผลสอบถูกลบแล้วไม่อัปโหลด (ทิ้งจากคิว+เครื่อง), รูปที่ล้มไม่ขวางรูปถัดไป', !r.up.some(n => n.includes('deleted_att')) && !r.goneIdb && r.k2 && JSON.stringify(r.pend) === '["k1"]', JSON.stringify(r));
    await page.evaluate(() => navigate('stats')); await page.waitForTimeout(500);
    const avg = await page.evaluate(() => { const m = document.body.innerText.match(/(\d+)%\s*\n\s*เฉลี่ย ·/); return m ? m[1] : ''; });
    check('bugfix1103: หน้าสถิติ — ค่าเฉลี่ยข้ามผล 0/0 (3/4 กับ 2/4 → 63%)', avg === '63', String(avg));
    errsAll.push(...errs); await ctx.close();
  }
  check('bugfix1103: ไม่มี error ในหน้า', errsAll.length === 0, JSON.stringify(errsAll));
}


// ─────────────────────────────────────────────────────────────────
// Section: summaryScratch (v48.90p → production v48.71, ชี้ index.html) — รูปสรุปผลสอบ (📸) ต่อท้ายด้วยหน้า "กระดาษทด" ของแต่ละข้อ
// (เลขข้อ + ผล + คำตอบ→เฉลย + รูปทด, 6 ข้อ/ภาพ), รูปจาก cloud โหลดเป็น blob ก่อนวาด, รูปในเครื่องที่ยังไม่ขึ้น cloud ก็ใส่ได้, โหลดไม่ได้ → ข้าม + แจ้ง
// ─────────────────────────────────────────────────────────────────
currentSection = 'summaryScratch';
{
  const SC2_FILE = 'index.html';
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
  const mk = (scratchNos, extra = {}) => {
    const qs = [], pq = [], ans = {}, scratch = {};
    for (let i = 1; i <= 10; i++) {
      const c = 'ABCD'[i % 4], wrong = [2, 7].includes(i), ch = wrong ? 'ABCD'[(i + 1) % 4] : c;
      qs.push({ id: 'q' + i, no: i, number: i, page: Math.ceil(i / 4), correct: c, choices: { A: 'a', B: 'b', C: 'c', D: 'd' } });
      ans['q' + i] = ch; pq.push({ qid: 'q' + i, no: i, page: Math.ceil(i / 4), chosen: ch, correct: c, isCorrect: !wrong, elapsedMs: 20000 + i * 1000, visited: true, changes: 0 });
    }
    scratchNos.forEach(n => { scratch['q' + n] = (extra.bad || []).includes(n) ? 'https://img.test/missing.jpg' : `https://img.test/s${n}.png`; });
    const att = { id: 'sa1', examId: 'se1', examTitle: 'ชุดรูปทด', examSubject: 'คณิตศาสตร์', examType: 'mc', takerName: 'ณนนท์', submittedAt: '2026-11-05T01:00:00.000Z', usedSeconds: 600, score: 8, total: 10, answers: ans, perQuestion: pq, practiceMode: false, halfMode: false, ...(scratchNos.length ? { scratch } : {}) };
    return baseCache({ exams: [mkExam('se1', 'ชุดรูปทด', 'คณิตศาสตร์', { questionCount: 10 })], questions: { se1: qs }, attempts: [att], members: [{ pin: '1', name: 'ณนนท์' }] });
  };
  const run = async (cache, prep) => {
    const r = await newSeededPage({ file: SC2_FILE, cache, viewport: { width: 1180, height: 820 } });
    const errs = []; r.page.on('pageerror', e => errs.push(e.message));
    await r.ctx.route('https://img.test/**', route => route.request().url().includes('missing') ? route.fulfill({ status: 404, body: '' }) : route.fulfill({ status: 200, contentType: 'image/png', body: PNG, headers: { 'access-control-allow-origin': '*' } }));
    await r.page.evaluate(() => {
      window.__h2c = []; window.__toasts = []; const t0 = window.toast; window.toast = (m) => { window.__toasts.push(m); return t0 && t0(m); };
      window.html2canvas = async (el, opts) => { window.__h2c.push({ text: el.textContent.replace(/\s+/g, ' '), cards: [...el.querySelectorAll('.shScr')].map(c => c.querySelector('.shScrHd').textContent.replace(/\s+/g, '')), imgs: [...el.querySelectorAll('.shScr img')].map(i => i.src.slice(0, 5)) }); const c = document.createElement('canvas'); c.width = 10; c.height = 10; return c; };
      localStorage.removeItem('nanont:scratchPending');
    });
    if (prep) await r.page.evaluate(prep);
    await r.page.evaluate(() => captureAttemptSummary('sa1', null)); await r.page.waitForTimeout(600);
    const out = await r.page.evaluate(() => ({ h: window.__h2c, toasts: window.__toasts, modal: document.querySelectorAll('#shotModalBody img').length }));
    await r.ctx.close(); return { ...out, errs };
  };
  // 1) 3 ข้อ → +1 ภาพกระดาษทด เรียงตามเลขข้อ ระบุข้อ/ผล
  const r1 = await run(mk([9, 2, 5]));
  const sp = r1.h[1] || {};
  check('summaryScratch: ผลที่มีรูปทด 3 ข้อ → รูปสรุปเดิม + ภาพ "กระดาษทด" 1 ภาพ (รวม 2 รูปในหน้าต่าง)', r1.h.length === 2 && r1.modal === 2 && /กระดาษทด/.test(sp.text || ''), JSON.stringify({ n: r1.h.length, modal: r1.modal }));
  check('summaryScratch: การ์ดเรียงตามเลขข้อ (2, 5, 9) ระบุข้อ + ผล ✓/✕ และรูปเป็น blob ในเครื่อง (ไม่ติด CORS)', JSON.stringify(sp.cards) === JSON.stringify(['ข้อ2✕ผิด', 'ข้อ5✓ถูก', 'ข้อ9✓ถูก']) && (sp.imgs || []).every(s => s === 'blob:'), JSON.stringify(sp));
  check('summaryScratch: การ์ดข้อผิดมีคำตอบที่เลือก → เฉลย + หน้า PDF + เวลา', /ข้อ 2[\s\S]*→[\s\S]*หน้า 1[\s\S]*⏱ 00:22/.test(sp.text || ''), (sp.text || '').slice(0, 400));
  // 2) 8 ข้อ → 2 ภาพ (6 + 2)
  const r2 = await run(mk([1, 2, 3, 4, 5, 6, 7, 8]));
  check('summaryScratch: รูปทด 8 ข้อ → แบ่ง 2 ภาพ (6 + 2) ป้าย "ภาพ 1/2", "ภาพ 2/2"', r2.h.length === 3 && r2.h[1].cards.length === 6 && r2.h[2].cards.length === 2 && /ภาพ 1\/2/.test(r2.h[1].text) && /ภาพ 2\/2/.test(r2.h[2].text), JSON.stringify(r2.h.map(x => x.cards.length)));
  // 3) รูปบน cloud โหลดไม่ได้ + รูปในเครื่องที่ยังไม่ขึ้น cloud
  const r3 = await run(mk([3], { bad: [3] }), async () => {
    const c = document.createElement('canvas'); c.width = 200; c.height = 80; const x = c.getContext('2d'); x.fillStyle = '#111'; x.fillRect(10, 10, 80, 30);
    await PdfDB.put(scratchKey('sa1', 'q6'), { data: c.toDataURL('image/png'), w: 200, h: 80, no: 6, ts: Date.now() });
    localStorage.setItem('nanont:scratchPending', JSON.stringify([{ aid: 'sa1', owner: 'sa1', qid: 'q6', no: 6 }]));
  });
  check('summaryScratch: รูปในเครื่อง (ยังไม่ขึ้น cloud) ใส่ได้, รูปที่โหลดไม่ได้ข้าม + แจ้ง "โหลดรูปกระดาษทดไม่ได้ 1 ข้อ" ไม่ล้ม', r3.h.length === 2 && JSON.stringify(r3.h[1].cards) === JSON.stringify(['ข้อ6✓ถูก']) && r3.toasts.some(m => /โหลดรูปกระดาษทดไม่ได้ 1 ข้อ/.test(m)), JSON.stringify({ cards: (r3.h[1] || {}).cards, toasts: r3.toasts }));
  // 4) ไม่มีรูปทด → เหมือนเดิม
  const r4 = await run(mk([]));
  check('summaryScratch: ผลที่ไม่มีรูปทด → รูปสรุป 1 ภาพเหมือนเดิม', r4.h.length === 1 && r4.modal === 1, JSON.stringify({ n: r4.h.length }));
  check('summaryScratch: ไม่มี error ในหน้า', [...r1.errs, ...r2.errs, ...r3.errs, ...r4.errs].length === 0, JSON.stringify([...r1.errs, ...r2.errs, ...r3.errs, ...r4.errs]));
}

// ─────────────────────────────────────────────────────────────────
// Section: hwSet (v48.91p → production v48.72; บั๊กรอบหา v48.92p → production v48.73; v48.93p → production v48.74; v48.94p → production v48.75, ชี้ index.html) — "ชุดฝึกที่พ่อกำหนด": ครูเลือกข้อ + ตั้งเวลา ส่งเป็นการบ้าน/ลิงก์ (?exam=&hw=),
// ปุ่มเลือกเร็ว "เคยผิด"/"ยังไม่เคยทำ", ลูกเห็นการ์ดในหน้าเริ่มทำ → ทำเฉพาะข้อที่เลือก, ค้างทำต่อได้ (เวลาตามสัดส่วน),
// ครบแล้วปิดการบ้าน + เปิดเฉลย, ไม่ปนกับฝึกตั้งเป้าที่ลูกตั้งเอง, ลิงก์ของคนอื่น/ยกเลิกแล้ว → แจ้ง
// ─────────────────────────────────────────────────────────────────
currentSection = 'hwSet';
{
  const HW_FILE = 'index.html';
  const hq = (id, no, correct, extra = {}) => ({ id, no, number: no, page: 1, correct, choices: { A: 'a', B: 'b', C: 'c', D: 'd' }, ...extra });
  const pqr = (qid, no, ok) => ({ qid, no, isCorrect: ok, chosen: ok ? 'A' : 'B', correct: 'A' });
  const cacheH = (over = {}) => baseCache({
    exams: [mkExam('h1', 'ชุดการบ้าน', 'คณิตศาสตร์', { questionCount: 8, durationSeconds: 1600, pdfUrl: 'https://x/h.pdf' })],
    questions: { h1: [hq('q1', 1, 'A'), hq('q2', 2, 'B'), hq('q3', 3, 'C'), hq('q4', 4, 'D'), hq('q5', 5, 'A', { isFree: true }), hq('q6', 6, 'A'), hq('q7', 7, 'B'), hq('q8', 8, 'C')] },
    members: [{ pin: '311257', name: 'ณนนท์' }, { pin: '222333', name: 'น้อง' }],
    attempts: [
      { id: 'old1', examId: 'h1', takerName: 'ณนนท์', practiceMode: true, submittedAt: '2026-10-01T10:00:00Z', score: 2, total: 4, answers: {}, perQuestion: [pqr('q1', 1, true), pqr('q2', 2, false), pqr('q3', 3, false), pqr('q4', 4, true)] },
      { id: 'old2', examId: 'h1', takerName: 'ณนนท์', practiceMode: true, submittedAt: '2026-10-05T10:00:00Z', score: 1, total: 1, answers: {}, perQuestion: [pqr('q3', 3, true)] },
    ],
    ...over,
  });
  const stub = (page) => page.evaluate(() => { const st = document.createElement('style'); st.textContent = '#offlineBanner{display:none!important;pointer-events:none!important}'; document.head.appendChild(st); PdfViewer.create = () => ({ loadUrl: async () => {}, setPage() {}, destroy() {} }); window.confirm = () => true; MemeScore.show = (a, b, cb) => { if (cb) cb(); }; window.__t = []; const t0 = window.toast; window.toast = (m) => { window.__t.push(m); return t0 && t0(m); }; });
  const mood = async (page) => { await page.waitForTimeout(450); if (await page.$('.takeOverlay button[data-val="good"]')) await page.click('.takeOverlay button[data-val="good"]'); await page.waitForTimeout(300); };
  const pick = (page, l) => page.evaluate((l) => { [...document.querySelectorAll('#takeChoices .choice')].find(el => el.textContent.trim() === ({ A: 'ก', B: 'ข', C: 'ค', D: 'ง' })[l]).click(); }, l);
  const goNo = (page, no) => page.evaluate((no) => { [...document.querySelectorAll('#takeNums .numBtn')].find(b => b.textContent.trim() === String(no)).click(); }, no);
  const submit = async (page) => {
    await page.click('#takeSubmitBtn'); await page.waitForTimeout(400);
    await page.evaluate(() => { document.querySelector('body > div[style*="fixed"] button[data-val="ok"]')?.click(); }); await page.waitForTimeout(300);
    await page.evaluate(() => { document.querySelector('[data-n="1"]')?.click(); document.querySelector('#_predConfirm')?.click(); }); await page.waitForTimeout(900);
  };
  const errs = [];

  // 1) ครู: หน้าต่างส่งการบ้าน → แท็บ "เลือกข้อเอง"
  const { ctx, page } = await newSeededPage({ file: HW_FILE, cache: cacheH() });
  page.on('pageerror', e => errs.push(e.message));
  await stub(page);
  await page.evaluate(() => _showAssignModal('h1', 'ชุดการบ้าน', 'คณิตศาสตร์'));
  await page.click('[data-asg-tab="pick"]'); await page.waitForTimeout(100);
  const t1 = await page.evaluate(() => { const p = document.getElementById('asgPanePick'); return { whole: getComputedStyle(document.getElementById('asgPaneWhole')).display, who: [...p.querySelectorAll('[data-pick-who]')].map(b => b.textContent), grid: [...p.querySelectorAll('.hwPickGrid button')].map(b => b.textContent.trim() + (b.disabled ? 'x' : '')), wrong: p.querySelector('[data-pick-quick="wrong"]').textContent, never: p.querySelector('[data-pick-quick="never"]').textContent, send: p.querySelector('#hwPickSend').disabled }; });
  check('hwSet: ครูเปิด "ส่งการบ้าน" → แท็บ "เลือกข้อเอง" มีเลือกเด็ก 2 คน + ตารางเลขข้อ (ข้อฟรีกดไม่ได้) + ปุ่มส่งยังกดไม่ได้', t1.whole === 'none' && t1.who.join() === 'ณนนท์,น้อง' && t1.grid.join() === '1,2,3,4,5x,6,7,8' && t1.send, JSON.stringify(t1));
  check('hwSet: ปุ่มเร็ว "เคยผิด" นับจากผลล่าสุดต่อข้อ (ข้อ 3 ผิดแล้วแก้ถูก → ไม่นับ) = 1, "ยังไม่เคยทำ" = 3 (6, 7, 8 — ไม่นับข้อฟรี)', /เคยผิด \(1\)/.test(t1.wrong) && /ยังไม่เคยทำ \(3\)/.test(t1.never), JSON.stringify(t1));
  await page.click('[data-pick-quick="wrong"]'); await page.click('[data-pick-quick="never"]');
  await page.evaluate(() => document.querySelector('[data-pick-q="q7"]').click()); // เอาข้อ 7 ออก
  const t2 = await page.evaluate(() => ({ on: [...document.querySelectorAll('[data-pick-q][aria-pressed="true"]')].map(b => b.dataset.pickQ), min: document.getElementById('hwPickMin').value, btn: document.getElementById('hwPickSend').textContent }));
  check('hwSet: กด "เคยผิด" + "ยังไม่เคยทำ" (รวมกัน) แล้วกดเอาข้อ 7 ออก → เลือก 2, 6, 8 · เวลาแนะนำ 10 นาที (200 วิ/ข้อ × 3)', t2.on.join() === 'q2,q6,q8' && t2.min === '10' && /ส่งการบ้าน · 3 ข้อ · 10 นาที/.test(t2.btn), JSON.stringify(t2));
  await page.click('#hwPickSend'); await page.waitForTimeout(200);
  const asg = await page.evaluate(() => Store.load().assignments.find(a => a.examId === 'h1'));
  const t3 = await page.evaluate(() => ({ sent: !!document.querySelector('#asgPanePick .hwPickSent'), txt: document.querySelector('#asgPanePick').textContent.replace(/\s+/g, ' '), modal: !!document.getElementById('assignModal') }));
  check('hwSet: กดส่ง → การบ้านมี set {qids 2,6,8, minutes 10} ของ ณนนท์ · หน้าต่างยังเปิด แสดง "ส่งแล้ว" + "3 ข้อ · 10 นาที · ข้อ 2, 6, 8" + ปุ่มแชร์ลิงก์', asg && asg.assignedTo === 'ณนนท์' && asg.status === 'pending' && JSON.stringify(asg.set) === JSON.stringify({ qids: ['q2', 'q6', 'q8'], minutes: 10 }) && t3.sent && t3.modal && /3 ข้อ · 10 นาที · ข้อ 2, 6, 8/.test(t3.txt) && /แชร์ลิงก์ให้ ณนนท์/.test(t3.txt), JSON.stringify({ asg, t3 }));
  await page.evaluate(() => { window.__sh = []; navigator.share = (d) => { window.__sh.push(d); return Promise.resolve(); }; document.querySelector('[data-pick-share]').click(); });
  const sh = await page.evaluate(() => window.__sh[0]);
  check('hwSet: แชร์ลิงก์ → ลิงก์หน้าจริง ?exam=h1&hw=<id การบ้าน> + ข้อความบอกจำนวนข้อ/เวลา', sh && sh.url === 'https://smitharnonwattana-svg.github.io/Quiz-app/?exam=h1&hw=' + encodeURIComponent(asg.id) && /3 ข้อ · 10 นาที/.test(sh.text) && /การบ้าน/.test(sh.title), JSON.stringify(sh));
  await page.evaluate(() => _assignToStudent('ณนนท์', 'h1', 'ชุดการบ้าน', 'คณิตศาสตร์', { qids: ['q1'], minutes: 3 }));
  check('hwSet: ส่งซ้ำชุดเดิมให้เด็กคนเดิม (ยังค้าง) → ไม่สร้างซ้ำ', (await page.evaluate(() => Store.load().assignments.filter(a => a.examId === 'h1' && a.status === 'pending').length)) === 1, '');
  await page.evaluate(() => document.getElementById('assignModal')?.remove());
  await page.evaluate(() => _showAssignModal('h1', 'ชุดการบ้าน', 'คณิตศาสตร์'));
  const t4 = await page.evaluate(() => document.querySelector('[data-asg-row="ณนนท์"]').textContent.replace(/\s+/g, ' '));
  check('hwSet: แท็บ "ทั้งชุด" ขึ้น "ส่งแล้ว" ให้ ณนนท์ (กติกาเดิม: ชุดเดียวกันค้างได้ 1 รายการ)', /ส่งแล้ว/.test(t4), t4);
  await page.evaluate(() => document.getElementById('assignModal').remove());
  await ctx.close();

  // 2) ลูก: กระดิ่ง → การ์ดชุดฝึก → รอบ 1 (ตอบ 1 ใน 3 ข้อ)
  const cacheKid = () => cacheH({ assignments: [{ ...asg }] });
  const { ctx: c2, page: p2 } = await newSeededPage({ file: HW_FILE, cache: cacheKid(), role: 'student', name: 'ณนนท์' });
  p2.on('pageerror', e => errs.push(e.message));
  await stub(p2);
  check('hwSet: ป้ายในกระดิ่ง "3 ข้อ · 10 นาที · ข้อ 2, 6, 8"', (await p2.evaluate((id) => _hwSetLabel(Store.load().assignments.find(a => a.id === id)), asg.id)) === '3 ข้อ · 10 นาที · ข้อ 2, 6, 8', '');
  await p2.evaluate((id) => _doAssignment(id, 'h1'), asg.id); await p2.waitForTimeout(300);
  const k1 = await p2.evaluate(() => { const c = document.querySelector('.hwSetCard'); return c && { txt: c.textContent.replace(/\s+/g, ' '), btn: document.getElementById('hwSetStartBtn').textContent, top: c.getBoundingClientRect().top < document.getElementById('examStartBtn').getBoundingClientRect().top, page: window._currentPage }; });
  check('hwSet: "ทำเลย" → หน้าเริ่มทำมีการ์ด "ชุดฝึกที่พ่อกำหนด · 3 ข้อ · 10 นาที · ข้อ 2, 6, 8" อยู่บนปุ่มเดิม + ปุ่ม "เริ่มทำ · 3 ข้อ · 10 นาที"', k1 && k1.page === 'exam' && /ชุดฝึกที่พ่อกำหนด/.test(k1.txt) && /3 ข้อ · 10 นาที/.test(k1.txt) && /ข้อ 2, 6, 8/.test(k1.txt) && /เริ่มทำ · 3 ข้อ · 10 นาที/.test(k1.btn) && k1.top, JSON.stringify(k1));
  await p2.click('#hwSetStartBtn'); await mood(p2);
  const k2 = await p2.evaluate(() => ({ nos: _takeState.qsList.map(q => q.no), title: document.getElementById('takeExamTitle').textContent, timer: document.getElementById('takeTimer').textContent, hw: _takeState.hwId, quota: document.getElementById('takeQNoWrap').textContent.trim() }));
  check('hwSet: เริ่ม → เห็นเฉพาะข้อ 2, 6, 8 หัว "[การบ้าน · 3 ข้อ 10 นาที]" นับถอยหลัง 10:00 ตอบได้ทุกข้อ (ตอบ 0/3)', k2.nos.join() === '2,6,8' && /^\[การบ้าน · 3 ข้อ 10 นาที\]/.test(k2.title) && /^(10:00|09:5\d)$/.test(k2.timer) && k2.hw === asg.id && k2.quota === 'ตอบ 0/3', JSON.stringify(k2));
  await pick(p2, 'B'); // ข้อ 2 ถูก
  await submit(p2);
  let at = await p2.evaluate(() => { const a = Store.load().attempts.find(x => x.hwId); return a && { id: a.id, hw: a.hwId, scope: a.setScope, pq: a.perQuestion.map(p => p.no + (p.counted === false ? '-' : '')), score: a.score, total: a.total, done: !!a.setDoneAt }; });
  const st1 = await p2.evaluate((id) => ({ status: Store.load().assignments.find(a => a.id === id).status, own: !!findPendingPractice(Store.load(), 'h1', 'ณนนท์'), hwp: (findPendingPractice(Store.load(), 'h1', 'ณนนท์', id) || {}).qids }), asg.id);
  check('hwSet: ส่งรอบ 1 (ตอบ 1/3) → ผล hwId + setScope, เก็บเฉพาะข้อในชุด (2 ✓, 6/8 ค้าง) 1/1, การบ้านยังค้าง', at && at.hw === asg.id && at.scope.join() === 'q2,q6,q8' && at.pq.join() === '2,6-,8-' && at.score === 1 && at.total === 1 && !at.done && st1.status === 'pending', JSON.stringify({ at, st1 }));
  check('hwSet: เซ็ตการบ้านไม่ปนกับฝึกตั้งเป้าที่ลูกตั้งเอง (ไม่มีเซ็ตของตัวเองค้าง) · ข้อค้างของการบ้าน = 6, 8', !st1.own && (st1.hwp || []).join() === 'q6,q8', JSON.stringify(st1));
  const r1 = await p2.evaluate(() => ({ page: window._currentPage, rows: document.querySelectorAll('#reviewQList .qItem').length, chips: document.querySelectorAll('#reviewNavChips .chip').length, locks: (document.getElementById('reviewQList').textContent.match(/ยังไม่ได้ตอบ/g) || []).length, cont: getComputedStyle(document.getElementById('reviewSetContinueBtn')).display !== 'none' ? document.getElementById('reviewSetContinueBtn').textContent : '', reveal: getComputedStyle(document.getElementById('reviewRevealBtn')).display, line: document.getElementById('reviewHalfCombinedLine').textContent, title: document.getElementById('reviewTitle').textContent }));
  check('hwSet: หน้าทบทวน — แสดงเฉพาะ 3 ข้อของการบ้าน, ข้อค้าง 2 ข้อล็อกเฉลย, "ทำแล้ว 1/3 · ค้าง 2", ปุ่มทำต่อ, ไม่มีปุ่มสละสิทธิ์ดูเฉลย', r1.page === 'review' && r1.rows === 3 && r1.chips === 3 && r1.locks === 2 && /ทำแล้ว 1\/3 ข้อ · ค้าง 2 ข้อ/.test(r1.line) && /ค้าง \(2 ข้อ\)/.test(r1.cont) && r1.reveal === 'none' && /ชุดฝึกที่พ่อกำหนด/.test(r1.title), JSON.stringify(r1));

  // 3) ฝึกซ้อมเองยังเป็นแบบเดิม (ไม่ถูกเซ็ตการบ้านทับ)
  await p2.evaluate(() => navigate('exam', { id: 'h1' })); await p2.waitForTimeout(200);
  await p2.click('#examStartPracticeBtn'); await p2.waitForTimeout(150);
  const own = await p2.evaluate(() => ({ whole: !!document.getElementById('psWhole'), pend: !!document.getElementById('psPendingInfo'), hint: document.getElementById('psHint').textContent }));
  check('hwSet: กดฝึกซ้อมเอง → แผ่นตั้งเป้าแบบใหม่ (ไม่ใช่ "ทำต่อ" ของการบ้าน) เลือกได้จาก 7 ข้อ', own.whole && !own.pend && /จาก 7 ข้อ/.test(own.hint), JSON.stringify(own));
  await p2.evaluate(() => document.getElementById('practiceSetSheet').remove());

  // 4) ทำต่อ (จากปุ่มหน้าทบทวน) → เวลาตามสัดส่วน → ครบ → ปิดการบ้าน
  await p2.evaluate((id) => navigate('review', { attemptId: id }), at.id); await p2.waitForTimeout(300);
  await p2.click('#reviewSetContinueBtn'); await p2.waitForTimeout(300);
  const k3 = await p2.evaluate(() => ({ page: window._currentPage, prog: document.querySelector('.hwSetProg')?.textContent, btn: document.getElementById('hwSetStartBtn')?.textContent }));
  check('hwSet: กด "ทำต่อ" → การ์ด "ทำแล้ว 1/3 · เหลือ 2" ปุ่ม "ทำต่อ · 2 ข้อ · 7 นาที" (10 × 2/3 ปัดขึ้น)', k3.page === 'exam' && /ทำแล้ว 1\/3 ข้อ · เหลือ 2 ข้อ/.test(k3.prog || '') && /ทำต่อ · 2 ข้อ · 7 นาที/.test(k3.btn || ''), JSON.stringify(k3));
  await p2.click('#hwSetStartBtn'); await mood(p2);
  const k4 = await p2.evaluate(() => ({ nos: _takeState.qsList.map(q => q.no), parent: _takeState.setParentId, title: document.getElementById('takeExamTitle').textContent }));
  check('hwSet: รอบ 2 = เฉพาะข้อค้าง 6, 8 ผูกกับผลเดิม หัว "[การบ้าน · 2 ข้อ 7 นาที]"', k4.nos.join() === '6,8' && k4.parent === at.id && /^\[การบ้าน · 2 ข้อ 7 นาที\]/.test(k4.title), JSON.stringify(k4));
  await pick(p2, 'A'); await goNo(p2, 8); await pick(p2, 'A'); // ข้อ 6 ถูก, ข้อ 8 ผิด
  await submit(p2);
  at = await p2.evaluate(() => { const l = Store.load().attempts.filter(x => x.hwId); const a = l[0]; return a && { n: l.length, pq: a.perQuestion.map(p => p.no + (p.counted === false ? '-' : '')), score: a.score, total: a.total, done: !!a.setDoneAt, rounds: a.practiceRounds }; });
  const st2 = await p2.evaluate((id) => ({ status: Store.load().assignments.find(a => a.id === id).status, toast: window.__t.some(m => /ทำการบ้านครบแล้ว/.test(m)) }), asg.id);
  check('hwSet: ครบทุกข้อที่เลือก → ผลเดียว 2/3, 2 รอบ, setDoneAt (ไม่ต้องทำข้ออื่นของชุด) · การบ้าน done + แจ้ง "ทำการบ้านครบแล้ว"', at && at.n === 1 && at.pq.join() === '2,6,8' && at.score === 2 && at.total === 3 && at.done && at.rounds === 2 && st2.status === 'done' && st2.toast, JSON.stringify({ at, st2 }));
  const r2 = await p2.evaluate(() => ({ locks: (document.getElementById('reviewQList').textContent.match(/ยังไม่ได้ตอบ/g) || []).length, cont: getComputedStyle(document.getElementById('reviewSetContinueBtn')).display, line: document.getElementById('reviewHalfCombinedLine').textContent }));
  check('hwSet: หน้าทบทวนหลังครบ — เฉลยเปิดทุกข้อ "ทำการบ้านครบแล้ว (2 รอบ)" ไม่มีปุ่มทำต่อ', r2.locks === 0 && r2.cont === 'none' && /ทำการบ้านครบแล้ว \(2 รอบ\)/.test(r2.line), JSON.stringify(r2));
  await p2.evaluate(() => { sessionStorage.setItem('appSession', JSON.stringify({ role: 'teacher', name: 'Admin', ts: Date.now() })); });
  await p2.evaluate((id) => navigate('review', { attemptId: id }), at.id || (await p2.evaluate(() => Store.load().attempts.find(x => x.hwId).id))); await p2.waitForTimeout(400);
  await p2.evaluate(() => document.getElementById('reviewRecalcBtn').click()); await p2.waitForTimeout(600);
  const rc = await p2.evaluate(() => { const a = Store.load().attempts.find(x => x.hwId); return [a.score, a.total, a.perQuestion.length]; });
  check('hwSet: ครู "คำนวณคะแนนใหม่" ผลการบ้าน → คิดเฉพาะข้อที่เลือก (2/3, 3 ข้อ — ไม่ดึงข้อฟรี/ข้ออื่นของชุด)', JSON.stringify(rc) === '[2,3,3]', JSON.stringify(rc));
  await p2.evaluate(() => { sessionStorage.setItem('appSession', JSON.stringify({ role: 'student', name: 'ณนนท์', ts: Date.now() })); });
  await p2.evaluate((id) => navigate('exam', { id: 'h1', hw: id }), asg.id); await p2.waitForTimeout(300);
  const k5 = await p2.evaluate(() => ({ card: !!document.querySelector('.hwSetCard'), toast: window.__t.slice(-1)[0] }));
  check('hwSet: เปิดลิงก์การบ้านที่ทำครบแล้ว → ไม่มีการ์ด + แจ้ง "ทำครบแล้ว"', !k5.card && /ทำครบแล้ว/.test(k5.toast), JSON.stringify(k5));
  await c2.close();

  // 5) การบ้านทั้งชุดแบบเดิม: ฝึกตั้งเป้าเองครบไม่ปิดการบ้านชุดฝึก (และกลับกัน) — ทำข้อสอบปกติปิดการบ้านทั้งชุดตามเดิม
  {
    const whole = { id: 'w1', examId: 'h1', examTitle: 'ชุดการบ้าน', examSubject: 'คณิตศาสตร์', assignedTo: 'ณนนท์', assignedBy: 'teacher', assignedAt: 1, status: 'pending' };
    const hwP = { ...asg, id: 'hs2', status: 'pending' };
    const { ctx: c3, page: p3 } = await newSeededPage({ file: HW_FILE, cache: cacheH({ assignments: [whole, hwP] }), role: 'student', name: 'ณนนท์' });
    p3.on('pageerror', e => errs.push(e.message));
    await stub(p3);
    await p3.evaluate(() => navigate('exam', { id: 'h1' })); await p3.waitForTimeout(200);
    await p3.click('#examStartBtn'); await mood(p3);
    await pick(p3, 'A'); await submit(p3);
    const ss = await p3.evaluate(() => Store.load().assignments.map(a => a.id + ':' + a.status).join());
    check('hwSet: ทำข้อสอบแบบปกติ → ปิดการบ้านทั้งชุด (เดิม) แต่ไม่ปิดการบ้านชุดฝึกที่เลือกข้อ', ss === 'w1:done,hs2:pending', ss);
    await c3.close();
  }

  // 6) ลิงก์ ?exam=&hw= ก่อนล็อกอิน → ใส่ PIN → หน้าเริ่มทำพร้อมการ์ด; ลิงก์ของคนอื่น/ยกเลิกแล้ว → แจ้ง
  {
    const { ctx: c4, page: p4 } = await newSeededPage({ file: HW_FILE + '?exam=h1&hw=' + encodeURIComponent(asg.id), cache: cacheKid() });
    p4.on('pageerror', e => errs.push(e.message));
    const b = await p4.evaluate(() => ({ pend: window._pendingExamId, hw: window._pendingHwId, ls: JSON.parse(localStorage.getItem('nanont:pendingExam') || 'null'), page: window._currentPage }));
    check('hwSet: เปิดลิงก์การบ้าน → จำทั้ง exam + hw (หน่วยความจำ + localStorage) อยู่หน้า login', b.pend === 'h1' && b.hw === asg.id && b.ls && b.ls.hw === asg.id && b.page === 'login', JSON.stringify(b));
    await p4.evaluate(() => { sessionStorage.removeItem('appSession'); localStorage.removeItem('appSession'); document.getElementById('offlineBanner')?.remove(); _pinVal = '311257'; doLogin(); }); await p4.waitForTimeout(500);
    const lg = await p4.evaluate(() => ({ page: window._currentPage, hw: _pageParams.hw, card: (document.querySelector('.hwSetCard') || {}).textContent, ls: localStorage.getItem('nanont:pendingExam') }));
    check('hwSet: ใส่ PIN ลูก → หน้าเริ่มทำของชุดนั้น + การ์ดชุดฝึก (ล้างค่าที่จำ)', lg.page === 'exam' && lg.hw === asg.id && /3 ข้อ · 10 นาที/.test(lg.card || '') && lg.ls === null, JSON.stringify(lg));
    await stub(p4);
    await p4.evaluate((id) => { const s = Store.load(); s.assignments.find(a => a.id === id).assignedTo = 'น้อง'; Store.save(s); navigate('exam', { id: 'h1', hw: id }); }, asg.id); await p4.waitForTimeout(200);
    const o1 = await p4.evaluate(() => ({ card: !!document.querySelector('.hwSetCard'), t: window.__t.slice(-1)[0] }));
    await p4.evaluate((id) => { const s = Store.load(); const a = s.assignments.find(a => a.id === id); a.assignedTo = 'ณนนท์'; a.status = 'cancelled'; Store.save(s); navigate('exam', { id: 'h1', hw: id }); }, asg.id); await p4.waitForTimeout(200);
    const o2 = await p4.evaluate(() => ({ card: !!document.querySelector('.hwSetCard'), t: window.__t.slice(-1)[0], start: !!document.getElementById('examStartBtn') }));
    check('hwSet: ลิงก์การบ้านของเด็กอีกคน → ไม่มีการ์ด + แจ้ง "เป็นของ น้อง"; ถูกยกเลิกแล้ว → แจ้ง "ถูกยกเลิก" หน้าเริ่มทำปกติยังใช้ได้', !o1.card && /เป็นของ น้อง/.test(o1.t) && !o2.card && /ถูกยกเลิก/.test(o2.t) && o2.start, JSON.stringify({ o1, o2 }));
    await c4.close();
  }

  // 7) มือถือ 390: หน้าต่างครู/การ์ดลูกไม่ล้นจอ
  {
    const { ctx: c5, page: p5 } = await newSeededPage({ file: HW_FILE, cache: cacheH(), viewport: { width: 390, height: 844 } });
    p5.on('pageerror', e => errs.push(e.message));
    await p5.evaluate(() => { _showAssignModal('h1', 'ชุดการบ้าน', 'คณิตศาสตร์'); document.querySelector('[data-asg-tab="pick"]').click(); });
    const m = await p5.evaluate(() => { const r = document.querySelector('#assignModal > div').getBoundingClientRect(); return { l: r.left, r: r.right, sw: document.documentElement.scrollWidth }; });
    check('hwSet: มือถือ 390 — หน้าต่างเลือกข้อไม่ล้นจอ', m.l >= 0 && m.r <= 390 && m.sw <= 390, JSON.stringify(m));
    await c5.close();
  }

  // 8) v48.92p บั๊กจากรอบหาบั๊ก
  {
    const asgX = (id, qids, minutes = 10) => ({ id, examId: 'h1', examTitle: 'ชุดการบ้าน', examSubject: 'คณิตศาสตร์', assignedTo: 'ณนนท์', assignedBy: 'teacher', assignedAt: 1, status: 'pending', set: { qids, minutes } });
    const { ctx: c6, page: p6 } = await newSeededPage({ file: HW_FILE, cache: cacheH({ attempts: [], assignments: [asgX('X1', ['q2', 'q6', 'q8'])] }), role: 'student', name: 'ณนนท์' });
    p6.on('pageerror', e => errs.push(e.message));
    await stub(p6);
    await p6.evaluate(() => navigate('exam', { id: 'h1' })); await p6.waitForTimeout(250);
    await p6.click('#hwSetStartBtn'); await mood(p6); await pick(p6, 'B'); await submit(p6);
    const xid = await p6.evaluate(() => Store.load().attempts.find(a => a.hwId).id);
    const sm = await p6.evaluate((id) => { const s = Store.load(); const m = buildAttemptSummary(s.attempts.find(a => a.id === id), s); return { rows: m.rows.map(r => r.no + (r.skipped ? 's' : r.ok ? 'v' : 'x')).join(), label: m.modeLabel }; }, xid);
    check('hwSet: รูปสรุปผล (📸) ของการบ้าน — เฉพาะข้อที่พ่อเลือก (2 ✓, 6/8 ค้าง) ไม่ขึ้นข้ออื่นเป็น "ผิด" + ป้าย "ชุดฝึกที่พ่อกำหนด"', sm.rows === '2v,6s,8s' && /ชุดฝึกที่พ่อกำหนด/.test(sm.label), JSON.stringify(sm));
    await p6.evaluate(() => { const s = Store.load(); s.assignments[0].status = 'cancelled'; Store.save(s); });
    await p6.evaluate((id) => navigate('review', { attemptId: id }), xid); await p6.waitForTimeout(400);
    const cx = await p6.evaluate(() => ({ locks: (document.getElementById('reviewQList').textContent.match(/ยังไม่ได้ตอบ/g) || []).length, cont: getComputedStyle(document.getElementById('reviewSetContinueBtn')).display }));
    check('hwSet: พ่อยกเลิกการบ้านที่ลูกทำค้าง → เปิดเฉลยข้อค้าง ไม่มีปุ่มทำต่อ (เดิมล็อกถาวร)', cx.locks === 0 && cx.cont === 'none', JSON.stringify(cx));
    await c6.close();
    const c0 = cacheH({ assignments: [asgX('X2', ['q6'])] }); c0.questions.h1 = c0.questions.h1.filter(q => q.id !== 'q6');
    const { ctx: c7, page: p7 } = await newSeededPage({ file: HW_FILE, cache: c0, role: 'student', name: 'ณนนท์' });
    await p7.evaluate(() => navigate('exam', { id: 'h1' })); await p7.waitForTimeout(250);
    const em = await p7.evaluate(() => ({ empty: !!document.querySelector('.hwSetEmpty'), btn: !!document.getElementById('hwSetStartBtn'), txt: document.querySelector('.hwSetCard')?.textContent || '' }));
    check('hwSet: ข้อที่พ่อเลือกถูกลบหมดแล้ว → การ์ดแจ้ง "ถูกแก้/ลบไปแล้ว" ไม่มีปุ่ม (เดิม "0 ข้อ · ทำครบแล้ว")', em.empty && !em.btn && /ถูกแก้\/ลบ/.test(em.txt), JSON.stringify(em));
    await c7.close();
    const { ctx: c8, page: p8 } = await newSeededPage({ file: HW_FILE, cache: cacheH() });
    p8.on('pageerror', e => errs.push(e.message));
    await p8.evaluate(() => { _showAssignModal('h1', 'ชุดการบ้าน', 'คณิตศาสตร์'); document.querySelector('[data-asg-tab="pick"]').click(); document.querySelector('[data-pick-q="q2"]').click(); });
    await p8.click('#hwPickSend'); await p8.click('[data-asg-tab="whole"]');
    const wr = await p8.evaluate(() => ({ row: document.querySelector('[data-asg-row="ณนนท์"]').textContent.replace(/\s+/g, ' '), tab: document.querySelector('.asgTab.on').dataset.asgTab }));
    check('hwSet: ส่งในแท็บเลือกข้อแล้วกลับแท็บ "ทั้งชุด" → รายชื่อเป็นข้อมูลล่าสุด ("ส่งแล้ว") ไม่ค้าง "ส่งให้"', /ส่งแล้ว/.test(wr.row) && wr.tab === 'whole', JSON.stringify(wr));
    await p8.click('[data-asg-tab="pick"]');
    await p8.evaluate(() => { document.querySelector('[data-pick-who="1"]').click(); for (let i = 0; i < 150; i++) document.querySelector('[data-pick-min="+"]').click(); });
    check('hwSet: ปุ่ม + เวลาไม่เกิน 600 นาที (เท่าช่องพิมพ์)', (await p8.evaluate(() => document.getElementById('hwPickMin').value)) === '600', '');
    await c8.close();
  }

  // 9) v48.93p: ออกจากการบ้านกลางรอบแล้วเริ่มฝึกซ้อมเอง → คำเตือนทับของค้างบอกว่าเป็น "การบ้าน" (เดิมขึ้น "ฝึกซ้อม")
  {
    const { ctx: c9, page: p9 } = await newSeededPage({ file: HW_FILE, cache: cacheH({ attempts: [], assignments: [{ id: 'Y1', examId: 'h1', examTitle: 'ชุดการบ้าน', examSubject: 'คณิตศาสตร์', assignedTo: 'ณนนท์', assignedBy: 'teacher', assignedAt: 1, status: 'pending', set: { qids: ['q2', 'q6'], minutes: 10 } }] }), role: 'student', name: 'ณนนท์' });
    p9.on('pageerror', e => errs.push(e.message));
    await stub(p9);
    await p9.evaluate(() => { window.confirm = (m) => { (window.__cf = window.__cf || []).push(String(m)); return true; }; navigate('exam', { id: 'h1' }); }); await p9.waitForTimeout(250);
    await p9.click('#hwSetStartBtn'); await mood(p9); await pick(p9, 'B'); await p9.waitForTimeout(1100);
    await p9.click('#takeExitBtn'); await p9.waitForTimeout(300);
    await p9.evaluate(() => { window.__cf = []; navigate('exam', { id: 'h1' }); }); await p9.waitForTimeout(250);
    await p9.click('#examStartPracticeBtn'); await p9.click('#psStart'); await p9.waitForTimeout(400);
    const cf = await p9.evaluate(() => (window.__cf || []).find(m => /ทำค้างอยู่/.test(m)) || '');
    check('hwSet: มีการบ้านทำค้าง แล้วเริ่มฝึกซ้อมเอง → คำเตือนบอก "(การบ้าน)" ที่ทำค้างอยู่', /\(การบ้าน\)" ที่ทำค้างอยู่/.test(cf), cf.slice(0, 120));
    await c9.close();
  }

  // 10) v48.94p: ข้อสอบ/ข้อที่เลือกถูกลบ → ป้ายการบ้าน (กระดิ่ง) บอกว่าถูกแก้/ลบ ไม่ขึ้น "0 ข้อ · ข้อ " ว่าง
  {
    const { ctx: c10, page: p10 } = await newSeededPage({ file: HW_FILE, cache: cacheH() });
    const lb = await p10.evaluate(() => [_hwSetLabel({ examId: 'h1', set: { qids: ['zz1', 'zz2'], minutes: 7 } }), _hwSetLabel({ examId: 'nope', set: { qids: ['q1'], minutes: 5 } }), _hwSetLabel({ examId: 'h1', set: { qids: ['q8', 'q2'], minutes: 3 } })]);
    check('hwSet: ป้ายการบ้านเมื่อข้อ/ข้อสอบถูกลบ → "ข้อที่เลือกถูกแก้/ลบไปแล้ว" (ปกติยังเป็น "2 ข้อ · 3 นาที · ข้อ 2, 8")', /ถูกแก้\/ลบไปแล้ว/.test(lb[0]) && !/0 ข้อ/.test(lb[0]) && /ถูกแก้\/ลบไปแล้ว/.test(lb[1]) && lb[2] === '2 ข้อ · 3 นาที · ข้อ 2, 8', JSON.stringify(lb));
    await c10.close();
  }
  check('hwSet: ไม่มี error ในหน้า', errs.length === 0, JSON.stringify(errs));
}

// ─────────────────────────────────────────────────────────────────
// Section: statsSummary (v48.95p → production v48.76; v48.96p → production v48.77, ชี้ index.html) — การ์ด "สรุปรวม" ใต้ไทล์หน้าผลการฝึกซ้อม:
// ชุดที่ทำ (ครั้ง + ชุดไม่ซ้ำ) / ข้อที่ทำ + ถูก-ผิด-แม่นยำ / เวลาทำรวม — ตามช่วงเวลา + นักเรียนที่เลือก; ไม่นับข้อฟรี/ข้อรอตรวจ/ข้อที่ถูกข้าม/แก้จุดอ่อน
// ─────────────────────────────────────────────────────────────────
currentSection = 'statsSummary';
{
  const ST_FILE = 'index.html';
  const DAY = 86400000, now = Date.now();
  const iso = (d, h = 0) => new Date(now - d * DAY + h * 3600000).toISOString();
  const P = (qid, no, chosen, ok, extra = {}) => ({ qid, no, chosen, isCorrect: ok, correct: 'A', ...extra });
  const A = (id, examId, ago, usedSeconds, perQuestion, extra = {}) => ({ id, examId, examTitle: 'ชุด ' + examId, examSubject: 'คณิตศาสตร์', takerName: 'นนท์', startedAt: iso(ago), submittedAt: iso(ago), usedSeconds, score: 0, total: 0, perQuestion, practiceMode: true, ...extra });
  const mk = (extraAtt = []) => baseCache({
    exams: ['x1', 'x2', 'x3', 'x4', 'x5', 'x6'].map(id => mkExam(id, 'ชุด ' + id, 'คณิตศาสตร์', { questionCount: 6 })),
    attempts: [
      // A1: ถูก 2, ผิด 1, ไม่ตอบ 1, ข้อฟรี 1 (ไม่นับ)
      A('a1', 'x1', 2, 600, [P('q1', 1, 'A', true), P('q2', 2, 'B', true), P('q3', 3, 'C', false), P('q4', 4, null, false), P('q5', 5, null, true, { isFree: true })]),
      // A2: ชุดเดิมทำซ้ำ — ถูก 1 ผิด 1
      A('a2', 'x1', 5, 300, [P('q1', 1, 'A', true), P('q2', 2, 'B', false)]),
      // A3: โหมดยาก — ถูก 1, "ไม่มีคำตอบ" ผิด 1 (นับว่าตอบแล้ว), รอตรวจ 1 (ไม่นับ), ครูตรวจเองให้ถูก 1 (นับ)
      A('a3', 'x2', 10, 1200, [P('q1', 1, '12', true), P('q2', 2, 'NONE', false), P('q3', 3, '7', false, { pending: true }), P('q4', 4, '8', true, { pending: true, manual: 'ok' })], { hardMode: true }),
      // A4: คนละครึ่ง 1 คู่ (รวมเป็น 1 ครั้ง) — ข้อที่ข้ามในครึ่งแรก counted:false ไม่ถูกนับซ้ำ → ถูก 2 ผิด 2
      A('a4a', 'x3', 20, 400, [P('q1', 1, 'A', true, { counted: true }), P('q2', 2, 'B', false, { counted: true }), P('q3', 3, null, false, { counted: false }), P('q4', 4, null, false, { counted: false })], { halfMode: true, halfPart: 1, practiceMode: false }),
      A('a4b', 'x3', 20 - 1 / 24, 300, [P('q3', 3, 'C', true), P('q4', 4, 'D', false)], { halfMode: true, halfPart: 2, parentAttemptId: 'a4a', practiceMode: false }),
      // A5: ฝึกตั้งเป้าที่ค้าง — ทำแล้ว 2 ข้อ (ถูก 1 ผิด 1) อีก 4 ข้อยังไม่ทำ (ไม่นับ)
      A('a5', 'x4', 40, 500, [P('q1', 1, 'A', true), P('q2', 2, 'B', false), ...[3, 4, 5, 6].map(n => P('q' + n, n, null, false, { counted: false }))], { practiceSet: true }),
      // A6: แก้จุดอ่อน — ไม่รวมในการ์ด
      A('a6', 'x1', 1, 900, [1, 2, 3, 4, 5].map(n => P('q' + n, n, 'A', true)), { mode: 'weakness_practice' }),
      // A7: ผลเก่าไม่มี perQuestion — นับ 1 ครั้ง 0 ข้อ ไม่ error
      { id: 'a7', examId: 'x5', examTitle: 'ชุด x5', examSubject: 'คณิตศาสตร์', takerName: 'นนท์', startedAt: iso(3), submittedAt: iso(3), usedSeconds: 100, score: 3, total: 5 },
      ...extraAtt,
    ],
  });
  const read = (page) => page.evaluate(() => {
    const el = document.querySelector('#statsDuo .sd-sum');
    if (!el) return null;
    return { cells: [...el.querySelectorAll('.sd-sumc')].map(c => c.textContent.replace(/\s+/g, ' ').trim()), head: el.querySelector('.sd-ct').textContent.replace(/\s+/g, ' ').trim(), tiles: document.querySelectorAll('#statsDuo .sd-tile').length,
      order: [...document.querySelector('#statsDuo').children].map(c => c.classList.contains('sd-sum') ? 'sd-sum' : (c.className.split(' ').find(k => /^sd-(tiles|card|rh|recent)$/.test(k)) || '')) };
  });
  const errs = [];

  // 1) ทั้งหมด (นักเรียนดูของตัวเอง)
  const { ctx, page } = await newSeededPage({ file: ST_FILE, cache: mk(), role: 'student', name: 'นนท์' });
  page.on('pageerror', e => errs.push(e.message));
  await page.evaluate(() => navigate('stats')); await page.waitForTimeout(500);
  let r = await read(page);
  check('statsSummary: ทั้งหมด — ชุดที่ทำ 6 ครั้ง · 5 ชุดไม่ซ้ำ (คนละครึ่งรวม 1 ครั้ง, ทำชุดเดิมซ้ำนับหลายครั้ง, ไม่รวมแก้จุดอ่อน)', r && r.cells[0].includes('6 ครั้ง') && r.cells[0].includes('5 ชุดไม่ซ้ำ'), JSON.stringify(r && r.cells));
  check('statsSummary: ทั้งหมด — ข้อที่ทำ 14 ข้อ · ข้ามไม่ตอบ 1 (ไม่นับข้อฟรี, ข้อรอตรวจ, ข้อที่ถูกข้าม/ยังไม่ทำ)', r && r.cells[1].includes('14 ข้อ') && r.cells[1].includes('ข้ามไม่ตอบ 1'), JSON.stringify(r && r.cells[1]));
  check('statsSummary: ทั้งหมด — 8 ถูก · 6 ผิด แม่นยำ 57% ("ไม่มีคำตอบ" โหมดยากนับว่าตอบ, ครูตรวจเองให้ถูกนับ)', r && r.cells[2].includes('8 ถูก') && r.cells[2].includes('6 ผิด') && r.cells[2].includes('57%'), JSON.stringify(r && r.cells[2]));
  check('statsSummary: ทั้งหมด — เวลาทำรวม 56 น. (3,400 วินาที; คนละครึ่งรวมสองครึ่ง)', r && r.cells[3].includes('56') && r.cells[3].includes('น.') && !r.cells[3].includes('ชม.'), JSON.stringify(r && r.cells[3]));
  check('statsSummary: การ์ดอยู่ระหว่างไทล์กับตารางวิชา, ไทล์เดิมยังมี 4 อัน, หัวการ์ดบอกช่วงเวลา (นักเรียนไม่มีคำว่ารวมนักเรียนทุกคน)', r && r.tiles === 4 && r.order.indexOf('sd-tiles') < r.order.indexOf('sd-sum') && r.order.indexOf('sd-sum') < r.order.indexOf('sd-card', r.order.indexOf('sd-sum') + 1) && r.head.includes('ทั้งหมด') && !r.head.includes('รวมนักเรียนทุกคน'), JSON.stringify(r && { t: r.tiles, o: r.order, h: r.head }));

  // 2) ช่วงเวลา 7 / 30 วัน
  await page.evaluate(() => window.statsSetTime('week')); await page.waitForTimeout(300);
  r = await read(page);
  check('statsSummary: 7 วัน — 3 ครั้ง · 2 ชุดไม่ซ้ำ · 5 ข้อ (3 ถูก · 2 ผิด · ข้ามไม่ตอบ 1) แม่นยำ 60% · 16 น.', r && r.cells[0].includes('3 ครั้ง') && r.cells[0].includes('2 ชุดไม่ซ้ำ') && r.cells[1].includes('5 ข้อ') && r.cells[2].includes('3 ถูก') && r.cells[2].includes('2 ผิด') && r.cells[2].includes('60%') && r.cells[3].includes('16') && r.head.includes('7 วันล่าสุด'), JSON.stringify(r));
  await page.evaluate(() => window.statsSetTime('month')); await page.waitForTimeout(300);
  r = await read(page);
  check('statsSummary: 30 วัน — 5 ครั้ง · 4 ชุดไม่ซ้ำ · 12 ข้อ (7 ถูก · 5 ผิด) แม่นยำ 58% · 48 น.', r && r.cells[0].includes('5 ครั้ง') && r.cells[0].includes('4 ชุดไม่ซ้ำ') && r.cells[1].includes('12 ข้อ') && r.cells[2].includes('7 ถูก') && r.cells[2].includes('5 ผิด') && r.cells[2].includes('58%') && r.cells[3].includes('48'), JSON.stringify(r));
  await page.evaluate(() => window.statsSetTime('all'));

  // 3) เวลาเกิน 1 ชม. แสดง "ชม." + ไม่มี NaN/undefined
  await page.evaluate(() => { const s = Store.load(); s.attempts.find(a => a.id === 'a3').usedSeconds = 1200 + 3600 * 2; Store.save(s); navigate('stats'); }); await page.waitForTimeout(400);
  r = await read(page);
  const bad = await page.evaluate(() => /NaN|undefined|Infinity/.test(document.getElementById('statsDuo').textContent));
  check('statsSummary: เวลารวมเกิน 1 ชม. → "2 ชม. 56 น." และไม่มี NaN/undefined ในส่วนบนของหน้า', r && /2\s*ชม\.\s*56\s*น\./.test(r.cells[3]) && !bad, JSON.stringify(r && r.cells[3]));
  await ctx.close();

  // 4) ครู: ทั้งหมด (มีนักเรียน 2 คน) → รวมทุกคน; เลือกนักเรียนคนเดียว → ตัวเลขตาม
  const other = A('b1', 'x6', 1, 120, [P('q1', 1, 'A', true), P('q2', 2, 'B', true)], { takerName: 'น้อง' });
  const t = await newSeededPage({ file: ST_FILE, cache: mk([other]), role: 'teacher', name: 'Admin' });
  t.page.on('pageerror', e => errs.push(e.message));
  await t.page.evaluate(() => navigate('stats')); await t.page.waitForTimeout(500);
  r = await read(t.page);
  check('statsSummary: ครูดูทุกคน — 7 ครั้ง · 6 ชุดไม่ซ้ำ · 16 ข้อ (10 ถูก · 6 ผิด) และหัวการ์ดมี "รวมนักเรียนทุกคน"', r && r.cells[0].includes('7 ครั้ง') && r.cells[0].includes('6 ชุดไม่ซ้ำ') && r.cells[1].includes('16 ข้อ') && r.cells[2].includes('10 ถูก') && r.cells[2].includes('6 ผิด') && r.head.includes('รวมนักเรียนทุกคน'), JSON.stringify(r));
  await t.page.evaluate(() => { const e = document.getElementById('statsFilterStudent'); e.value = 'น้อง'; e.dispatchEvent(new Event('change')); }); await t.page.waitForTimeout(300);
  r = await read(t.page);
  check('statsSummary: ครูเลือก "น้อง" — 1 ครั้ง · 1 ชุดไม่ซ้ำ · 2 ข้อ (2 ถูก · 0 ผิด) แม่นยำ 100% · 2 น. และไม่มีคำว่ารวมนักเรียนทุกคน', r && r.cells[0].includes('1 ครั้ง') && r.cells[0].includes('1 ชุดไม่ซ้ำ') && r.cells[1].includes('2 ข้อ') && r.cells[2].includes('2 ถูก') && r.cells[2].includes('0 ผิด') && r.cells[2].includes('100%') && r.cells[3].includes('2') && !r.head.includes('รวมนักเรียนทุกคน'), JSON.stringify(r));
  await t.ctx.close();

  // 5) ไม่มีผลสอบ → ไม่มีการ์ด (empty-state เดิม)
  const e = await newSeededPage({ file: ST_FILE, cache: baseCache(), role: 'student', name: 'นนท์' });
  e.page.on('pageerror', er => errs.push(er.message));
  await e.page.evaluate(() => navigate('stats')); await e.page.waitForTimeout(400);
  const emp = await e.page.evaluate(() => ({ sum: !!document.querySelector('#statsDuo .sd-sum'), empty: !!document.querySelector('#statsDuo .sd-empty') }));
  check('statsSummary: ไม่มีผลสอบ → ไม่มีการ์ดสรุปรวม (ใช้ empty-state เดิม)', !emp.sum && emp.empty, JSON.stringify(emp));
  await e.ctx.close();

  // 6) มือถือ 390 / 320: ไม่ล้นแนวนอน
  for (const w of [390, 320]) {
    const m = await newSeededPage({ file: ST_FILE, cache: mk(), role: 'student', name: 'นนท์', viewport: { width: w, height: 800 } });
    m.page.on('pageerror', er => errs.push(er.message));
    await m.page.evaluate(() => navigate('stats')); await m.page.waitForTimeout(500);
    const g = await m.page.evaluate(() => { const c = document.querySelector('#statsDuo .sd-sum').getBoundingClientRect(); return { l: Math.round(c.left), r: Math.round(c.right), sw: document.documentElement.scrollWidth, over: [...document.querySelectorAll('#statsDuo .sd-sumc')].filter(x => x.scrollWidth > x.clientWidth + 1).length }; });
    check(`statsSummary: มือถือ ${w} — การ์ดอยู่ในจอ ไม่ล้นแนวนอน ไม่มีช่องที่ข้อความล้น`, g.l >= 0 && g.r <= w && g.sw <= w && g.over === 0, JSON.stringify(g));
    await m.ctx.close();
  }

  // 7) v48.96p: ผลที่หาคำตอบจาก chosen ไม่ได้ — นำเข้า Excel (answered, ไม่มี qid), ผลเก่า (คำตอบอยู่ใน a.answers), ไม่มีข้อมูลคำตอบเลย
  {
    const sh = async (att) => {
      const x = await newSeededPage({ file: ST_FILE, cache: baseCache({ exams: [mkExam('x1', 'ชุด x1', 'คณิตศาสตร์', { questionCount: 4 })], attempts: [att] }), role: 'student', name: 'นนท์' });
      x.page.on('pageerror', er => errs.push(er.message));
      await x.page.evaluate(() => navigate('stats')); await x.page.waitForTimeout(400);
      const c = await read(x.page); await x.ctx.close(); return c && c.cells;
    };
    const imp = await sh(A('imp', 'x1', 1, 600, [{ no: 1, isCorrect: true, correct: 'A', answered: 'A' }, { no: 2, isCorrect: true, correct: 'B', answered: 'B' }, { no: 3, isCorrect: false, correct: 'C', answered: 'A' }, { no: 4, isCorrect: false, correct: 'D', answered: '' }]));
    check('statsSummary: ผลนำเข้าจาก Excel (คำตอบอยู่ใน answered ไม่มี chosen) — 3 ข้อที่ตอบ (2 ถูก · 1 ผิด) ข้ามไม่ตอบ 1 (เดิมนับเป็นไม่ตอบทั้ง 4)', imp && imp[1].includes('3 ข้อ') && imp[1].includes('ข้ามไม่ตอบ 1') && imp[2].includes('2 ถูก') && imp[2].includes('1 ผิด'), JSON.stringify(imp));
    const old = await sh(A('old', 'x1', 1, 600, [P('q1', 1, undefined, true), P('q2', 2, undefined, false), P('q3', 3, undefined, false)].map(p => { delete p.chosen; return p; }), { answers: { q1: 'A', q2: 'B' } }));
    check('statsSummary: ผลเก่าที่เก็บคำตอบใน answers (perQuestion ไม่มี chosen) — 2 ข้อที่ตอบ (1 ถูก · 1 ผิด) ข้ามไม่ตอบ 1', old && old[1].includes('2 ข้อ') && old[1].includes('ข้ามไม่ตอบ 1') && old[2].includes('1 ถูก') && old[2].includes('1 ผิด'), JSON.stringify(old));
    const bare = await sh(A('bare', 'x1', 1, 600, [{ no: 1, isCorrect: true }, { no: 2, isCorrect: false }]));
    check('statsSummary: ผลที่ไม่มีข้อมูลคำตอบเลย — ถือว่าตอบแล้วตัดสินจาก isCorrect (2 ข้อ · 1 ถูก · 1 ผิด) ไม่ขึ้น "ข้ามไม่ตอบ"', bare && bare[1].includes('2 ข้อ') && !bare[1].includes('ข้ามไม่ตอบ') && bare[2].includes('1 ถูก') && bare[2].includes('1 ผิด'), JSON.stringify(bare));
  }
  check('statsSummary: ไม่มี error ในหน้า', errs.length === 0, JSON.stringify(errs));
}

// ─────────────────────────────────────────────────────────────────
// Section: liveQA (v48.97p → production v48.78, ชี้ index.html) — หน้าดูสดฝั่งพ่อ/ครู:
// (1) ข้อที่ลูกตอบผิด → เห็นตัวเลือกที่เลือก (badPick) + เฉลย (2) ลูกกดออกก่อนส่ง → การ์ดค้างสถานะ exited (เวลาหยุดนิ่ง) (3) แผง "โจทย์/เฉลย" เต็มจอตามข้อที่ลูกอยู่
// ─────────────────────────────────────────────────────────────────
currentSection = 'liveQA';
{
  const QA_FILE = 'index.html';
  const NSL = '127_0_0_1_';
  const FAKE = new URL('./fake-firestore.js', import.meta.url).pathname;
  const qq = (id, no, correct, extra = {}) => ({ id, no, number: no, page: 1, correct, choices: { A: 'a', B: 'b', C: 'c', D: 'd' }, ...extra });
  const qaStore = () => baseCache({
    exams: [
      mkExam('e1', 'ชุดดูสด', 'คณิตศาสตร์', { questionCount: 6, durationSeconds: 600, pdfUrl: 'https://x/e1.pdf' }),
      mkExam('e3', 'ชุดกรอกตัวเลข', 'คณิตศาสตร์', { questionCount: 2, durationSeconds: 300, examType: 'fillblank-num', numDigits: 3, pdfUrl: 'https://x/e3.pdf' }),
      mkExam('e4', 'ชุดโหมดยาก', 'คณิตศาสตร์', { questionCount: 2, durationSeconds: 300, pdfUrl: 'https://x/e4.pdf', hardPdfUrl: 'https://x/e4h.pdf' }),
      mkExam('e5', 'ชุดบน Drive', 'คณิตศาสตร์', { questionCount: 1, durationSeconds: 300, pdfUrl: 'https://drive.google.com/file/d/abc/view' }),
    ],
    questions: {
      e1: [qq('q1', 1, 'A'), qq('q2', 2, 'B'), qq('q3', 3, 'C', { page: 2 }), qq('q4', 4, 'D', { page: 2 }), qq('q5', 5, 'A', { page: 3 }), qq('q6', 6, 'B', { page: 3 })],
      e3: [qq('n1', 1, '12'), qq('n2', 2, '345')],
      e4: [qq('h1', 1, 'A', { hardAnswer: '12|1/2' }), qq('h2', 2, 'B', { hardAnswer: '7' })],
      e5: [qq('d1', 1, 'C')],
    },
    members: [{ pin: '311257', name: 'ณนนท์' }],
  });
  async function newCtx(vp = { width: 1180, height: 820 }) {
    const ctx = await browser.newContext({ viewport: vp });
    await ctx.route('**/firebasejs/**', r => r.abort());
    await ctx.addInitScript({ path: FAKE });
    await ctx.addInitScript(({ st, id }) => { if (localStorage.getItem('__fakeFS') === null) localStorage.setItem('__fakeFS', JSON.stringify({ [id]: { _d: JSON.stringify(st), _ts: 1 } })); }, { st: qaStore(), id: NSL + 'mainStore' });
    return ctx;
  }
  async function openAs(ctx, role, name, errs) {
    const page = await ctx.newPage(); page.on('dialog', d => d.accept());
    if (errs) page.on('pageerror', e => errs.push(e.message));
    await page.goto(BASE + '/' + QA_FILE, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof Store !== 'undefined' && Store._cloudLoaded === true, {}, { timeout: 8000 }).catch(() => {});
    await page.evaluate(({ role, name }) => { sessionStorage.setItem('appSession', JSON.stringify({ role, name, ts: Date.now() })); document.getElementById('offlineBanner')?.remove(); MemeScore.show = (a, b, cb) => { if (cb) cb(); }; window.confirm = () => true; }, { role, name });
    return page;
  }
  const take = async (page, params) => {
    await page.evaluate((p) => navigate('take', p), params); await page.waitForTimeout(700);
    if (await page.$('.takeOverlay button[data-val="good"]')) await page.click('.takeOverlay button[data-val="good"]');
    await page.waitForTimeout(400);
  };
  const doc = (page, name = 'ณนนท์') => page.evaluate(([id]) => { const d = __fakeFS.get(id); return d ? JSON.parse(d._d) : null; }, [NSL + 'live_' + name]);
  const pick = (page, i) => page.evaluate((i) => { [...document.querySelectorAll('#takeChoices .choice')][i].click(); }, i);
  const nextQ = (page) => page.click('#takeNextBtn');
  const errs = [];

  // ── A) เครื่องลูก: badPick เฉพาะข้อที่ตอบผิด ──
  {
    const ctx = await newCtx();
    const c = await openAs(ctx, 'student', 'ณนนท์', errs);
    await take(c, { id: 'e1', takerName: 'ณนนท์' });
    await pick(c, 0); await nextQ(c);              // ข้อ 1 ตอบ A (ถูก)
    await pick(c, 0); await nextQ(c);              // ข้อ 2 ตอบ A (ผิด เฉลย B)
    await pick(c, 2);                               // ข้อ 3 ตอบ C (ถูก)
    await c.waitForTimeout(2300);
    let d = await doc(c);
    check('liveQA: เครื่องลูกส่ง badPick เฉพาะข้อที่ผิด ({2:"A"}) — ข้อถูกไม่ถูกส่ง ฟิลด์เดิมครบ (ok[1,3] bad[2])', d && JSON.stringify(d.badPick) === '{"2":"A"}' && JSON.stringify(d.ok) === '[1,3]' && JSON.stringify(d.bad) === '[2]' && d.state === 'active', JSON.stringify(d));
    await c.evaluate(() => { [...document.querySelectorAll('#takeNums .numBtn')].find(b => b.textContent.trim() === '2').click(); });
    await pick(c, 1); await c.waitForTimeout(2300);   // แก้ข้อ 2 เป็น B (ถูก)
    d = await doc(c);
    check('liveQA: แก้คำตอบข้อ 2 เป็นถูก → badPick ว่าง ({}) และ bad []', d && JSON.stringify(d.badPick) === '{}' && JSON.stringify(d.bad) === '[]', JSON.stringify(d));
    await c.close();
    // ชุดเติมตัวเลข: badPick เก็บค่าที่พิมพ์
    const c2 = await openAs(ctx, 'student', 'Tester', errs);
    await take(c2, { id: 'e3', takerName: 'Tester' });
    await c2.evaluate(() => { _takeState.answers.n1 = '99'; _takeState.answers.n2 = '345'; }); await c2.waitForTimeout(2500);
    const dn = await doc(c2, 'Tester');
    check('liveQA: ชุดเติมตัวเลข — badPick = ค่าที่พิมพ์ผิด ({"1":"99"}) ข้อที่ถูกไม่อยู่', dn && JSON.stringify(dn.badPick) === '{"1":"99"}' && JSON.stringify(dn.ok) === '[2]', JSON.stringify(dn));
    await ctx.close();
  }

  // ── B) ลูกกดออกก่อนส่ง → ค้างสถานะ exited / ไม่ตอบสักข้อ → ลบ / กลับมาทำต่อ → active ──
  {
    const ctx = await newCtx();
    const c = await openAs(ctx, 'student', 'ณนนท์', errs);
    await take(c, { id: 'e1', takerName: 'ณนนท์' });
    await c.evaluate(() => document.getElementById('takeExitBtn').click()); await c.waitForTimeout(600);
    check('liveQA: ออกทั้งที่ยังไม่ตอบสักข้อ → เอกสารสดถูกลบ (ไม่เหลือการ์ดว่าง)', !(await doc(c)), '');
    await c.evaluate(() => localStorage.removeItem('nanont:takeResume:ณนนท์'));
    await take(c, { id: 'e1', takerName: 'ณนนท์' });
    await pick(c, 0); await nextQ(c); await pick(c, 0); await c.waitForTimeout(2300);   // ข้อ 1 ถูก, ข้อ 2 ผิด
    const s0 = (await doc(c)).startedAt;
    await c.evaluate(() => { __fakeFS.log.length = 0; });
    await c.evaluate(() => document.getElementById('takeExitBtn').click()); await c.waitForTimeout(700);
    const dx = await doc(c);
    const dels = await c.evaluate(() => __fakeFS.log.filter(l => l.op === 'delete' && l.id.includes('_live_')).length);
    check('liveQA: ออกหลังตอบแล้ว 2 ข้อ → ค้างเอกสาร state:exited + exitedAt + ข้อมูลล่าสุด (ok[1] bad[2] badPick{2:"A"} cur 2) และไม่มีการลบ', dx && dx.state === 'exited' && typeof dx.exitedAt === 'number' && JSON.stringify(dx.ok) === '[1]' && JSON.stringify(dx.bad) === '[2]' && JSON.stringify(dx.badPick) === '{"2":"A"}' && dx.cur === 2 && dels === 0, JSON.stringify({ dx, dels }));
    // กลับมาทำต่อ (resume) → active เอง ไม่มี exitedAt
    await c.evaluate(() => navigate('take', { id: 'e1', takerName: 'ณนนท์' })); await c.waitForTimeout(800);
    await c.evaluate(() => [...document.querySelectorAll('#_resumeOverlay button')].find(b => /ทำต่อ/.test(b.textContent)).click()); await c.waitForTimeout(2300);
    const dr = await doc(c);
    check('liveQA: ลูกกลับมาทำต่อ → การ์ดกลับเป็น active (startedAt เดิม, ไม่มี exitedAt, คำตอบเดิมยังอยู่)', dr && dr.state === 'active' && dr.startedAt === s0 && !('exitedAt' in dr) && JSON.stringify(dr.ok) === '[1]', JSON.stringify(dr));
    // เปลี่ยนหน้ากลางคัน (หลังตอบแล้ว) → exited เช่นกัน
    await c.evaluate(() => navigate('home')); await c.waitForTimeout(700);
    check('liveQA: เปลี่ยนไปหน้าอื่นกลางคัน (ตอบแล้ว) → exited ไม่ถูกลบ', (await doc(c)) && (await doc(c)).state === 'exited', '');
    // ส่งข้อสอบ → done เหมือนเดิม (ไม่กลายเป็น exited)
    await c.evaluate(() => localStorage.removeItem('nanont:takeResume:ณนนท์'));
    await take(c, { id: 'e1', takerName: 'ณนนท์' });
    await pick(c, 0); await c.waitForTimeout(600);
    await c.evaluate(() => { window.confirm = () => true; }); await c.click('#takeSubmitBtn'); await c.waitForTimeout(500);
    await c.evaluate(() => { document.querySelector('body > div[style*="fixed"] button[data-val="ok"]')?.click(); }); await c.waitForTimeout(300);
    await c.evaluate(() => { document.querySelector('[data-n="1"]')?.click(); document.querySelector('#_predConfirm')?.click(); }); await c.waitForTimeout(1200);
    check('liveQA: ส่งข้อสอบสำเร็จ → state done (ไม่ถูกทับเป็น exited ตอนออกจากหน้า)', (await doc(c)) && (await doc(c)).state === 'done', JSON.stringify((await doc(c)) && (await doc(c)).state));
    await c.close();
    // แก้จุดอ่อนออกกลางคัน (ตอบแล้ว 1 ข้อ) → exited + badPick
    const w = await openAs(ctx, 'student', 'Tester', errs);
    await w.evaluate(() => WeaknessTracker.updateWeaknessAfterSubmit({ examId: 'e1', examTitle: 'ชุดดูสด', examSubject: 'คณิตศาสตร์', takerName: 'Tester', perQuestion: [1, 2].map(n => ({ no: n, isCorrect: false, chosen: 'D', correct: n === 1 ? 'A' : 'B', tags: [], subTags: [], topic: '' })) }));
    await w.evaluate(() => navigate('practice', { examId: 'e1' })); await w.waitForTimeout(900);
    await w.evaluate(() => { [...document.querySelectorAll('#pracChoices .choice')][2].click(); document.getElementById('pracConfirmBtn').click(); });   // ข้อ 1 ตอบ C (ผิด เฉลย A)
    await w.waitForTimeout(2300);
    const dp = await doc(w, 'Tester');
    check('liveQA: แก้จุดอ่อนตอบผิด → badPick {1:"C"}', dp && dp.mode === 'weakness' && JSON.stringify(dp.badPick) === '{"1":"C"}', JSON.stringify(dp));
    await w.evaluate(() => document.getElementById('pracExitBtn').click()); await w.waitForTimeout(700);
    const dpx = await doc(w, 'Tester');
    check('liveQA: ออกจากแก้จุดอ่อนหลังตอบแล้ว 1 ข้อ → ค้าง exited', dpx && dpx.state === 'exited' && JSON.stringify(dpx.bad) === '[1]', JSON.stringify(dpx));
    await ctx.close();
  }

  // ── C) ฝั่งพ่อ/ครู: การ์ด exited + ข้อที่ผิดลูกเลือกอะไร ──
  {
    const ctx = await newCtx();
    const T = await openAs(ctx, 'teacher', 'Admin', errs);
    const now = await T.evaluate(() => Date.now());
    const mk = (name, over) => ({ v: 1, name, mode: 'timed', examId: 'e1', examTitle: 'ชุดดูสด', subject: 'คณิตศาสตร์', examType: 'mc', weighted: false, startedAt: now - 600e3, pauseOffset: 0, durSec: 900, quota: 0, cur: 3, nos: [1, 2, 3, 4, 5, 6], ans: [1, 2], ok: [1], bad: [2], badPick: { 2: 'A' }, nk: [], free: [], unsure: [], skipped: [], changes: 0, score: 1, scoreTotal: 6, qElapsed: {}, state: 'active', awaySince: null, ts: now - 3e3, ...over });
    const put = (name, d) => T.evaluate(([id, d]) => __fakeFS.put(id, { _d: JSON.stringify(d), _ts: Date.now() }), [NSL + 'live_' + name, d]);
    await put('ก_active', mk('ก_active'));
    await put('ข_old', mk('ข_old', { bad: [3], ok: [1, 2], badPick: undefined, cur: 4 }));
    await put('ค_exit', mk('ค_exit', { state: 'exited', startedAt: now - 900e3, exitedAt: now - 600e3, ts: now - 600e3, cur: 5, ans: [1, 2, 5], ok: [1, 5], bad: [2] }));
    await put('ง_ancient', mk('ง_ancient', { state: 'exited', exitedAt: now - 25 * 3600e3, ts: now - 25 * 3600e3 }));
    await put('จ_day', mk('จ_day', { state: 'exited', exitedAt: now - 23 * 3600e3, ts: now - 23 * 3600e3 }));
    await T.evaluate(() => navigate('admin_live')); await T.waitForTimeout(800);
    const card = (n) => T.evaluate((n) => { const c = document.querySelector(`#liveList [data-lv-card="${'127_0_0_1_live_' + n}"]`) || [...document.querySelectorAll('#liveList [data-lv-card]')].find(x => x.dataset.lvCard.endsWith('live_' + n)); return c ? { txt: c.innerText.replace(/\s+/g, ' '), status: c.dataset.status, del: !!c.querySelector('[data-lv-del]'), qa: (c.querySelector('[data-lv-qa]') || {}).disabled === false } : null; }, n);
    const ca = await card('ก_active'), co = await card('ข_old'), cx = await card('ค_exit');
    check('liveQA: การ์ดกำลังทำ — บล็อก "ข้อที่ผิด · ลูกเลือก" ขึ้น "ข้อ 2 เลือก ก ✗ · เฉลย ข" (A→ก, เฉลยจาก Store ฝั่งครู) + ปุ่ม โจทย์/เฉลย', ca && /ข้อที่ผิด · ลูกเลือก/.test(ca.txt) && /ข้อ 2 เลือก ก ✗ · เฉลย ข/.test(ca.txt) && ca.qa && !ca.del, ca && ca.txt.slice(0, 400));
    check('liveQA: doc จากเครื่องลูกเวอร์ชันเก่า (ไม่มี badPick) → บอก "เครื่องลูกเป็นเวอร์ชันเก่า" ไม่ error', co && /เครื่องลูกเป็นเวอร์ชันเก่า/.test(co.txt), co && co.txt.slice(0, 300));
    check('liveQA: การ์ดออกก่อนส่ง — chip "ออกก่อนส่ง · HH:MM" + หมายเหตุ + ปุ่มลบ + ใช้เวลา 05:00 (ตอนที่ออก) + ยังเห็น ข้อ 2 เลือก ก', cx && cx.status === 'exited' && /ออกก่อนส่ง · \d\d:\d\d/.test(cx.txt) && /ลูกกดออกจากข้อสอบก่อนส่ง/.test(cx.txt) && /05:00/.test(cx.txt) && /\(ตอนที่ออก\)/.test(cx.txt) && cx.del && /ข้อ 2 เลือก ก ✗/.test(cx.txt), cx && cx.txt.slice(0, 500));
    const t1 = await T.evaluate(() => document.querySelector('#liveList [data-lv-card$="live_ค_exit"] [data-lv="el"]').textContent);
    await T.waitForTimeout(2200);
    const t2 = await T.evaluate(() => document.querySelector('#liveList [data-lv-card$="live_ค_exit"] [data-lv="el"]').textContent);
    check('liveQA: เวลาของการ์ดออกก่อนส่ง "หยุดนิ่ง" (ไม่เดินตามนาฬิกาครู)', t1 === '05:00' && t2 === '05:00', t1 + ' → ' + t2);
    const order = await T.evaluate(() => [...document.querySelectorAll('#liveList [data-lv-card]')].map(c => c.dataset.lvCard.split('live_')[1] + ':' + c.dataset.status).join());
    check('liveQA: เรียงคนที่กำลังทำก่อน แล้วค่อยออกก่อนส่ง; ค้าง 23 ชม. ยังเห็น, เกิน 24 ชม. ซ่อน', /^(ก_active|ข_old)/.test(order) && order.indexOf('ค_exit') > order.indexOf('ก_active') && order.includes('จ_day') && !order.includes('ง_ancient'), order);
    await T.evaluate(() => navigate('admin')); await T.waitForTimeout(700);
    const chip = await T.evaluate(() => ({ t: document.getElementById('adminLiveChip').textContent, d: getComputedStyle(document.getElementById('adminLiveChip')).display }));
    check('liveQA: แบนเนอร์/ชิป Admin นับเฉพาะคนที่กำลังทำ (2 คน) ไม่นับออกก่อนส่ง', chip.d !== 'none' && /^2 /.test(chip.t), JSON.stringify(chip));
    await T.evaluate(() => navigate('admin_live')); await T.waitForTimeout(600);
    await T.evaluate(() => document.querySelector('#liveList [data-lv-card$="live_ค_exit"] [data-lv-del]').click()); await T.waitForTimeout(500);
    check('liveQA: กด "ลบรายการนี้" ที่การ์ดออกก่อนส่ง → การ์ดและเอกสารหาย', !(await T.evaluate(() => !!document.querySelector('#liveList [data-lv-card$="live_ค_exit"]'))) && !(await doc(T, 'ค_exit')), '');
    // โหมดยาก + ชุดที่ไม่มีในเครื่อง
    await put('ฉ_hard', mk('ฉ_hard', { examId: 'e4', examTitle: 'ชุดโหมดยาก', hard: true, examType: 'hard', nos: [1, 2], cur: 2, ans: [1], ok: [], bad: [1], badPick: { 1: 'NONE' }, score: 0, scoreTotal: 2 }));
    await put('ช_gone', mk('ช_gone', { examId: 'zzz', examTitle: 'ชุดที่ถูกลบ', bad: [2], badPick: { 2: 'A' } }));
    await T.waitForTimeout(700);
    const ch = await card('ฉ_hard'), cg = await card('ช_gone');
    check('liveQA: โหมดยาก — ข้อ 1 "เลือก ∅ ไม่มีคำตอบ ✗ · เฉลย 12 | 1/2" (ใช้ hardAnswer)', ch && /ข้อ 1 เลือก ∅ ไม่มีคำตอบ ✗ · เฉลย 12 \| 1\/2/.test(ch.txt), ch && ch.txt.slice(0, 400));
    check('liveQA: ชุดที่ไม่มีในเครื่องนี้ — แสดงตัวเลือกที่เลือกได้ (ไม่มีเฉลย) ปุ่มโจทย์/เฉลยกดไม่ได้ ไม่ error', cg && /ข้อ 2 เลือก ก ✗/.test(cg.txt) && !/ข้อ 2 เลือก ก ✗ · เฉลย/.test(cg.txt) && !cg.qa, cg && cg.txt.slice(0, 300));
    await ctx.close();
  }

  // ── D) แผงโจทย์/เฉลย ──
  {
    const ctx = await newCtx();
    const T = await openAs(ctx, 'teacher', 'Admin', errs);
    await T.evaluate(() => { window.__pdf = []; window.__create = 0; PdfViewer.create = () => { window.__create++; return { loadUrl: async (u, p) => { window.__pdf.push(['load', u, p]); }, setPage(p) { window.__pdf.push(['page', p]); }, destroy() { window.__pdf.push(['destroy']); } }; }; });
    const now = await T.evaluate(() => Date.now());
    const mk = (name, over) => ({ v: 1, name, mode: 'timed', examId: 'e1', examTitle: 'ชุดดูสด', subject: 'คณิตศาสตร์', examType: 'mc', weighted: false, startedAt: now - 120e3, pauseOffset: 0, durSec: 900, quota: 0, cur: 3, nos: [1, 2, 3, 4, 5, 6], ans: [1, 2], ok: [1], bad: [2], badPick: { 2: 'A' }, nk: [], free: [], unsure: [], skipped: [], changes: 0, score: 1, scoreTotal: 6, qElapsed: {}, state: 'active', awaySince: null, ts: Date.now(), ...over });
    const put = (name, d) => T.evaluate(([id, d]) => __fakeFS.put(id, { _d: JSON.stringify(d), _ts: Date.now() }), [NSL + 'live_' + name, d]);
    const side = () => T.evaluate(() => { const e = document.getElementById('lvQPside'); return e ? e.innerText.replace(/\s+/g, ' ') : null; });
    const pdf = () => T.evaluate(() => JSON.stringify(window.__pdf));
    await put('ก_live', mk('ก_live'));
    await T.evaluate(() => navigate('admin_live')); await T.waitForTimeout(800);
    await T.evaluate(() => document.querySelector('#liveList [data-lv-qa]').click()); await T.waitForTimeout(600);
    let sd = await side();
    check('liveQA: กด "โจทย์/เฉลย" → เปิดแผงเต็มจอ ตามข้อที่ลูกอยู่ (ข้อ 3, หน้า 2, เฉลย ค, ลูกกำลังทำข้อนี้) และโหลด PDF ของชุดที่หน้า 2', !!sd && /ข้อ 3/.test(sd) && /หน้า 2/.test(sd) && /เฉลย ค/.test(sd) && /กำลังทำข้อนี้/.test(sd) && (await pdf()).includes('["load","https://x/e1.pdf",2]'), sd + ' ' + (await pdf()));
    const hd = await T.evaluate(() => ({ sub: document.getElementById('lvQPsub').textContent, follow: document.getElementById('lvQPfollow').checked, full: (() => { const r = document.getElementById('lvQP').getBoundingClientRect(); return r.width === innerWidth && r.height === innerHeight; })() }));
    check('liveQA: หัวแผงบอกชื่อลูก/ชุด/สถานะ, สวิตช์ "ตามข้อที่ลูกอยู่" เปิดเป็นค่าเริ่ม, แผงเต็มจอ', /ก_live/.test(hd.sub) && /ชุดดูสด/.test(hd.sub) && /กำลังทำ/.test(hd.sub) && hd.follow && hd.full, JSON.stringify(hd));
    await put('ก_live', mk('ก_live', { cur: 5, ans: [1, 2, 5], ok: [1, 5] })); await T.waitForTimeout(700);
    sd = await side();
    check('liveQA: ลูกไปข้อ 5 → แผงเปลี่ยนเป็นข้อ 5 (หน้า 3, เฉลย ก) และเลื่อน PDF ไปหน้า 3 เอง', /ข้อ 5/.test(sd) && /หน้า 3/.test(sd) && /เฉลย ก/.test(sd) && /ตอบถูก/.test(sd) && (await pdf()).includes('["page",3]'), sd + ' ' + (await pdf()));
    await T.evaluate(() => { const c = document.getElementById('lvQPfollow'); c.checked = false; c.dispatchEvent(new Event('change')); });
    const n0 = (JSON.parse(await pdf())).length;
    await put('ก_live', mk('ก_live', { cur: 1, ans: [1, 2, 5], ok: [1, 5] })); await T.waitForTimeout(700);
    sd = await side();
    check('liveQA: ปิดสวิตช์ตามลูก → ลูกกลับไปข้อ 1 แผงยังอยู่ข้อ 5 ไม่ถูกดึงกลับ (PDF ไม่ถูกเลื่อน) และมีปุ่ม "ไปที่ข้อ 1"', /ข้อ 5/.test(sd) && /ไปที่ข้อ 1/.test(sd) && (JSON.parse(await pdf())).length === n0, sd);
    await T.evaluate(() => document.querySelector('#lvQPside [data-qp-no="2"]').click()); await T.waitForTimeout(300);
    sd = await side();
    check('liveQA: กดเลขข้อ 2 → ข้อ 2: เฉลย ข · ลูกเลือก ก ✗ (A→ก) และ PDF ไปหน้า 1', /ข้อ 2/.test(sd) && /เฉลย ข/.test(sd) && /เลือก ก ✗/.test(sd) && (await pdf()).endsWith('["page",1]]'), sd + ' ' + (await pdf()));
    await T.evaluate(() => document.querySelector('#lvQPside [data-qp-step="1"]').click()); await T.waitForTimeout(250);
    check('liveQA: ปุ่ม "ข้อถัดไป ›" → ข้อ 3; ปุ่ม ‹ ที่ข้อแรกกดไม่ได้', /ข้อ 3/.test(await side()) && (await T.evaluate(() => { document.querySelector('#lvQPside [data-qp-no="1"]').click(); return document.querySelector('#lvQPside [data-qp-step="-1"]').disabled; })), '');
    await T.evaluate(() => document.querySelector('#lvQPside [data-qp-no="4"]').click()); await T.waitForTimeout(250);   // ดูข้อ 4 (ลูกอยู่ข้อ 1) → ขึ้นปุ่ม "ไปที่ข้อ 1"
    await T.evaluate(() => document.querySelector('#lvQPside [data-qp-jump]').click()); await T.waitForTimeout(300);
    check('liveQA: กด "ไปที่ข้อ 1" → กลับไปตามลูก (ข้อ 1, สวิตช์เปิดอีกครั้ง)', /ข้อ 1/.test(await side()) && (await T.evaluate(() => document.getElementById('lvQPfollow').checked)), '');
    await T.evaluate(() => LiveView.renderPage()); await T.waitForTimeout(200);
    check('liveQA: การ์ดวาดใหม่ (สถานะเปลี่ยน/renderPage) → แผงยังเปิดอยู่', await T.evaluate(() => !!document.getElementById('lvQP')), '');
    await T.keyboard.press('Escape'); await T.waitForTimeout(200);
    check('liveQA: กด Esc → ปิดแผง + ทำลาย PDF viewer', !(await T.evaluate(() => !!document.getElementById('lvQP'))) && (await pdf()).includes('["destroy"]'), await pdf());
    await T.evaluate(() => document.querySelector('#liveList [data-lv-qa]').click()); await T.waitForTimeout(400);
    await T.evaluate(() => document.getElementById('lvQPclose').click()); await T.waitForTimeout(200);
    check('liveQA: ปุ่ม "ปิด" ปิดแผง', !(await T.evaluate(() => !!document.getElementById('lvQP'))), '');
    await T.evaluate(() => document.querySelector('#liveList [data-lv-qa]').click()); await T.waitForTimeout(400);
    await T.evaluate(() => navigate('admin')); await T.waitForTimeout(400);
    check('liveQA: ออกจากหน้าดูสดขณะแผงเปิด → แผงถูกปิดเอง', !(await T.evaluate(() => !!document.getElementById('lvQP'))), '');
    // ลูกส่งข้อสอบ/ถูกลบรายการขณะแผงเปิด → ปิดแผง ไม่ error
    await T.evaluate(() => navigate('admin_live')); await T.waitForTimeout(500);
    await T.evaluate(() => document.querySelector('#liveList [data-lv-qa]').click()); await T.waitForTimeout(400);
    await T.evaluate((id) => __fakeFS.del(id), NSL + 'live_ก_live'); await T.waitForTimeout(800);
    check('liveQA: รายการสดถูกลบขณะแผงเปิด → แผงปิดเอง ไม่ error', !(await T.evaluate(() => !!document.getElementById('lvQP'))), '');
    // โหมดยาก: ใช้ PDF ฉบับซ่อนตัวเลือก + เฉลย hardAnswer
    await put('ข_hard', mk('ข_hard', { examId: 'e4', examTitle: 'ชุดโหมดยาก', hard: true, examType: 'hard', nos: [1, 2], cur: 1, ans: [], ok: [], bad: [], badPick: {}, score: 0, scoreTotal: 2 }));
    await T.waitForTimeout(700);
    await T.evaluate(() => { window.__pdf.length = 0; document.querySelector('#liveList [data-lv-qa]').click(); }); await T.waitForTimeout(600);
    sd = await side();
    check('liveQA: โหมดยาก → แผงโหลด PDF ฉบับโหมดยาก (e4h.pdf) และเฉลยเป็น hardAnswer "12 | 1/2"', /เฉลย 12 \| 1\/2/.test(sd) && (await pdf()).includes('https://x/e4h.pdf'), sd + ' ' + (await pdf()));
    await T.evaluate(() => document.getElementById('lvQPclose').click());
    // ไฟล์โจทย์บน Google Drive → ลิงก์เปิดแท็บใหม่ ไม่สร้าง viewer
    await put('ค_drive', mk('ค_drive', { examId: 'e5', examTitle: 'ชุดบน Drive', nos: [1], cur: 1, ans: [], ok: [], bad: [], badPick: {}, score: 0, scoreTotal: 1 }));
    await T.waitForTimeout(700);
    const created0 = await T.evaluate(() => window.__create);
    await T.evaluate(() => { [...document.querySelectorAll('#liveList [data-lv-card]')].find(c => c.dataset.lvCard.endsWith('live_ค_drive')).querySelector('[data-lv-qa]').click(); }); await T.waitForTimeout(500);
    const dv = await T.evaluate(() => ({ link: (document.querySelector('#lvQP .lvQPmsg a') || {}).href || '', created: window.__create }));
    check('liveQA: ไฟล์โจทย์บน Google Drive → ปุ่มเปิดในแท็บใหม่ (ไม่สร้าง PDF viewer)', /drive\.google\.com/.test(dv.link) && dv.created === created0, JSON.stringify(dv));
    await T.evaluate(() => document.getElementById('lvQPclose').click());
    await ctx.close();
  }

  // ── D2) แผงโจทย์/เฉลย: ลูกเปลี่ยนชุด + race ตอนโหลด PDF (v48.98p) ──
  {
    const ctx = await newCtx();
    const T = await openAs(ctx, 'teacher', 'Admin', errs);
    const now = await T.evaluate(() => Date.now());
    const mk = (name, over) => ({ v: 1, name, mode: 'timed', examId: 'e1', examTitle: 'ชุดดูสด', subject: 'คณิตศาสตร์', examType: 'mc', weighted: false, startedAt: now - 120e3, pauseOffset: 0, durSec: 900, quota: 0, cur: 3, nos: [1, 2, 3, 4, 5, 6], ans: [1, 2], ok: [1], bad: [2], badPick: { 2: 'A' }, nk: [], free: [], unsure: [], skipped: [], changes: 0, score: 1, scoreTotal: 6, qElapsed: {}, state: 'active', awaySince: null, ts: Date.now(), ...over });
    const put = (name, d) => T.evaluate(([id, d]) => __fakeFS.put(id, { _d: JSON.stringify(d), _ts: Date.now() }), [NSL + 'live_' + name, d]);
    const side = () => T.evaluate(() => { const e = document.getElementById('lvQPside'); return e ? e.innerText.replace(/\s+/g, ' ') : null; });
    // stub แบบจริง: setPage ก่อนโหลดเสร็จ = ไม่ทำอะไร, โหลดเสร็จเลื่อนไปหน้าที่ส่งตอนเริ่มโหลด
    await T.evaluate(() => {
      window.__v = []; window.__create = 0;
      PdfViewer.create = () => { const v = { id: window.__create++, url: null, eff: null, loaded: false, destroyed: false };
        window.__v.push(v);
        return { loadUrl: async (u, p) => { v.url = u; v.eff = p; await new Promise(r => setTimeout(r, 500)); v.loaded = true; }, setPage(p) { if (v.loaded) v.eff = p; }, destroy() { v.destroyed = true; } }; };
    });
    await put('ก_race', mk('ก_race', { cur: 1 }));
    await T.evaluate(() => navigate('admin_live')); await T.waitForTimeout(800);
    await T.evaluate(() => document.querySelector('#liveList [data-lv-qa]').click()); await T.waitForTimeout(150);
    await put('ก_race', mk('ก_race', { cur: 5, ans: [1, 2, 5], ok: [1, 5] })); await T.waitForTimeout(300);   // ลูกเลื่อนข้อระหว่าง PDF กำลังโหลด
    await T.waitForTimeout(900);
    let v = await T.evaluate(() => window.__v.map(x => ({ url: x.url, eff: x.eff, loaded: x.loaded, destroyed: x.destroyed })));
    check('liveQA: ลูกเลื่อนไปข้อ 5 ระหว่าง PDF ยังโหลดไม่เสร็จ → โหลดเสร็จแล้ว PDF อยู่หน้า 3 (ไม่ค้างหน้าเดิม)', v.length === 1 && v[0].loaded && v[0].eff === 3, JSON.stringify(v));
    // ลูกเปลี่ยนไปทำชุดอื่น (doc เดิมถูกเขียนทับ) ขณะแผงเปิด → โหลด PDF ของชุดใหม่ + เฉลยชุดใหม่
    await put('ก_race', mk('ก_race', { examId: 'e4', examTitle: 'ชุดโหมดยาก', hard: true, examType: 'hard', nos: [1, 2], cur: 1, ans: [], ok: [], bad: [], badPick: {}, score: 0, scoreTotal: 2 }));
    await T.waitForTimeout(1300);
    v = await T.evaluate(() => window.__v.map(x => ({ url: x.url, eff: x.eff, loaded: x.loaded, destroyed: x.destroyed })));
    const sd = await side();
    check('liveQA: ลูกเปลี่ยนไปชุดอื่นขณะแผงเปิด → ทำลาย viewer เก่า + โหลด PDF ชุดใหม่ (e4h.pdf) + เฉลยเป็นของชุดใหม่', v.length === 2 && v[0].destroyed && v[1].url === 'https://x/e4h.pdf' && v[1].loaded && /เฉลย 12 \| 1\/2/.test(sd) && (await T.evaluate(() => document.querySelectorAll('#lvQP #lvQPviewer').length)) === 1, JSON.stringify(v) + ' ' + sd);
    await T.evaluate(() => document.getElementById('lvQPclose').click());
    // ปิดแผงของคนแรกระหว่างรอไฟล์ localpdf แล้วเปิดของคนที่สองทันที → ต้องมี viewer ตัวเดียวเท่านั้น
    await T.evaluate(() => { const ex = Store.load().exams.find(e => e.id === 'e1'); ex.pdfUrl = 'localpdf:slow'; PdfDB.get = () => new Promise(r => setTimeout(() => r(new Blob(['x'])), 400)); window.__v.length = 0; window.__create = 0; });
    await put('ข_race', mk('ข_race')); await put('ก_race', mk('ก_race')); await T.waitForTimeout(700);
    await T.evaluate(() => { document.querySelector('#liveList [data-lv-card$="live_ก_race"] [data-lv-qa]').click(); });
    await T.waitForTimeout(100);
    await T.evaluate(() => { document.getElementById('lvQPclose').click(); document.querySelector('#liveList [data-lv-card$="live_ข_race"] [data-lv-qa]').click(); });
    await T.waitForTimeout(1500);
    v = await T.evaluate(() => ({ n: window.__v.length, alive: window.__v.filter(x => !x.destroyed).length }));
    check('liveQA: ปิดแผงคนแรกระหว่างโหลดไฟล์ แล้วเปิดคนที่สองทันที → สร้าง PDF viewer แค่ตัวเดียว (ไม่ซ้อนสองตัว)', v.n === 1 && v.alive === 1, JSON.stringify(v));
    await T.evaluate(() => document.getElementById('lvQPclose').click());
    await ctx.close();
  }

  // ── E) มือถือ 390 ──
  {
    const ctx = await newCtx({ width: 390, height: 844 });
    const T = await openAs(ctx, 'teacher', 'Admin', errs);
    await T.evaluate(() => { PdfViewer.create = () => ({ loadUrl: async () => {}, setPage() {}, destroy() {} }); });
    const now = await T.evaluate(() => Date.now());
    await T.evaluate(([id, d]) => __fakeFS.put(id, { _d: JSON.stringify(d), _ts: Date.now() }), [NSL + 'live_ก_m', { v: 1, name: 'ก_m', mode: 'timed', examId: 'e1', examTitle: 'ชุดดูสด', subject: 'คณิตศาสตร์', examType: 'mc', weighted: false, startedAt: now - 120e3, pauseOffset: 0, durSec: 900, quota: 0, cur: 3, nos: Array.from({ length: 50 }, (_, i) => i + 1), ans: [1, 2], ok: [1], bad: [2], badPick: { 2: 'A' }, nk: [], free: [], unsure: [], skipped: [], changes: 0, score: 1, scoreTotal: 50, qElapsed: {}, state: 'active', awaySince: null, ts: now }]);
    await T.evaluate(() => navigate('admin_live')); await T.waitForTimeout(800);
    await T.evaluate(() => document.querySelector('#liveList [data-lv-qa]').click()); await T.waitForTimeout(600);
    const m = await T.evaluate(() => { const p = document.querySelector('#lvQP .lvQPpdf').getBoundingClientRect(), s = document.getElementById('lvQPside').getBoundingClientRect(); return { sw: document.documentElement.scrollWidth, pdfBottom: Math.round(p.bottom), sideTop: Math.round(s.top), sideBottom: Math.round(s.bottom), ih: innerHeight, closeVisible: (() => { const b = document.getElementById('lvQPclose').getBoundingClientRect(); return b.top >= 0 && b.right <= innerWidth; })() }; });
    check('liveQA: มือถือ 390 — แผงไม่ล้นแนวนอน, PDF อยู่บน ข้อมูลอยู่ล่าง (เลื่อนได้), ปุ่มปิดมองเห็น', m.sw <= 390 && m.pdfBottom <= m.sideTop + 1 && m.sideBottom <= m.ih + 1 && m.closeVisible, JSON.stringify(m));
    await ctx.close();
  }
  check('liveQA: ไม่มี error ในหน้า', errs.length === 0, JSON.stringify(errs));
}

// ─────────────────────────────────────────────────────────────────
// Section: learn (v48.99p) — เมนู "เรียนรู้": รายการบทเรียน + หน้าดูบท (iframe ไฟล์ใน learn/)
// ─────────────────────────────────────────────────────────────────
currentSection = 'learn';
{
  const LEARN_FILE = 'index_preview.html';
  const NSL = '127_0_0_1_';
  const FAKE = new URL('./fake-firestore.js', import.meta.url).pathname;
  const errs = [];
  async function open(role, name, vp = { width: 1180, height: 820 }) {
    const ctx = await browser.newContext({ viewport: vp });
    await ctx.route('**/firebasejs/**', r => r.abort());
    await ctx.addInitScript({ path: FAKE });
    await ctx.addInitScript(({ st, id }) => { if (localStorage.getItem('__fakeFS') === null) localStorage.setItem('__fakeFS', JSON.stringify({ [id]: { _d: JSON.stringify(st), _ts: 1 } })); }, { st: baseCache({ members: [{ pin: '311257', name: 'ณนนท์' }] }), id: NSL + 'mainStore' });
    const page = await ctx.newPage(); page.on('dialog', d => d.accept());
    page.on('pageerror', e => errs.push(e.message));
    await page.goto(BASE + '/' + LEARN_FILE, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof Store !== 'undefined' && Store._cloudLoaded === true, {}, { timeout: 8000 }).catch(() => {});
    await page.evaluate(({ role, name }) => { sessionStorage.setItem('appSession', JSON.stringify({ role, name, ts: Date.now() })); document.getElementById('offlineBanner')?.remove(); }, { role, name });
    return { ctx, page };
  }
  const IDS = ['cell', 'body', 'elements', 'float', 'circuit', 'moon'];
  const frameOf = async (page) => { const h = await page.$('#learnFrame'); return h ? h.contentFrame() : null; };
  const openLesson = async (page, id) => { await page.evaluate((id) => navigate('learn_view', { id }), id); await page.waitForSelector('#learnFrame', { timeout: 5000 }); const f = await frameOf(page); await f.waitForFunction(() => document.readyState === 'complete' && document.querySelectorAll('button').length > 5, {}, { timeout: 8000 }); return f; };
  const active = (page) => page.evaluate(() => [...document.querySelectorAll('.page.active')].map(e => e.id).join());
  for (const [role, name] of [['student', 'ณนนท์'], ['teacher', 'Admin']]) {
    const { ctx, page } = await open(role, name);
    await page.evaluate(() => navigate('home')); await page.waitForTimeout(700);
    const row = await page.evaluate(() => { const r = [...document.querySelectorAll('#page-home .home-row')].find(x => /เรียนรู้/.test(x.textContent)); return !!r; });
    check(`learn: หน้าแรก (${role}) มีแถว "เรียนรู้"`, row, '');
    check(`learn: ยังไม่เปิดบท → ไม่มี iframe บทเรียนค้างในหน้า (${role})`, (await page.evaluate(() => document.querySelectorAll('#page-learn_view iframe').length)) === 0, '');
    await page.evaluate(() => [...document.querySelectorAll('#page-home .home-row')].find(x => /เรียนรู้/.test(x.textContent)).click()); await page.waitForTimeout(400);
    const list = await page.evaluate(() => ({ cards: [...document.querySelectorAll('#learnList [data-learn]')].map(b => b.dataset.learn + ':' + b.textContent.replace(/\s+/g, ' ').trim()) }));
    check(`learn: กดแล้วเข้าหน้ารายการ มีการ์ดครบ 6 บท เริ่มด้วย "เซลล์พืชและเซลล์สัตว์" (${role})`, (await active(page)) === 'page-learn' && list.cards.map(c => c.split(':')[0]).join() === IDS.join() && /^cell:.*เซลล์พืชและเซลล์สัตว์.*วิทยาศาสตร์/.test(list.cards[0]), JSON.stringify(list));
    if (role === 'student') {
      await page.click('#learnList [data-learn="cell"]'); await page.waitForTimeout(1200);
      const v = await page.evaluate(() => { const f = document.getElementById('learnFrame'); return { page: [...document.querySelectorAll('.page.active')].map(e => e.id).join(), sb: f.getAttribute('sandbox'), lesson: f.dataset.lesson, title: document.getElementById('learnViewTitle').textContent, h: Math.round(f.getBoundingClientRect().height), ih: innerHeight, sw: document.documentElement.scrollWidth, iw: innerWidth }; });
      check('learn: แตะการ์ด → หน้าดูบท ชื่อบทบนแถบหัว, กรอบเป็นบทเซลล์ (sandbox ให้แค่ scripts+forms) และสูงเกือบเต็มจอ', v.page === 'page-learn_view' && v.lesson === 'cell' && v.sb === 'allow-scripts allow-forms' && v.title === 'เซลล์พืชและเซลล์สัตว์' && v.h > v.ih - 120 && v.sw <= v.iw, JSON.stringify(v));
      const fr = await frameOf(page);
      const t = fr ? await fr.evaluate(() => document.title) : '';
      const lessonOk = fr ? await fr.evaluate(() => ({ list: document.querySelectorAll('#list > *').length, h1: (document.querySelector('#home h1') || {}).textContent, cmp: /ผนังเซลล์/.test(document.body.innerText) })).catch(e => ({ err: String(e) })) : null;
      check('learn: ไฟล์บทเรียนโหลดจริงในกรอบ (title "เซลล์พืชและเซลล์สัตว์") และสคริปต์ของบทเรียนทำงาน (สร้างรายการส่วนประกอบแล้ว)', !!fr && /เซลล์พืชและเซลล์สัตว์/.test(t) && lessonOk && lessonOk.list > 0 && /ผ่าดูข้างในเซลล์/.test(lessonOk.h1) && lessonOk.cmp, String(!!fr) + ' ' + t + ' ' + JSON.stringify(lessonOk));
      await page.click('#page-learn_view .reward-back-btn'); await page.waitForTimeout(400);
      const back = await page.evaluate(() => ({ p: [...document.querySelectorAll('.page.active')].map(e => e.id).join(), frame: !!document.getElementById('learnFrame') }));
      check('learn: ปุ่ม "กลับ" → หน้ารายการ และถอด iframe ออก เพื่อหยุด render', back.p === 'page-learn' && !back.frame, JSON.stringify(back));
      await page.evaluate(() => navigate('learn_view', { id: 'cell' })); await page.waitForTimeout(500);
      await page.evaluate(() => navigate('home')); await page.waitForTimeout(400);
      check('learn: ออกไปหน้าอื่นกลางทาง (กลับหน้าแรก) → iframe ถูกถอดด้วย', !(await page.evaluate(() => !!document.getElementById('learnFrame'))), '');
      await page.evaluate(() => navigate('learn_view', { id: 'nope' })); await page.waitForTimeout(500);
      check('learn: id ที่ไม่มีในทะเบียน → กลับหน้ารายการ ไม่ error', (await active(page)) === 'page-learn', await active(page));
      await page.evaluate(() => { LEARN_LESSONS.length = 0; navigate('learn'); }); await page.waitForTimeout(300);
      check('learn: ทะเบียนว่าง → ข้อความ "ยังไม่มีบทเรียน"', /ยังไม่มีบทเรียน/.test(await page.evaluate(() => document.getElementById('learnList').textContent)), '');
    }
    await ctx.close();
  }
  // v48.101p: back/forward, ซิงก์ซ้ำกลางบท, เน็ตหลุด/โหลดช้า
  {
    const { ctx, page } = await open('student', 'ณนนท์');
    const missing = await page.evaluate(() => [...document.querySelectorAll('div.page')].map(e => e.id.replace('page-', '')).filter(id => !_KNOWN_PAGES.has(id)));
    check('learn: ทุกหน้าในแอปอยู่ในรายชื่อที่ปุ่ม back/forward รู้จัก (_KNOWN_PAGES)', missing.length === 0, JSON.stringify(missing));
    await page.evaluate(() => navigate('home')); await page.waitForTimeout(300);
    await page.evaluate(() => navigate('learn')); await page.waitForTimeout(200);
    await page.evaluate(() => navigate('learn_view', { id: 'cell' })); await page.waitForSelector('#learnFrame');
    await page.goBack().catch(() => {}); await page.waitForTimeout(400);
    const b1 = await active(page), fb = await page.evaluate(() => !!document.getElementById('learnFrame'));
    await page.goForward().catch(() => {}); await page.waitForTimeout(600);
    const b2 = await active(page), ff = await page.evaluate(() => !!document.getElementById('learnFrame'));
    check('learn: ปุ่ม back ของเบราว์เซอร์จากบทเรียน → หน้ารายการ (ไม่เด้งไปหน้าแรก), forward → กลับเข้าบท', b1 === 'page-learn' && !fb && b2 === 'page-learn_view' && ff, JSON.stringify([b1, fb, b2, ff]));
    const lesson = () => frameOf(page);
    await page.waitForTimeout(800);
    await (await lesson()).evaluate(() => { document.getElementById('start').click(); document.getElementById('next').click(); });
    const c1 = await (await lesson()).evaluate(() => document.getElementById('crumb').textContent);
    await page.evaluate(() => Store.syncFromCloud()); await page.waitForTimeout(900);
    const c2 = await (await lesson()).evaluate(() => document.getElementById('crumb').textContent);
    check('learn: ซิงก์จาก cloud กลางบท → ทัวร์อยู่จุดเดิม ไม่เริ่มใหม่', /จุดที่ 2 /.test(c1) && c2 === c1, JSON.stringify([c1, c2]));
    await page.evaluate(() => navigate('learn'));
    await ctx.route('**/learn/cells.html*', r => r.abort());
    await page.evaluate(() => navigate('learn_view', { id: 'cell' })); await page.waitForTimeout(500);
    const off = await page.evaluate(() => ({ t: document.getElementById('learnMsg').innerText, f: !!document.getElementById('learnFrame') }));
    await ctx.unroute('**/learn/cells.html*');
    await page.click('#learnMsg button').catch(() => {}); await page.waitForTimeout(700);
    const on = await page.evaluate(() => ({ t: document.getElementById('learnMsg').innerText, f: document.querySelectorAll('#page-learn_view iframe').length }));
    check('learn: เน็ตหลุด → บอก "โหลดบทเรียนไม่ได้" พร้อมปุ่มลองใหม่ (ไม่ใช่จอขาว); เน็ตกลับมากดแล้วเปิดได้', /โหลดบทเรียนไม่ได้/.test(off.t) && !off.f && on.t === '' && on.f === 1, JSON.stringify([off, on]));
    await page.evaluate(() => navigate('learn'));
    await ctx.route('**/learn/cells.html*', async r => { await new Promise(x => setTimeout(x, 700)); await r.continue().catch(() => {}); });
    await page.evaluate(() => navigate('learn_view', { id: 'cell' })); await page.waitForTimeout(150);
    const load = await page.evaluate(() => document.getElementById('learnMsg').innerText);
    await page.evaluate(() => navigate('home')); await page.waitForTimeout(1100);
    check('learn: เน็ตช้า → ขึ้น "กำลังโหลดบทเรียน", ออกก่อนโหลดเสร็จ → ไม่มีกรอบโผล่มาทีหลัง', /กำลังโหลดบทเรียน/.test(load) && !(await page.evaluate(() => !!document.getElementById('learnFrame'))), load);
    await ctx.close();
  }
  // v48.102p: แถบแดง "Offline mode" (fixed บนสุด) ต้องไม่ทับปุ่มกลับของหน้าดูบท
  for (const w of [1180, 390]) {
    const { ctx, page } = await open('student', 'ณนนท์', { width: w, height: 844 });
    await openLesson(page, 'float');
    const o = await page.evaluate(() => {
      document.getElementById('offlineBanner')?.remove(); const orig = FirebaseSync.ready; FirebaseSync.ready = () => false; _updateOfflineBanner();
      const b = document.querySelector('#page-learn_view .reward-back-btn').getBoundingClientRect(), n = document.getElementById('offlineBanner').getBoundingClientRect(), f = document.getElementById('learnFrame').getBoundingClientRect();
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + 4)?.closest('.reward-back-btn'); FirebaseSync.ready = orig;
      return { bTop: Math.round(b.top), nBot: Math.round(n.bottom), hit: !!hit, fBot: Math.round(f.bottom), ih: innerHeight };
    });
    check(`learn: แถบ Offline ขึ้นกลางบท → ไม่ทับปุ่มกลับ กรอบยังไม่ล้นจอ (จอ ${w})`, o.hit && o.bTop >= o.nBot && o.fBot <= o.ih + 1, JSON.stringify(o));
    await ctx.close();
  }
  // v48.104p: iPad แนวนอน — ภาพหลัก + ปุ่มควบคุม + คำอธิบาย อยู่ในจอเดียวทุกแท็บ
  const goTab = (f, i) => f.evaluate(async (i) => { document.querySelectorAll('#xbar button,#tabs button')[i].click(); await new Promise(r => setTimeout(r, 200)); }, i);
  await Promise.all([[1180, 788], [1080, 778], [1366, 992]].map(async ([w, h]) => {
    const { ctx, page } = await open('student', 'ณนนท์', { width: w, height: h });
    await page.evaluate(() => { FirebaseSync.ready = () => true; _updateOfflineBanner(); });
    const bad = []; let labs = 0;
    for (const id of IDS) {
      const f = await openLesson(page, id);
      const n = await f.evaluate(() => document.querySelectorAll('#xbar button,#tabs button').length);
      for (let i = 0; i < n; i++) {
        await goTab(f, i);
        const r = await f.evaluate(() => {
          const vis = (q) => [...document.querySelectorAll(q)].filter(e => e.getClientRects().length);
          const must = vis('#c1,#tank,#cv2,#cv3,#dg,#ds,.lab .ctls,.lab .ctl,.lab .chips,#inf,#res,#board,#tools,#under,#xi,.xt.tap,.xin>.two,#wti,.opts');
          return { t: document.querySelector('[aria-pressed=true]').textContent, lab: vis('.lab').length, over: document.documentElement.scrollWidth - innerWidth,
            low: must.filter(e => e.getBoundingClientRect().bottom > innerHeight + 1).map(e => (e.id || e.className) + ' ' + Math.round(e.getBoundingClientRect().bottom) + '/' + innerHeight),
            skew: vis('#study canvas').filter(e => { const [a, b] = getComputedStyle(e).aspectRatio.split('/').map(Number); return b && Math.abs(e.clientWidth / e.clientHeight / (a / b) - 1) > 0.02; }).map(e => e.id) };
        });
        labs += r.lab;
        if (r.over > 0 || r.low.length || r.skew.length) bad.push([id, r]);
      }
    }
    check(`learn: iPad แนวนอน ${w}x${h} — ภาพ ปุ่มควบคุม คำอธิบาย อยู่ในจอเดียวทุกแท็บ ไม่ล้น ภาพไม่บิด`, labs >= 10 && bad.length === 0, JSON.stringify([labs, bad]));
    await ctx.close();
  }));
  {
    // จุดแตะตรงกับภาพ: ลากดวงจันทร์ที่ตำแหน่งสัดส่วนเดียวกัน ในหน้าจัดใหม่ (แนวนอน) กับหน้าเดิม (แนวตั้ง) ต้องได้ค่าเดียวกัน
    const run = async (vp) => {
      const { ctx, page } = await open('student', 'ณนนท์', vp);
      const f = await openLesson(page, 'moon'); const cv = await f.$('#c1'); await cv.scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
      const out = [];
      for (const [a, b] of [[0.42, 0.16], [0.13, 0.5], [0.42, 0.84]]) {
        const g = await cv.boundingBox();
        const start = out.length ? out[out.length - 1].at : null;
        await page.mouse.move(g.x + (start ? start[0] : 0.66) * g.width, g.y + (start ? start[1] : 0.26) * g.height); await page.mouse.down();
        await page.mouse.move(g.x + a * g.width, g.y + b * g.height, { steps: 6 }); await page.mouse.up();
        await f.evaluate(() => new Promise(r => { let n = 45; const t = () => --n ? requestAnimationFrame(t) : r(); t(); })); // ภาพเลื่อนตามค่าแบบหน่วง — รอนับเฟรมให้นิ่งก่อนลากต่อ
        out.push({ at: [a, b], d: await f.evaluate(() => +document.getElementById('s_d').value) });
      }
      await ctx.close(); return out.map(x => x.d);
    };
    const [land, port] = await Promise.all([run({ width: 1180, height: 788 }), run({ width: 820, height: 1180 })]);
    check('learn: ลากดวงจันทร์ในหน้าจัดใหม่ ได้วันเดียวกับหน้าเดิม (จุดแตะไม่เพี้ยน)', new Set(land).size === 3 && JSON.stringify(land) === JSON.stringify(port), JSON.stringify([land, port]));
  }
  {
    // ปุ่มกลับ: ซ้อนในแถบของบท (แนวนอน) กดได้ ไม่ทับแท็บ; หมุนจอกลับไปแบบแถบบน; Offline ทั้งหน้าเลื่อนลงใต้แถบแดง (v48.105p); บทไม่เริ่มใหม่; โหลดไม่ได้ก็ยังเห็น
    const { ctx, page } = await open('student', 'ณนนท์', { width: 1180, height: 788 });
    await page.evaluate(() => { FirebaseSync.ready = () => true; _updateOfflineBanner(); });
    let f = await openLesson(page, 'body'); await goTab(f, 2);
    const st = async () => ({ ...(await page.evaluate(() => { const b = document.querySelector('#page-learn_view .reward-back-btn').getBoundingClientRect(), fr = document.getElementById('learnFrame').getBoundingClientRect(); const e = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return { right: b.right, bottom: b.bottom, top: b.top, fTop: Math.round(fr.top), hit: !!(e && e.closest('.reward-back-btn')), title: document.getElementById('learnViewTitle').offsetWidth > 0 }; })), ...(await f.evaluate(() => ({ tabL: document.querySelector('#xbar button').getBoundingClientRect().left, tab: document.querySelector('#xbar [aria-pressed=true]').textContent, cut: (() => { const a = document.querySelector('#xbar').getBoundingClientRect(); return Math.round(a.height); })() }))) });
    const a = await st();
    await page.setViewportSize({ width: 820, height: 1148 }); await page.waitForTimeout(300); const b = await st();
    await page.setViewportSize({ width: 1180, height: 788 }); await page.waitForTimeout(300);
    await page.evaluate(() => { FirebaseSync.ready = () => false; _updateOfflineBanner(); }); await page.waitForTimeout(100); const c = await st();
    check('learn: iPad แนวนอน — หัวเหลือชั้นเดียว ปุ่มกลับอยู่ในแถบน้ำเงิน กดได้ ไม่ทับแท็บ', a.fTop <= 4 && a.hit && a.right <= a.tabL && a.bottom <= a.cut + 4 && !a.title, JSON.stringify(a));
    const ban = await page.evaluate(() => document.getElementById('offlineBanner').getBoundingClientRect().bottom);
    check('learn: หมุนเป็นแนวตั้ง → กลับเป็นแถบบนเดิม กดกลับได้ บทอยู่แท็บเดิม', b.fTop > 40 && b.hit && b.title && b.tab === a.tab, JSON.stringify(b));
    check('learn: แถบ Offline ขึ้น (แนวนอน) → ปุ่มกลับยังอยู่ในแถบน้ำเงิน ใต้แถบแดง ไม่มีช่องว่างแทนที่ปุ่ม บทอยู่แท็บเดิม', Math.abs(c.fTop - ban) <= 3 && c.top >= ban && c.bottom <= c.fTop + c.cut + 4 && c.right <= c.tabL && c.hit && !c.title && c.tab === a.tab, JSON.stringify([ban, c]));
    await page.evaluate(() => { FirebaseSync.ready = () => true; _updateOfflineBanner(); navigate('learn'); });
    await ctx.route('**/learn/body.html*', r => r.abort()); await page.evaluate(() => navigate('learn_view', { id: 'body' })); await page.waitForTimeout(300);
    const off = await page.evaluate(() => { const r = document.querySelector('#page-learn_view .reward-back-btn').getBoundingClientRect(); return { hit: !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.reward-back-btn'), title: document.getElementById('learnViewTitle').offsetWidth > 0, sh: getComputedStyle(document.getElementById('scratchPad')).boxShadow }; });
    check('learn: โหลดบทไม่ได้ (แนวนอน) → แถบบนเดิม ปุ่มกลับกดได้; กระดาษทดที่ปิดอยู่ไม่ทิ้งเงาที่ขอบขวา', off.hit && off.title && off.sh === 'none', JSON.stringify(off));
    await ctx.close();
  }
  {
    // v48.105p: ตารางธาตุ "ครบ 36" — ตัวธาตุทั้ง 36 ตัวอยู่ในจอครบ และยังแตะถนัด
    const r = await Promise.all([[1180, 788], [1080, 778]].map(async ([w, h]) => {
      const { ctx, page } = await open('student', 'ณนนท์', { width: w, height: h });
      await page.evaluate(() => { FirebaseSync.ready = () => true; _updateOfflineBanner(); });
      const f = await openLesson(page, 'elements'); await goTab(f, 2);
      const o = await f.evaluate(async () => { document.querySelectorAll('#levels button')[4].click(); await new Promise(r => setTimeout(r, 1200)); const t = [...document.querySelectorAll('#panel .tile')].map(e => e.getBoundingClientRect()); return { n: t.length, low: Math.round(Math.max(...t.map(x => x.bottom))) - innerHeight, min: Math.round(Math.min(...t.map(x => Math.min(x.width, x.height)))) }; });
      await ctx.close(); return o;
    }));
    check('learn: ตารางธาตุ "ครบ 36" (iPad แนวนอน) — ตัวธาตุครบ 36 อยู่ในจอทุกแถว ขนาดยังแตะถนัด (≥44)', r.every(o => o.n === 36 && o.low <= 0 && o.min >= 44), JSON.stringify(r));
  }
  {
    // โจทย์: ตัวเลือกทุกข้ออยู่ในจอโดยไม่ต้องเลื่อน (ไล่กดทีละข้อ รวมข้อที่ตัวเลือกเป็นรูป/มีตาราง)
    const QT = [['circuit', 'ทายก่อนดู'], ['cell', 'โจทย์แนวสอบ'], ['body', 'โจทย์แนวสอบ'], ['moon', 'โจทย์แนวสอบ'], ['float', 'โจทย์แนวสอบ']];
    const res = await Promise.all(QT.map(async ([id, t]) => {
      const { ctx, page } = await open('student', 'ณนนท์', { width: 1180, height: 788 });
      await page.evaluate(() => { FirebaseSync.ready = () => true; _updateOfflineBanner(); });
      const f = await openLesson(page, id); await f.click(`button:has-text("${t}")`); await page.waitForTimeout(150);
      const r = await f.evaluate(async () => {
        const seen = {}, wait = () => new Promise(r => setTimeout(r, 12)); let g = 0;
        for (let k = 0; k < 110; k++) {
          const cs = document.querySelectorAll('[data-c]'); if (cs.length && k % 14 === 0) { cs[1 + (g++ % (cs.length - 1))].click(); await wait(); }
          const o = document.querySelector('.xo,.opts');
          if (!o) { (document.querySelector('#xa,[data-a=again]') || document.querySelector('.btn')).click(); await wait(); continue; }
          const q = document.querySelector('.qt,#panel h2').textContent, st = document.scrollingElement.scrollTop + (document.querySelector('#study')?.scrollTop || 0);
          seen[q] = Math.max(seen[q] || 0, Math.round(o.getBoundingClientRect().bottom + st - innerHeight));
          document.querySelector('.xo button,.opts button').click(); await wait(); document.querySelector('#xn,[data-a=next]').click(); await wait();
        }
        return { n: Object.keys(seen).length, low: Object.entries(seen).filter(x => x[1] > 0) };
      });
      await ctx.close(); return [id, r];
    }));
    check('learn: iPad แนวนอน — โจทย์ทุกบท เห็นตัวเลือกครบในจอไม่ต้องเลื่อน', res.every(([, r]) => r.n >= 15 && !r.low.length), JSON.stringify(res));
  }
  // v48.102p: ทุกบทเปิดได้จริง + จำความคืบหน้าในเครื่อง
  for (const vp of [{ width: 1180, height: 820 }, { width: 390, height: 844 }]) {
    const { ctx, page } = await open('student', 'ณนนท์', vp);
    const bad = [];
    for (const id of IDS) {
      const f = await openLesson(page, id).catch(e => null);
      if (!f) { bad.push([id, 'เปิดไม่ได้']); continue; }
      const r = await f.evaluate(() => ({ t: document.title, sw: document.documentElement.scrollWidth, iw: innerWidth, n: document.body.innerText.trim().length }));
      const want = await page.evaluate((id) => LEARN_LESSONS.find(l => l.id === id).title, id);
      const ext = await f.evaluate(() => performance.getEntriesByType('resource').map(x => x.name).filter(u => /^https?:/.test(u)));
      if (r.t !== want || r.sw > r.iw || r.n < 60 || ext.length) bad.push([id, r, want, ext]);
      await page.evaluate(() => navigate('learn'));
    }
    check(`learn: ทุกบทในทะเบียนเปิดได้จริง ชื่อตรง ไม่ล้นแนวนอน ไม่โหลดอะไรจากภายนอก (จอ ${vp.width})`, bad.length === 0, JSON.stringify(bad));
    await ctx.close();
  }
  {
    const { ctx, page } = await open('student', 'ณนนท์');
    // เล่นจริงผ่าน UI ของบท: พิมพ์โน้ตช่วยจำในบทตารางธาตุ แล้วออก-เปิดใหม่
    let f = await openLesson(page, 'elements');
    await f.fill('#note', 'ทดสอบ</script><b>โน้ต'); await page.waitForTimeout(150);
    await page.click('#page-learn_view .reward-back-btn'); await page.waitForTimeout(200);
    f = await openLesson(page, 'elements');
    const again = await f.evaluate(() => document.getElementById('note').value);
    check('learn: ความคืบหน้าในบท (โน้ตช่วยจำ) ยังอยู่หลังออกแล้วเปิดใหม่ — รวมข้อความที่มี </script>', again === 'ทดสอบ</script><b>โน้ต', again);
    await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForTimeout(800);
    f = await openLesson(page, 'elements');
    check('learn: ความคืบหน้ายังอยู่หลังปิดเปิดแอปใหม่', (await f.evaluate(() => document.getElementById('note').value)) === 'ทดสอบ</script><b>โน้ต', '');
    // v48.103p: ช่องพิมพ์คำตอบ (form) ต้องส่งได้ — sandbox ที่ไม่มี allow-forms ทำให้กด "ตรวจ"/Enter แล้วเงียบ
    await f.click('#tabs button:has-text("เติมตารางเปล่า")'); await page.waitForTimeout(200);
    await f.evaluate(() => { const b = document.querySelector('[data-h="type"]'); if (b) b.click(); }); await f.waitForSelector('#typed');
    const blanks = () => f.evaluate(() => document.querySelectorAll('#board .cell.blank').length);
    const ansOf = () => f.evaluate(() => { const z = +document.querySelector('#board .cell.target').dataset.z; return ['', 'H', 'He', 'Li', 'Be', 'B', 'C', 'N', 'O', 'F', 'Ne'][z]; });
    const n0 = await blanks(); await f.fill('#typed', await ansOf()); await f.click('#form button:has-text("ตรวจ")'); await page.waitForTimeout(150);
    const n1 = await blanks(); await f.fill('#typed', await ansOf()); await f.press('#typed', 'Enter'); await page.waitForTimeout(150);
    const n2 = await blanks();
    check('learn: บทตารางธาตุ โหมดพิมพ์ — กด "ตรวจ" และกด Enter แล้วช่องถูกเติม', n0 >= 2 && n1 === n0 - 1 && n2 === n0 - 2, JSON.stringify([n0, n1, n2]));
    // บทเรียนมองไม่เห็นข้อมูลแอป
    const iso = await f.evaluate(() => { let par; try { par = !!parent.document; } catch (e) { par = false; } return { app: localStorage.getItem('appSession'), par }; });
    check('learn: บทเรียนอ่านที่เก็บข้อมูล/หน้าของแอปไม่ได้', iso.app === null && iso.par === false, JSON.stringify(iso));
    // ข้อความที่ไม่ได้มาจากกรอบบทเรียน / รูปแบบผิด → ไม่บันทึก
    const KEY = 'nanont:learn:ณนนท์:elements';
    const before = await page.evaluate((k) => localStorage.getItem(k), KEY);
    await page.evaluate(() => window.postMessage({ learnSave: { elements36: 'ปลอม' } }, '*'));
    await f.evaluate(() => { parent.postMessage({ learnSave: { elements36: { x: 1 } } }, '*'); parent.postMessage({ learnSave: { elements36: 'x'.repeat(300000) } }, '*'); parent.postMessage(null, '*'); });
    await page.waitForTimeout(200);
    check('learn: ข้อความปลอมจากนอกกรอบ/รูปแบบผิด/ใหญ่เกิน → ไม่ทับของที่จำไว้', !!before && (await page.evaluate((k) => localStorage.getItem(k), KEY)) === before, before);
    // คนละชื่อไม่ปนกัน
    await page.evaluate(() => { navigate('learn'); const s = JSON.stringify({ role: 'student', name: 'น้อง', ts: Date.now() }); sessionStorage.setItem('appSession', s); localStorage.removeItem('appSession'); });
    f = await openLesson(page, 'elements');
    check('learn: เปลี่ยนผู้ใช้ → เริ่มของตัวเอง ไม่เห็นของคนอื่น', (await f.evaluate(() => document.getElementById('note').value)) === '' && (await page.evaluate(() => Auth.getName())) === 'น้อง', '');
    // ข้อมูลที่จำไว้เสีย → ยังเปิดได้
    const broken = [];
    for (const raw of ['{เสีย', 'null', '{"elements36":5}', '{"elements36":"{เสีย"}']) {
      await page.evaluate((raw) => { navigate('learn'); localStorage.setItem('nanont:learn:น้อง:elements', raw); }, raw);
      const g = await openLesson(page, 'elements').catch(() => null);
      if (!g || !(await g.evaluate(() => !!document.getElementById('note')))) broken.push(raw);
    }
    check('learn: ข้อมูลที่จำไว้เสีย → บทเรียนยังเปิดได้ปกติ', broken.length === 0, JSON.stringify(broken));
    await ctx.close();
  }
  // ยังไม่ล็อกอิน → ถูกส่งไปหน้า login
  {
    const { ctx, page } = await open('student', 'ณนนท์');
    await page.evaluate(() => { sessionStorage.removeItem('appSession'); navigate('learn'); }); await page.waitForTimeout(400);
    check('learn: ยังไม่ล็อกอิน → ถูกส่งไปหน้า login', (await active(page)) === 'page-login', await active(page));
    await ctx.close();
  }
  // มือถือ 390
  {
    const { ctx, page } = await open('student', 'ณนนท์', { width: 390, height: 844 });
    await page.evaluate(() => navigate('learn_view', { id: 'cell' })); await page.waitForTimeout(1000);
    const m = await page.evaluate(() => { const b = document.querySelector('#page-learn_view .reward-back-btn').getBoundingClientRect(), f = document.getElementById('learnFrame').getBoundingClientRect(); return { sw: document.documentElement.scrollWidth, backVisible: b.top >= 0 && b.right <= innerWidth, fBottom: Math.round(f.bottom), fTop: Math.round(f.top), ih: innerHeight }; });
    check('learn: มือถือ 390 — ไม่ล้นแนวนอน ปุ่มกลับมองเห็น กรอบเต็มพื้นที่ที่เหลือ', m.sw <= 390 && m.backVisible && m.fBottom <= m.ih + 1 && m.fBottom >= m.ih - 2 && m.fTop > 0, JSON.stringify(m));
    await ctx.close();
  }
  check('learn: ไฟล์ learn/cells.html ถูกเสิร์ฟ (200, มีชื่อบทเรียน)', await (async () => { const r = await fetch(BASE + '/learn/cells.html'); const t = await r.text(); return r.status === 200 && /<title>เซลล์พืชและเซลล์สัตว์/.test(t); })(), '');
  // สคริปต์ init ของชุดทดสอบ (fake-firestore/seed) ถูกฉีดเข้า iframe ที่ sandbox ด้วย แล้วอ่าน localStorage ไม่ได้ — เป็นข้อจำกัดของตัวทดสอบ ไม่ใช่ของแอป/บทเรียน (บทเรียนใช้ localStorage จำลองที่แอปใส่ให้)
  const real = errs.filter(m => !/sandboxed and lacks the 'allow-same-origin'/.test(m));
  check('learn: ไม่มี error จริงในหน้า (ไม่นับ error ของ init script ชุดทดสอบใน iframe sandbox)', real.length === 0, JSON.stringify(real));
}

await browser.close();
const fails = results.filter(r => !r.pass);
console.log('\n══════════════════════════════════════');
console.log(fails.length ? `FAILURES: ${fails.length}/${results.length}` : `ALL ${results.length} CHECKS PASSED`);
if (fails.length) fails.forEach(f => console.log('  ✗ ' + f.name + ' — ' + f.detail));
process.exit(fails.length ? 1 : 0);
