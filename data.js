/* =========================================================
 *  데이터 계층 (Api)
 *  이 파일 하나가 두 곳에서 돈다.
 *   1) 앱(체험판): 기기 안(localStorage)에 저장
 *   2) Supabase 서버 함수(api): tools/make-edge.js 가 이 파일을 supabase/functions/api/core.js 로 그대로 옮긴다 (HOOP_ENV 가 있을 때)
 *  권한 규칙(팀원만 공지·한마디·게시판 보기, 관리자만 수락 등)을 여기 한 곳에서 검사하므로
 *  이 파일을 고치면 서버 코드도 다시 만들어 배포해야 한다. 브라우저 전용 기능(window·localStorage)은 ENV 가 없을 때만 쓴다.
 * ========================================================= */
(function () {
  'use strict';
  const ENV = (typeof HOOP_ENV === 'object' && HOOP_ENV) || null; // 서버에서 돌 때만 있다: { db, dirty }
  const KEY = 'myhoop.db.v1';

  const SIDO = ['서울', '부산', '대구', '인천', '광주', '대전', '울산', '세종', '경기', '강원', '충북', '충남', '전북', '전남', '경북', '경남', '제주'];
  const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
  const POSITIONS = ['가드', '포워드', '센터'];
  const MEMBER_TYPES = ['정회원', '게스트', '휴식회원'];
  // 코모도 웹페이지 기록지와 같은 13종: ~m = 성공, ~a = 시도, tov = 턴오버, pf = 반칙, bc = 바스켓카운트
  const STAT_KEYS = ['p2m', 'p2a', 'p3m', 'p3a', 'ftm', 'fta', 'reb', 'ast', 'stl', 'blk', 'tov', 'pf', 'bc'];
  // 임원 권한 (대표가 사람마다 골라 준다)
  const PERMS = [
    ['notice', '공지사항 쓰기'],
    ['join', '가입 신청 수락·팀원 내보내기'],
    ['members', '팀원 관리 (회원 구분·회비 등 확인 항목)'],
    ['schedule', '농구하는 날 바꾸기·참석 체크 초기화'],
    ['team', '팀 정보·로고·색상·확인 항목 바꾸기'],
    ['records', '지난 경기 기록 입력·수정·삭제'],
    ['msg', '받은 문의 보기·답장 (게스트·교류전 등)'],
    ['poll', '투표 만들기·관리']
  ];
  // 다른 팀·사람이 대표에게 보내는 문의 종류
  const MSG_TYPES = [['guest', '게스트 참여 문의'], ['match', '교류전 요청'], ['etc', '기타 문의']];

  /* ---------- 기본 도구 ---------- */
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  const uid = (p) => p + '_' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
  const ok = (v) => new Promise((r) => setTimeout(() => r(clone(v)), 40)); // 서버 왕복 흉내
  const fail = (msg) => Promise.reject(new Error(msg));
  const clean = (s, max) => String(s == null ? '' : s).trim().slice(0, max || 200);

  function weekStart(d) {
    const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); // 월요일 시작
    return x;
  }
  const weekKey = (d) => ymd(weekStart(d || new Date()));
  function dayDate(weekday, base) {
    const ws = weekStart(base || new Date());
    const x = new Date(ws);
    x.setDate(ws.getDate() + ((weekday + 6) % 7));
    return x;
  }
  function dayView(day) {
    const dt = dayDate(day.weekday);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    return {
      id: day.id, weekday: day.weekday, time: day.time || '', end: day.end || '', place: day.place || '',
      date: ymd(dt),
      title: (dt.getMonth() + 1) + '/' + dt.getDate() + '(' + WEEKDAYS[day.weekday] + ')' + (day.time ? ' ' + day.time + (day.end ? '~' + day.end : '') : ''),
      passed: dt < today
    };
  }

  /* ---------- 회식·행사 (0.9.7) ----------
     team.events = [{ id, kind '회식'|'행사', name, weekday, date, time, end, place, desc }] — 농구하는 날(team.days)과 따로 둔다
       (팀 편성·기록 입력에는 나오지 않고, 옛 버전 앱은 예전처럼 농구 날만 본다)
     team.evAns  = { 행사id: { userId: { a: 1|0, f: 가족, c: 아이, g: 게스트 } } } — 다음 주 모임도 미리 답할 수 있어
       주마다 새로 시작하는 참석 체크(attendance)가 아니라 팀에 둔다. 팀원에게만 내려준다
     매주 반복하지 않고 date 하루만 열리며, 그 주가 지나면 화면에서 빠진다 */
  const EVENT_KINDS = ['회식', '행사'];
  const todayYmd = () => ymd(new Date());
  // 정해 둔 날짜가 아직 그 요일로 유효하면 그대로, 아니면 다음에 오는 그 요일
  function evDate(weekday, date) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || '');
    if (m && new Date(+m[1], +m[2] - 1, +m[3]).getDay() === +weekday && date >= weekKey()) return date;
    const x = dayDate(+weekday);
    if (ymd(x) < todayYmd()) x.setDate(x.getDate() + 7);
    return ymd(x);
  }
  function eventView(e) {
    const p = e.date.split('-');
    const when = (+p[1]) + '/' + (+p[2]) + '(' + WEEKDAYS[e.weekday] + ')';
    return { id: e.id, kind: e.kind, name: e.name || '', weekday: e.weekday, date: e.date, time: e.time || '', end: e.end || '', place: e.place || '', desc: e.desc || '',
      title: when + (e.time ? ' ' + e.time + (e.end ? '~' + e.end : '') : ''), label: when + ' ' + (e.name || e.kind), passed: e.date < todayYmd() };
  }
  const liveEvents = (t) => (t.events || []).filter((e) => e.date >= weekKey());
  const cleanCnt = (v) => Math.min(Math.max(Math.floor(Number(v) || 0), 0), 30);
  // 팀을 나간 사람의 회식·행사 응답 지우기
  function dropEvAns(teamId, userId) { const t = db.teams[teamId]; if (t && t.evAns) Object.values(t.evAns).forEach((x) => { delete x[userId]; }); }

  /* ---------- 투표 (0.10.0) ----------
     게시글과 같은 표(posts)에 kind 'poll' 로 둔다:
     { id, teamId, kind:'poll', userId, name, at, poll: { title, type 'player'(선수)|'text'(글자)|'item'(사진), max 1~20 또는 99(제한 없음), anon, add(회원도 항목 추가), lay 1|2|3(사진 배열),
       end 'YYYY-MM-DDTHH:MM'(한국 시각, 빈 글자 = 마감 없음), closed, again(초기화하고 다시 시작), all(후보 = 정회원 전체),
       extra: [{ id, name }] 선수 투표에 이름을 적어 넣은 후보 (게스트·휴식회원은 id = userId, 팀원이 아니면 새 id),
       items: [{ id, name, desc, link, img, by, byName, mgr, edited }]  — 선수 투표의 항목 id 는 그 사람의 userId
       votes: { userId: [항목 id] } } }
     익명이면 누가 골랐는지는 대표에게도 내려주지 않는다. 사진은 앱이 줄인 JPEG 를 보내면 서버가 저장소에 올리고 주소로 바꾼다 (handler.js putImages) */
  const POLL_TYPES = ['player', 'text', 'item'], POLL_NOLIMIT = 99, POLL_MAX = 30, POLL_ITEMS = 60, POLL_MINE = 10;
  const nowMin = () => { const d = new Date(); return ymd(d) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const pollClosed = (q) => !!q.closed || (!!q.end && q.end <= nowMin());
  const pollKey = (s) => String(s || '').replace(/\s+/g, '').toLowerCase(); // 띄어쓰기·대소문자만 다른 이름은 같은 항목
  const canPoll = (teamId) => can(teamId, 'poll') && !isOpView(teamId);
  function pollPost(teamId, id) {
    if (!isActive(teamId)) throw new Error('팀원만 투표할 수 있습니다');
    const p = db.posts.find((x) => x.id === id && x.teamId === teamId && x.kind === 'poll');
    if (!p) throw new Error('없는 투표입니다. 지워졌을 수 있습니다');
    return p;
  }
  const memberItems = (teamId, regular) => activeMembers(teamId).filter((m) => !regular || ((m.profile || {}).memberType || '정회원') === '정회원').map((m) => ({ id: m.userId, name: (m.profile || {}).name || '이름 없음' })).sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  // 선수 투표의 후보: 진행 중이면 지금 이름으로, '정회원 전체'면 지금 정회원 + 추가한 이름. 마감 뒤에는 저장된 그대로.
  // 정회원에서 빠졌어도 이미 표를 받은 사람은 남긴다
  function pollItems(p) {
    const q = p.poll;
    if (q.type !== 'player' || pollClosed(q)) return q.items;
    const ms = memberItems(p.teamId), now = (o) => ms.find((m) => m.id === o.id) || o;
    if (!q.all) return q.items.map(now);
    const out = memberItems(p.teamId, true), add = (o) => { if (!out.some((x) => x.id === o.id)) out.push(now(o)); };
    (q.extra || []).forEach(add);
    q.items.filter((o) => Object.keys(q.votes).some((u) => q.votes[u].includes(o.id))).forEach(add);
    return out;
  }
  const pollMost = (q) => Math.max(0, ...Object.keys(q.votes).map((u) => q.votes[u].length));
  function pollEnd(v) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(v || ''));
    const d = m && new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
    if (!d || d.getMonth() !== +m[2] - 1 || +m[4] > 23 || +m[5] > 59) throw new Error('마감 날짜와 시간을 정하세요');
    if (m[0] <= nowMin()) throw new Error('마감 시간을 지금보다 뒤로 정하세요');
    return m[0];
  }
  function pollLink(v) {
    const s = clean(v, 500); if (!s) return '';
    if (!/^https?:\/\/[^\s"'<>]+$/i.test(s)) throw new Error('주소는 https:// 로 시작해야 합니다');
    return s;
  }
  // 새 사진(줄인 JPEG)만 받는다. '' = 사진 빼기, 그 밖(이미 올린 주소 등) = 그대로
  function pollImg(v, old) {
    if (v === '') return '';
    if (typeof v !== 'string' || v.slice(0, 5) !== 'data:') return old || '';
    if (!/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/=]+$/.test(v)) throw new Error('사진을 읽지 못했습니다. 다른 사진을 골라 주세요');
    if (v.length > 300000) throw new Error('사진이 너무 큽니다. 다른 사진을 골라 주세요');
    return v;
  }
  function pollDropItem(q, itemId) { Object.keys(q.votes).forEach((u) => { q.votes[u] = q.votes[u].filter((i) => i !== itemId); if (!q.votes[u].length) delete q.votes[u]; }); }
  function pollOut(p, uidMe) {
    const q = p.poll, items = pollItems(p), closed = pollClosed(q), mgr = canPoll(p.teamId), op = isOpView(p.teamId), n = {}, who = {};
    Object.keys(q.votes).forEach((u) => q.votes[u].forEach((i) => { n[i] = (n[i] || 0) + 1; (who[i] || (who[i] = [])).push(u); }));
    const nameOf = (u) => { const m = memOf(p.teamId, u); return m ? m.profile.name : '나간 팀원'; };
    return { id: p.id, title: q.title, type: q.type, max: q.max, anon: q.anon, add: q.add, lay: q.lay, end: q.end, closed, again: !!q.again, all: !!q.all,
      count: Object.keys(q.votes).length, mine: q.votes[uidMe] || [], canEdit: mgr, canDelete: mgr || op,
      items: items.map((o) => {
        const x = { id: o.id, name: o.name, n: n[o.id] || 0 };
        if (!q.anon) x.who = (who[o.id] || []).map(nameOf);
        if (q.type !== 'player') Object.assign(x, { desc: o.desc || '', link: o.link || '', img: o.img || '', by: o.byName || '', rec: !o.mgr, edited: !!o.edited,
          canEdit: !closed && (mgr || (!!o.by && o.by === uidMe)), canDelete: op || (!closed && (mgr || (!!o.by && o.by === uidMe))) });
        return x;
      }) };
  }
  const pollDropCand = (q, userId) => { q.items = q.items.filter((o) => o.id !== userId); if (q.extra) q.extra = q.extra.filter((o) => o.id !== userId); pollDropItem(q, userId); };
  const teamPolls = (teamId) => db.posts.filter((p) => p.teamId === teamId && p.kind === 'poll');
  // 팀을 나간 사람: 진행 중인 투표에서 그 사람의 표와 (선수 투표의) 후보를 뺀다. 마감된 결과는 그대로
  function dropPollVotes(teamId, userId) {
    teamPolls(teamId).forEach((p) => {
      const q = p.poll; if (pollClosed(q)) return;
      delete q.votes[userId];
      if (q.type === 'player') pollDropCand(q, userId);
    });
  }
  // 회원 탈퇴: 모든 투표에서 표를 지우고, 후보·올린 사람 이름은 '탈퇴 회원'으로
  function wipePollUser(userId) {
    db.posts.forEach((p) => {
      if (p.kind !== 'poll') return;
      const q = p.poll; delete q.votes[userId];
      if (q.type === 'player' && !pollClosed(q)) pollDropCand(q, userId);
      else if (q.extra) q.extra = q.extra.filter((o) => o.id !== userId);
      q.items.forEach((o) => {
        if (o.by === userId) { o.by = null; o.byName = '탈퇴 회원'; }
        if (o.id !== userId) return;
        const id = uid('x'); o.id = id; o.name = '탈퇴 회원';
        Object.keys(q.votes).forEach((u) => { q.votes[u] = q.votes[u].map((i) => (i === userId ? id : i)); });
      });
    });
  }

  /* ---------- 저장소 ---------- */
  function load() {
    if (ENV) return ENV.db;
    try { const s = localStorage.getItem(KEY); if (s) return JSON.parse(s); } catch (e) { /* 저장소 막힘 */ }
    return null;
  }
  let db = load() || seed();
  function save() { if (ENV) { ENV.dirty = true; return; } try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { /* 무시 */ } }
  upgradeDemo();
  upgradeShape();

  /* 0.2.0: 팀 배정 저장·영상 링크 칸을 만들고, 옛 기록(성공/실패 칸)을 웹페이지 기록지와 같은 13종(성공/시도)으로 바꾼다 */
  function upgradeShape() {
    let changed = false;
    if (!db.lineups) { db.lineups = []; changed = true; }
    if (!db.videos) { db.videos = []; changed = true; }
    Object.values(db.teams).forEach((t) => { if (!t.checkItems) { t.checkItems = defaultChecks(); changed = true; } });
    db.memberships.forEach((m) => {
      const p = m.profile || (m.profile = {});
      if (!p.checks) { p.checks = { paid: !!p.paid, registered: !!p.registered }; delete p.paid; delete p.registered; changed = true; }
      if (p.memberType === '휴활') { p.memberType = '휴식회원'; changed = true; } // 0.5.1: 이름 바꿈
    });
    db.games.forEach((g) => Object.keys(g.stats || {}).forEach((k) => {
      const o = g.stats[k] || {};
      if ('p2m' in o) return;
      const p2 = o.p2 || 0, p3 = o.p3 || 0, ft = o.ft || 0;
      g.stats[k] = { p2m: p2, p2a: p2 + (o.p2x || 0), p3m: p3, p3a: p3 + (o.p3x || 0), ftm: ft, fta: ft + (o.ftx || 0),
        reb: o.reb || 0, ast: o.ast || 0, stl: o.stl || 0, blk: o.blk || 0, tov: o.tov || 0, pf: o.pf || 0, bc: 0 };
      changed = true;
    }));
    if (changed) save();
  }

  /* 옛 형식의 예시 경기를 새 예시 경기(4일 × 4게임, 웹페이지 기록지 칸)로 바꾼다. 직접 만든 팀의 기록은 건드리지 않는다 */
  function upgradeDemo() {
    let changed = false;
    Object.values(db.teams).filter((t) => t.demo).forEach((t) => {
      const old = db.games.filter((g) => g.teamId === t.id && /^g_demo/.test(g.id));
      if (!old.length || old.some((g) => Object.values(g.stats || {}).some((s) => s && 'bc' in s))) return;
      const players = db.memberships.filter((m) => m.teamId === t.id && m.status === 'active').map((m) => ({ key: m.userId, name: (m.profile || {}).name || '이름 없음', guest: false }));
      if (players.length < 4) return;
      db.games = db.games.filter((g) => old.indexOf(g) < 0).concat(demoGames(t.id, +t.id.replace(/\D/g, '') || 1, players, old[0].recorder));
      changed = true;
    });
    if (changed) save();
  }

  /* ---------- 권한 도우미 (서버의 행 단위 보안 규칙과 같은 기준) ---------- */
  const me = () => (db.session ? db.users[db.session] || null : null);
  const memOf = (teamId, userId) => db.memberships.find((m) => m.teamId === teamId && m.userId === userId) || null;
  /* 운영자(앱 전체 관리자): 서버(handler.js)가 계정 고유번호로 판별해 db.op 를 켠다. 앱(체험판)에서는 늘 꺼져 있다.
     운영자는 소속이 아닌 팀도 '대표처럼' 볼 수 있다 (가짜 소속 opMem — db.memberships 에는 넣지 않으므로 저장되지 않는다).
     그 팀에서 바꾸는 기능은 handler.js 가 OP_WRITES 만 허용한다. */
  const isOp = () => !!(db.op && me());
  const opMem = (teamId) => ({ teamId, userId: me().id, role: 'owner', status: 'active', joinedAt: 0, message: '', op: true, profile: { name: '운영자', memberType: '정회원', checks: {} } });
  const isOpView = (teamId) => !!(isOp() && db.teams[teamId] && !memOf(teamId, me().id));
  const myMem = (teamId) => { const u = me(); if (!u) return null; return memOf(teamId, u.id) || (isOpView(teamId) ? opMem(teamId) : null); };
  const isActive = (teamId) => { const m = myMem(teamId); return !!(m && m.status === 'active'); };
  // 대표 = 모든 권한. 임원(role 'admin') = 대표가 골라 준 권한(perms)만 (perms 가 없던 옛 관리자는 모든 권한)
  const PERM_KEYS = PERMS.map((p) => p[0]);
  const permsOf = (m) => (!m || m.status !== 'active' ? [] : m.role === 'owner' ? PERM_KEYS.slice() : m.role === 'admin' ? (Array.isArray(m.perms) ? m.perms.filter((k) => PERM_KEYS.includes(k)) : PERM_KEYS.slice()) : []);
  const can = (teamId, perm) => permsOf(myMem(teamId)).includes(perm);
  const isAdmin = (teamId) => { const m = myMem(teamId); return !!(m && m.status === 'active' && (m.role === 'owner' || m.role === 'admin')); }; // 관리 탭을 볼 수 있는 사람(대표·임원)
  const isOwner = (teamId) => { const m = myMem(teamId); return !!(m && m.status === 'active' && m.role === 'owner'); };
  const prefsOf = (userId) => db.prefs[userId] || (db.prefs[userId] = {}); // 기본 팀·보낸 문의 등 (다른 값을 지우지 않게 고쳐 쓴다)
  const activeMembers = (teamId) => db.memberships.filter((m) => m.teamId === teamId && m.status === 'active');
  function needLogin() { if (!me()) throw new Error('로그인이 필요합니다'); }
  function team(teamId) { const t = db.teams[teamId]; if (!t) throw new Error('없는 팀입니다'); return t; }

  function profileOut(m, full) {
    const p = m.profile || {};
    const o = { userId: m.userId, role: m.role, name: p.name || '이름 없음', number: p.number || '', position: p.position || '', memberType: p.memberType || '정회원' };
    if (full) { o.checks = Object.assign({}, p.checks); o.birthYear = p.birthYear || ''; o.joinedAt = m.joinedAt; if (m.role === 'admin') o.perms = permsOf(m); }
    return o;
  }
  function sortMembers(list) {
    const rank = { owner: 0, admin: 1, member: 2 };
    const tr = { '정회원': 0, '게스트': 1, '휴식회원': 2 };
    return list.sort((a, b) => (rank[a.role] - rank[b.role]) || (tr[a.memberType] - tr[b.memberType]) || a.name.localeCompare(b.name, 'ko'));
  }

  function wrap(fn) { // 동기 함수 → 서버처럼 Promise 로 (서버 안에서는 그대로 돌려준다)
    if (ENV) return function () { return clone(fn.apply(null, arguments)); };
    return function () {
      try { const v = fn.apply(null, arguments); return ok(v); } catch (e) { return fail(e.message); }
    };
  }

  /* =========================================================
   *  Api
   * ========================================================= */
  const Api = {
    mode: 'local',
    SIDO, WEEKDAYS, POSITIONS, MEMBER_TYPES, STAT_KEYS, PERMS, MSG_TYPES, EVENT_KINDS,
    util: { ymd, weekKey, dayView, evDate },

    /* ----- 로그인 (지금은 체험용 흉내. 실제는 카카오/애플 로그인 결과로 대체) ----- */
    me: wrap(() => { const u = me(); return u && isOp() ? Object.assign({}, u, { op: true }) : u; }),
    demoAccounts: wrap(() => Object.values(db.users).map((u) => ({ id: u.id, nickname: u.nickname, provider: u.provider }))),
    login: wrap((provider, nickname) => {
      const nick = clean(nickname, 20);
      if (!nick) throw new Error('이름을 입력하세요');
      let u = Object.values(db.users).find((x) => x.provider === provider && x.nickname === nick);
      if (!u) { u = { id: uid('u'), provider, nickname: nick, createdAt: Date.now() }; db.users[u.id] = u; }
      db.session = u.id; save();
      return u;
    }),
    logout: wrap(() => { db.session = null; save(); return true; }),
    deleteAccount: wrap(() => {
      needLogin();
      const u = me();
      db.memberships.filter((m) => m.userId === u.id && m.role === 'owner' && m.status === 'active').forEach((m) => {
        const next = activeMembers(m.teamId).filter((x) => x.userId !== u.id)
          .sort((a, b) => (a.role === 'admin' ? -1 : 0) - (b.role === 'admin' ? -1 : 0) || a.joinedAt - b.joinedAt)[0];
        if (next) next.role = 'owner'; else removeTeamData(m.teamId);
      });
      db.memberships.filter((m) => m.userId === u.id).forEach((m) => dropEvAns(m.teamId, u.id));
      wipePollUser(u.id);
      db.memberships = db.memberships.filter((m) => m.userId !== u.id);
      db.attendance = db.attendance.filter((a) => a.userId !== u.id);
      db.posts.forEach((p) => { if (p.userId === u.id) { p.userId = null; p.name = '탈퇴 회원'; p.fromTeam = ''; } (p.comments || []).concat(p.replies || []).forEach((c) => { if (c.userId === u.id) { c.userId = null; c.name = '탈퇴 회원'; } }); });
      db.games.forEach((g) => g.teams.forEach((t) => t.players.forEach((pl) => { if (pl.key === u.id) { pl.key = 'x_' + uid('d'); pl.name = '탈퇴 회원'; } })));
      delete db.users[u.id];
      if (db.prefs) delete db.prefs[u.id];
      db.session = null; save();
      return true;
    }),

    /* ----- 내 소속 ----- */
    myMemberships: wrap(() => {
      const u = me(); if (!u) return [];
      const primary = (db.prefs[u.id] || {}).primaryTeamId;
      return db.memberships.filter((m) => m.userId === u.id && db.teams[m.teamId]).map((m) => ({
        teamId: m.teamId, teamName: db.teams[m.teamId].name, teamLogo: db.teams[m.teamId].logo || '', sido: db.teams[m.teamId].sido,
        role: m.role, status: m.status, primary: m.teamId === primary
      }));
    }),
    setPrimary: wrap((teamId) => { needLogin(); if (!isActive(teamId)) throw new Error('소속 팀만 기본 팀으로 정할 수 있습니다'); prefsOf(me().id).primaryTeamId = teamId; save(); return true; }),
    // 내가 문의를 보낸 팀 (내 정보 화면에서 다시 찾아가기용, 최근 순)
    myInquiries: wrap(() => { const u = me(); if (!u) return []; return clone(((db.prefs[u.id] || {}).sent || []).slice().sort((a, b) => b.at - a.at)); }),

    /* ----- 팀 ----- */
    listTeams: wrap((opt) => {
      const o = opt || {};
      const q = clean(o.q, 30).toLowerCase();
      return Object.values(db.teams)
        .filter((t) => (!o.sido || t.sido === o.sido) && (!q || (t.name + ' ' + t.area).toLowerCase().includes(q)))
        .map((t) => {
          const m = myMem(t.id);
          return { id: t.id, name: t.name, sido: t.sido, area: t.area, intro: t.intro, logo: t.logo || '', kba: t.kba || '', memberCount: activeMembers(t.id).length, myStatus: m ? m.status : '', myRole: m ? m.role : '', demo: !!t.demo };
        })
        .sort((a, b) => (b.myStatus ? 1 : 0) - (a.myStatus ? 1 : 0) || b.memberCount - a.memberCount);
    }),
    getTeam: wrap((teamId) => {
      const t = team(teamId);
      const m = myMem(teamId);
      const member = isActive(teamId);
      const v = {
        id: t.id, name: t.name, sido: t.sido, area: t.area, intro: t.intro, demo: !!t.demo, logo: t.logo || '', logoStyle: cleanLogoStyle(t.logoStyle), kba: t.kba || '', theme: cleanTheme(t.theme),
        checkItems: member ? clone(t.checkItems || []) : [],
        days: t.days.map(dayView),
        events: member ? liveEvents(t).map(eventView) : [], // 회식·행사는 팀원에게만
        memberCount: activeMembers(teamId).length,
        my: m ? { status: m.status, role: m.role, profile: profileOut(m, true) } : null,
        isMember: member, isAdmin: isAdmin(teamId), isOwner: isOwner(teamId), perms: permsOf(m), opView: isOpView(teamId),
        // 다른 팀 사람에게는 공지·회비·선수등록을 내려주지 않는다
        notice: member ? (t.notice || '') : null,
        privacy: privacyOf(t),
        // 팀원 이름은 대표가 '다른 팀에 공개'를 껐으면 다른 팀에게 내려주지 않는다 (인원수는 그대로)
        members: member || privacyOf(t).members ? sortMembers(activeMembers(teamId).map((x) => profileOut(x, member))) : []
      };
      if (can(teamId, 'join')) v.pendingCount = db.memberships.filter((x) => x.teamId === teamId && x.status === 'pending').length;
      if (member && !isOpView(teamId)) v.pollTodo = teamPolls(teamId).filter((p) => !pollClosed(p.poll) && !p.poll.votes[me().id]).length; // 아직 안 한 투표 수
      if (can(teamId, 'msg')) v.msgUnread = db.posts.filter((p) => p.teamId === teamId && p.kind === 'msg' && !p.readByTeam).length;
      return v;
    }),
    createTeam: wrap((data) => {
      needLogin();
      const name = clean(data.name, 30);
      if (!name) throw new Error('팀 이름을 입력하세요');
      if (!SIDO.includes(data.sido)) throw new Error('지역(시·도)을 선택하세요');
      if (data.kba !== 'yes' && data.kba !== 'no') throw new Error('대한민국농구협회 등록 팀인지 선택하세요');
      if (Object.values(db.teams).some((t) => t.name === name && t.sido === data.sido)) throw new Error('같은 지역에 같은 이름의 팀이 있습니다');
      const t = {
        id: uid('t'), name, sido: data.sido, area: clean(data.area, 40), intro: clean(data.intro, 300),
        createdBy: me().id, createdAt: Date.now(), notice: '', kba: data.kba, logo: cleanLogo(data.logo), checkItems: defaultChecks(),
        days: (data.days && data.days.length ? data.days : [{ weekday: 3, time: '20:00', place: '' }]).map((d) => ({ id: uid('d'), weekday: +d.weekday, time: clean(d.time, 10), end: clean(d.end, 10), place: clean(d.place, 40) }))
      };
      db.teams[t.id] = t;
      db.memberships.push({ teamId: t.id, userId: me().id, role: 'owner', status: 'active', joinedAt: Date.now(), message: '', profile: cleanProfile(data.profile, true) });
      if (!(db.prefs[me().id] || {}).primaryTeamId) prefsOf(me().id).primaryTeamId = t.id;
      save();
      return { id: t.id };
    }),
    updateTeam: wrap((teamId, patch) => {
      // 바꾸려는 칸마다 그 권한이 있어야 한다 (공지 = notice, 요일 = schedule, 나머지 팀 정보 = team)
      const need = (k) => { if (!can(teamId, k)) throw new Error('이 항목을 바꿀 권한이 없습니다. 대표에게 권한을 받으세요'); };
      if (!isAdmin(teamId)) throw new Error('대표나 임원만 바꿀 수 있습니다');
      if (patch.notice != null) need('notice');
      if (patch.days || patch.events) need('schedule');
      if (['name', 'sido', 'area', 'intro', 'logo', 'kba', 'checkItems'].some((k) => patch[k] != null) || patch.theme !== undefined || patch.logoStyle !== undefined) need('team');
      if (patch.privacy != null && !isOwner(teamId)) throw new Error('다른 팀에 보일 항목은 대표만 정할 수 있습니다');
      const t = team(teamId);
      if (patch.name != null) { const n = clean(patch.name, 30); if (!n) throw new Error('팀 이름을 입력하세요'); t.name = n; }
      if (patch.sido != null) { if (!SIDO.includes(patch.sido)) throw new Error('지역을 선택하세요'); t.sido = patch.sido; }
      if (patch.area != null) t.area = clean(patch.area, 40);
      if (patch.intro != null) t.intro = clean(patch.intro, 300);
      if (patch.notice != null) t.notice = clean(patch.notice, 2000);
      if (patch.logo != null) t.logo = cleanLogo(patch.logo);
      if (patch.theme !== undefined) t.theme = cleanTheme(patch.theme); // null = 기본 색으로
      if (patch.logoStyle !== undefined) t.logoStyle = cleanLogoStyle(patch.logoStyle);
      if (patch.privacy != null) t.privacy = privacyOf({ privacy: patch.privacy });
      if (patch.kba != null) { if (patch.kba !== 'yes' && patch.kba !== 'no') throw new Error('협회 등록 여부를 선택하세요'); t.kba = patch.kba; }
      if (patch.checkItems) {
        const seen = {};
        t.checkItems = patch.checkItems.slice(0, 10).map((c) => ({ id: clean(c.id, 20) || uid('c'), label: clean(c.label, 12) }))
          .filter((c) => c.label && !seen[c.id] && (seen[c.id] = 1));
      }
      if (patch.days) {
        if (!patch.days.length && !(patch.events || liveEvents(t)).length) throw new Error('농구하는 날이나 회식·행사를 하나 이상 두세요');
        t.days = patch.days.map((d) => ({ id: d.id || uid('d'), weekday: +d.weekday, time: clean(d.time, 10), end: clean(d.end, 10), place: clean(d.place, 40) }))
          .sort((a, b) => ((a.weekday + 6) % 7) - ((b.weekday + 6) % 7));
      }
      if (patch.events) {
        const had = new Set((t.events || []).map((e) => e.id));
        t.events = patch.events.slice(0, 20).filter((e) => e && +e.weekday >= 0 && +e.weekday <= 6).map((e) => ({
          id: had.has(e.id) ? e.id : uid('e'), kind: EVENT_KINDS.includes(e.kind) ? e.kind : '회식', name: clean(e.name, 20), weekday: +e.weekday, date: evDate(e.weekday, clean(e.date, 10)),
          time: clean(e.time, 10), end: clean(e.end, 10), place: clean(e.place, 40), desc: clean(e.desc, 200) }))
          .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
        const keep = new Set(t.events.map((e) => e.id));
        Object.keys(t.evAns || {}).forEach((k) => { if (!keep.has(k)) delete t.evAns[k]; }); // 지운 모임의 응답도 함께 지운다
      }
      save();
      return true;
    }),
    deleteTeam: wrap((teamId) => { if (!isOwner(teamId)) throw new Error('대표만 팀을 삭제할 수 있습니다'); removeTeamData(teamId); save(); return true; }),
    /* ----- 운영자 전용: 대표 바꾸기 (전 대표들은 모든 권한 임원으로) · 팀 삭제 ----- */
    opSetOwner: wrap((teamId, userId) => {
      if (!isOp()) throw new Error('운영자만 쓸 수 있습니다');
      team(teamId);
      const m = memOf(teamId, userId);
      if (!m || m.status !== 'active') throw new Error('그 팀의 팀원에게만 대표를 맡길 수 있습니다');
      db.memberships.filter((x) => x.teamId === teamId && x.role === 'owner' && x !== m).forEach((x) => { x.role = 'admin'; x.perms = PERM_KEYS.slice(); });
      m.role = 'owner'; delete m.perms; save();
      return true;
    }),
    opDeleteTeam: wrap((teamId) => { if (!isOp()) throw new Error('운영자만 쓸 수 있습니다'); team(teamId); removeTeamData(teamId); save(); return true; }),

    /* ----- 가입 신청·수락 ----- */
    requestJoin: wrap((teamId, profile, message) => {
      needLogin(); team(teamId);
      const ex = myMem(teamId);
      if (ex) throw new Error(ex.status === 'active' ? '이미 소속된 팀입니다' : '이미 가입 신청을 했습니다');
      const p = cleanProfile(profile, false);
      if (!p.name) throw new Error('팀에서 쓸 이름을 입력하세요');
      db.memberships.push({ teamId, userId: me().id, role: 'member', status: 'pending', joinedAt: Date.now(), message: clean(message, 200), profile: p });
      save();
      return true;
    }),
    cancelJoin: wrap((teamId) => {
      const m = myMem(teamId);
      if (!m || m.status !== 'pending') throw new Error('대기 중인 신청이 없습니다');
      db.memberships.splice(db.memberships.indexOf(m), 1); save();
      return true;
    }),
    leaveTeam: wrap((teamId) => {
      const m = myMem(teamId);
      if (!m) throw new Error('소속된 팀이 아닙니다');
      if (m.role === 'owner' && activeMembers(teamId).length > 1) throw new Error('대표는 다른 팀원에게 대표를 넘긴 뒤 나갈 수 있습니다');
      if (m.role === 'owner') removeTeamData(teamId);
      else { db.memberships.splice(db.memberships.indexOf(m), 1); db.attendance = db.attendance.filter((a) => !(a.teamId === teamId && a.userId === m.userId)); dropEvAns(teamId, m.userId); dropPollVotes(teamId, m.userId); }
      const pr = db.prefs[me().id]; if (pr && pr.primaryTeamId === teamId) delete pr.primaryTeamId;
      save();
      return true;
    }),
    pendingRequests: wrap((teamId) => {
      if (!can(teamId, 'join')) throw new Error('가입 신청은 대표나 권한을 받은 임원만 볼 수 있습니다');
      return db.memberships.filter((m) => m.teamId === teamId && m.status === 'pending')
        .map((m) => ({ userId: m.userId, nickname: (db.users[m.userId] || {}).nickname || '', message: m.message, at: m.joinedAt, profile: profileOut(m, true) }));
    }),
    decideJoin: wrap((teamId, userId, approve) => {
      if (!can(teamId, 'join')) throw new Error('가입 신청은 대표나 권한을 받은 임원만 수락할 수 있습니다');
      const m = memOf(teamId, userId);
      if (!m || m.status !== 'pending') throw new Error('이미 처리된 신청입니다');
      if (approve) { m.status = 'active'; m.joinedAt = Date.now(); if (!(db.prefs[userId] || {}).primaryTeamId) prefsOf(userId).primaryTeamId = teamId; }
      else db.memberships.splice(db.memberships.indexOf(m), 1);
      save();
      return true;
    }),

    /* ----- 팀원 관리 ----- */
    updateMember: wrap((teamId, userId, patch) => {
      const self = me() && me().id === userId;
      const admin = can(teamId, 'members');
      const roleOnly = patch && Object.keys(patch).every((k) => k === 'role' || k === 'perms');
      if (!admin && !(self && isActive(teamId)) && !(roleOnly && isOwner(teamId))) throw new Error('권한이 없습니다');
      const m = memOf(teamId, userId);
      if (!m || m.status !== 'active') throw new Error('팀원이 아닙니다');
      const p = m.profile || (m.profile = {});
      if (patch.name != null) { const n = clean(patch.name, 20); if (!n) throw new Error('이름을 입력하세요'); p.name = n; }
      if (patch.number != null) p.number = clean(patch.number, 3).replace(/[^0-9]/g, '');
      if (patch.position != null) p.position = POSITIONS.includes(patch.position) ? patch.position : '';
      if (patch.birthYear != null) p.birthYear = clean(patch.birthYear, 4).replace(/[^0-9]/g, '');
      if (admin) { // 회비·선수등록·회원 구분은 관리자만
        if (patch.memberType != null && MEMBER_TYPES.includes(patch.memberType)) p.memberType = patch.memberType;
        if (patch.checks) { // 팀에 있는 항목만 받는다
          const t = team(teamId), c = p.checks || (p.checks = {});
          (t.checkItems || []).forEach((it) => { if (patch.checks[it.id] != null) c[it.id] = !!patch.checks[it.id]; });
        }
      }
      if (patch.role != null || patch.perms != null) {
        if (!isOwner(teamId)) throw new Error('임원 지정과 권한은 대표만 정할 수 있습니다');
        if (m.role === 'owner') throw new Error('대표의 역할은 대표 넘기기로 바꿉니다');
        if (patch.role != null) m.role = patch.role === 'admin' ? 'admin' : 'member';
        if (m.role === 'admin') { if (Array.isArray(patch.perms)) m.perms = PERM_KEYS.filter((k) => patch.perms.includes(k)); else if (!Array.isArray(m.perms)) m.perms = PERM_KEYS.slice(); }
        else delete m.perms;
      }
      save();
      return true;
    }),
    transferOwner: wrap((teamId, userId) => {
      if (!isOwner(teamId)) throw new Error('대표만 넘길 수 있습니다');
      const m = memOf(teamId, userId);
      if (!m || m.status !== 'active') throw new Error('팀원에게만 넘길 수 있습니다');
      const old = myMem(teamId); old.role = 'admin'; old.perms = PERM_KEYS.slice(); // 전 대표는 모든 권한을 가진 임원
      m.role = 'owner'; delete m.perms; save();
      return true;
    }),
    removeMember: wrap((teamId, userId) => {
      if (!can(teamId, 'join')) throw new Error('팀원 내보내기는 대표나 권한을 받은 임원만 할 수 있습니다');
      const m = memOf(teamId, userId);
      if (!m) throw new Error('팀원이 아닙니다');
      if (m.role === 'owner') throw new Error('대표는 내보낼 수 없습니다');
      if (m.role === 'admin' && !isOwner(teamId)) throw new Error('임원은 대표만 내보낼 수 있습니다');
      db.memberships.splice(db.memberships.indexOf(m), 1);
      db.attendance = db.attendance.filter((a) => !(a.teamId === teamId && a.userId === userId));
      dropEvAns(teamId, userId); dropPollVotes(teamId, userId);
      save();
      return true;
    }),

    /* ----- 참석 ----- */
    getAttendance: wrap((teamId) => {
      const t = team(teamId);
      const wk = weekKey();
      const rows = db.attendance.filter((a) => a.teamId === teamId && a.week === wk);
      const counts = {};
      t.days.forEach((d) => { counts[d.id] = rows.filter((a) => a.days.includes(d.id)).length; });
      if (!isActive(teamId)) return privacyOf(t).attendance ? { week: wk, counts, list: null, mine: null } : { week: wk, counts: {}, list: null, mine: null, hidden: true }; // 다른 팀: 인원수만 (대표가 숨기면 그것도 없음)
      const list = rows.map((a) => { const m = memOf(teamId, a.userId); return { userId: a.userId, name: m ? m.profile.name : '?', memberType: m ? m.profile.memberType : '', days: a.days, comment: a.comment, at: a.at }; })
        .sort((a, b) => a.at - b.at);
      // 회식·행사 응답: events = { 행사id: [{ userId, name, memberType, a, f, c, g }] }, myEvents = 내 응답만
      const events = {}, myEvents = {};
      liveEvents(t).forEach((e) => {
        const ans = (t.evAns || {})[e.id] || {};
        events[e.id] = activeMembers(teamId).filter((m) => ans[m.userId]).map((m) => Object.assign({ userId: m.userId, name: m.profile.name, memberType: m.profile.memberType }, ans[m.userId]));
        if (ans[me().id]) myEvents[e.id] = ans[me().id];
      });
      return { week: wk, counts, list, mine: list.find((a) => a.userId === me().id) || null, events, myEvents };
    }),
    // evs = { 행사id: { a, f, c, g } }. 옛 버전 앱·한마디만 바꿀 때는 없다 → 먼저 답한 회식·행사 응답을 그대로 둔다
    submitAttendance: wrap((teamId, days, comment, evs) => {
      if (!isActive(teamId)) throw new Error('팀원으로 수락된 뒤 참석 여부를 올릴 수 있습니다');
      const t = team(teamId);
      const valid = (days || []).filter((d) => d === 'none' || t.days.some((x) => x.id === d));
      const uidMe = me().id, live = liveEvents(t), old = (id) => ((t.evAns || {})[id] || {})[uidMe];
      const answers = {};
      if (evs && typeof evs === 'object') live.filter((e) => !eventView(e).passed).forEach((e) => {
        const x = evs[e.id];
        if (!x) return;
        answers[e.id] = x.a ? { a: 1, f: cleanCnt(x.f), c: cleanCnt(x.c), g: cleanCnt(x.g) } : { a: 0, f: 0, c: 0, g: 0 };
      });
      const goes = live.some((e) => { const x = answers[e.id] || old(e.id); return x && x.a; });
      if (!valid.length && !goes) throw new Error("참석 가능일을 선택하세요. 모두 어려우면 '모두 불참'을 선택하세요");
      // 식당 예약 인원이 정확하도록 회식·행사는 참석·불참을 꼭 고르게 한다
      if (evs && typeof evs === 'object') { const miss = live.map(eventView).find((e) => !e.passed && !answers[e.id]); if (miss) throw new Error(miss.label + ' 참석 여부를 선택하세요'); }
      const wk = weekKey();
      const finalDays = valid.includes('none') ? ['none'] : valid;
      let a = db.attendance.find((x) => x.teamId === teamId && x.userId === me().id && x.week === wk);
      if (!a) { a = { teamId, userId: me().id, week: wk }; db.attendance.push(a); }
      a.days = finalDays; a.comment = clean(comment, 200); a.at = Date.now();
      Object.keys(answers).forEach((id) => { const all = t.evAns || (t.evAns = {}); (all[id] || (all[id] = {}))[uidMe] = answers[id]; });
      save();
      return true;
    }),
    resetWeek: wrap((teamId) => {
      if (!can(teamId, 'schedule')) throw new Error('참석 체크 초기화는 대표나 권한을 받은 임원만 할 수 있습니다');
      const wk = weekKey();
      db.attendance = db.attendance.filter((a) => !(a.teamId === teamId && a.week === wk));
      delete team(teamId).evAns;
      save();
      return true;
    }),

    /* ----- 게시판 (팀원만) ----- */
    listPosts: wrap((teamId) => {
      if (!isActive(teamId)) throw new Error('팀원에게만 공개됩니다');
      const uidMe = me().id;
      return db.posts.filter((p) => p.teamId === teamId && !p.kind).sort((a, b) => b.at - a.at).map((p) => ({
        id: p.id, name: p.name, body: p.body, at: p.at, mine: p.userId === uidMe,
        comments: (p.comments || []).map((c) => ({ id: c.id, name: c.name, body: c.body, at: c.at, mine: c.userId === uidMe }))
      }));
    }),
    addPost: wrap((teamId, body) => {
      if (!isActive(teamId)) throw new Error('팀원만 글을 올릴 수 있습니다');
      const b = clean(body, 1000); if (!b) throw new Error('내용을 입력하세요');
      db.posts.push({ id: uid('p'), teamId, userId: me().id, name: myMem(teamId).profile.name, body: b, at: Date.now(), comments: [] });
      save(); return true;
    }),
    deletePost: wrap((teamId, postId) => {
      const p = db.posts.find((x) => x.id === postId && x.teamId === teamId && !x.kind);
      if (!p) throw new Error('없는 글입니다');
      if (!(isActive(teamId) && (p.userId === me().id || isAdmin(teamId)))) throw new Error('작성자나 관리자만 지울 수 있습니다');
      db.posts.splice(db.posts.indexOf(p), 1); save(); return true;
    }),
    addComment: wrap((teamId, postId, body) => {
      if (!isActive(teamId)) throw new Error('팀원만 댓글을 달 수 있습니다');
      const p = db.posts.find((x) => x.id === postId && x.teamId === teamId && !x.kind);
      if (!p) throw new Error('없는 글입니다');
      const b = clean(body, 500); if (!b) throw new Error('내용을 입력하세요');
      p.comments.push({ id: uid('c'), userId: me().id, name: myMem(teamId).profile.name, body: b, at: Date.now() });
      save(); return true;
    }),
    deleteComment: wrap((teamId, postId, commentId) => {
      const p = db.posts.find((x) => x.id === postId && x.teamId === teamId && !x.kind);
      const c = p && p.comments.find((x) => x.id === commentId);
      if (!c) throw new Error('없는 댓글입니다');
      if (!(isActive(teamId) && (c.userId === me().id || isAdmin(teamId)))) throw new Error('작성자나 관리자만 지울 수 있습니다');
      p.comments.splice(p.comments.indexOf(c), 1); save(); return true;
    }),

    /* ----- 투표 (팀원만. 만들기·설정·마감은 대표와 'poll' 권한 임원) ----- */
    listPolls: wrap((teamId) => {
      if (!isActive(teamId)) throw new Error('팀원에게만 공개됩니다');
      const u = me().id;
      return teamPolls(teamId).map((p) => ({ at: p.at, v: pollOut(p, u) })).sort((a, b) => (a.v.closed - b.v.closed) || b.at - a.at).map((x) => x.v);
    }),
    /* 만들기(id 없음)·설정 바꾸기. 받은 표 때문에 그대로는 저장할 수 없으면 { block: 이유 } 를 돌려주고,
       reset 이면 표만 모두 지우고 바꾼 설정으로 다시 시작한다 (항목은 그대로) */
    savePoll: wrap((teamId, d, reset) => {
      if (!canPoll(teamId)) throw new Error('투표는 대표나 권한을 받은 임원만 만들고 바꿀 수 있습니다');
      d = d || {};
      const old = d.id ? pollPost(teamId, d.id) : null, q0 = old && old.poll;
      const type = old ? q0.type : d.type;
      if (!POLL_TYPES.includes(type)) throw new Error('투표 종류를 고르세요');
      const title = clean(d.title, 40); if (!title) throw new Error('제목을 입력하세요');
      const n = Math.floor(Number(d.max)), max = n === POLL_NOLIMIT ? n : Math.min(20, Math.max(1, n || 1));
      const anon = !!d.anon, most = old ? pollMost(q0) : 0;
      if (old && !reset) {
        if (max < most) return { block: '이미 ' + most + '개를 고른 사람이 있어 ' + most + '개보다 줄일 수 없습니다.' };
        if (q0.anon && !anon && most) return { block: '익명으로 받은 표가 있어 이름 공개로 바꿀 수 없습니다.' };
      }
      const end = d.free === true ? '' : pollEnd(d.end); // free = 마감 없음. 날짜를 실수로 비운 것과 구분한다
      const o = { title, type, max, anon, add: type !== 'player' && !!d.add, lay: [1, 2, 3].includes(+d.lay) ? +d.lay : 2, end, closed: false, again: !!(old && (q0.again || (reset && most))), all: false,
        items: old ? q0.items : [], votes: old && !reset ? q0.votes : {} };
      const u = me().id, myName = myMem(teamId).profile.name;
      if (type === 'player') {
        const ms = memberItems(teamId), pick = Array.isArray(d.pick) ? d.pick : [], was = old ? pollItems(old) : [];
        o.all = d.who === 'all';
        const base = o.all ? memberItems(teamId, true) : ms.filter((m) => pick.includes(m.id)), rest = (a) => a.filter((x) => !base.some((b) => b.id === x.id));
        // 이름으로 추가한 후보: 전부터 있던 후보 → 명단의 게스트·휴식회원 → 명단에 없는 사람 순으로 찾는다 (있던 후보의 표가 남게)
        // 옛 화면이 보낸 요청에는 extra 가 없다 → 있던 것을 그대로 둔다
        const kept = rest(was), guests = rest(ms);
        o.extra = [];
        if (Array.isArray(d.extra)) {
          d.extra.forEach((s) => {
            const name = clean(s, 20), k = pollKey(name), same = (x) => pollKey(x.name) === k && !o.extra.some((y) => y.id === x.id);
            if (!k || o.extra.length >= 20) return;
            const f = kept.find(same) || (base.concat(o.extra).some((x) => pollKey(x.name) === k) ? null : guests.find(same) || { id: uid('x'), name });
            if (f) o.extra.push({ id: f.id, name: f.name });
          });
        } else if (old) o.extra = o.all ? kept : rest(q0.extra || []);
        o.items = base.concat(o.extra);
        if (o.items.length < 2) throw new Error('후보를 두 명 이상 고르세요');
        if (old) was.forEach((x) => { if (!o.items.some((y) => y.id === x.id)) pollDropItem(o, x.id); });
      } else if (!old) {
        const seen = {};
        (Array.isArray(d.items) ? d.items : []).slice(0, POLL_ITEMS).forEach((x) => {
          const name = clean(x, 40), k = pollKey(name); if (!k || seen[k]) return; seen[k] = 1;
          o.items.push({ id: uid('i'), name, desc: '', link: '', img: '', by: u, byName: myName, mgr: true });
        });
        if (type === 'text' && !o.add && o.items.length < 2) throw new Error('항목을 두 개 이상 넣으세요');
      }
      if (old) { if (reset) o.items.forEach((x) => { delete x.edited; }); old.poll = o; save(); return { id: old.id }; }
      if (teamPolls(teamId).length >= POLL_MAX) throw new Error('투표는 팀마다 ' + POLL_MAX + '개까지 둘 수 있습니다. 지난 투표를 지우고 만드세요');
      const p = { id: uid('v'), teamId, kind: 'poll', userId: u, name: myName, at: Date.now(), poll: o };
      db.posts.push(p); save(); return { id: p.id };
    }),
    votePoll: wrap((teamId, pollId, itemId, on) => {
      const p = pollPost(teamId, pollId), q = p.poll, u = me().id;
      if (isOpView(teamId)) throw new Error('이 팀의 팀원만 투표할 수 있습니다');
      if (pollClosed(q)) throw new Error('마감된 투표입니다');
      const items = pollItems(p);
      if (!items.some((o) => o.id === itemId)) throw new Error('없어진 항목입니다. 다시 골라 주세요');
      if (q.type === 'player') q.items = items; // 마감 뒤에도 후보 이름이 남게
      let v = (q.votes[u] || []).filter((i) => i !== itemId && items.some((o) => o.id === i));
      if (on) {
        if (q.max === 1) v = [];
        else if (q.max !== POLL_NOLIMIT && v.length >= q.max) throw new Error('최대 ' + q.max + '개까지 고를 수 있습니다');
        v.push(itemId);
      }
      if (v.length) q.votes[u] = v; else delete q.votes[u];
      save(); return true;
    }),
    /* 항목 올리기(id 없음)·고치기. 표가 있는 항목을 고치면 '수정됨' 표시 */
    savePollItem: wrap((teamId, pollId, d) => {
      const p = pollPost(teamId, pollId), q = p.poll, u = me().id, mgr = canPoll(teamId);
      if (isOpView(teamId) || q.type === 'player') throw new Error('항목을 올릴 수 없는 투표입니다');
      if (pollClosed(q)) throw new Error('마감된 투표입니다');
      d = d || {};
      const o = d.id ? q.items.find((x) => x.id === d.id) : null;
      if (d.id && !o) throw new Error('없어진 항목입니다');
      if (o ? !(mgr || (o.by && o.by === u)) : !(mgr || q.add)) throw new Error(o ? '올린 사람과 대표만 고칠 수 있습니다' : '이 투표는 대표가 올린 항목 중에서만 고를 수 있습니다');
      const name = clean(d.name, 40); if (!pollKey(name)) throw new Error('항목 이름을 입력하세요');
      if (q.items.some((x) => x !== o && pollKey(x.name) === pollKey(name))) throw new Error(o ? '이미 있는 항목 이름입니다' : '이미 있는 항목입니다. 눌러서 투표하세요');
      const nx = { name };
      if (q.type === 'item') Object.assign(nx, { desc: clean(d.desc, 100), link: pollLink(d.link), img: pollImg(d.img, o && o.img) });
      if (o) {
        const voted = Object.keys(q.votes).some((k) => q.votes[k].includes(o.id));
        if (voted && Object.keys(nx).some((k) => (nx[k] || '') !== (o[k] || ''))) o.edited = true;
        Object.assign(o, nx); save(); return { id: o.id };
      }
      if (q.items.length >= POLL_ITEMS) throw new Error('항목은 투표마다 ' + POLL_ITEMS + '개까지 올릴 수 있습니다');
      if (!mgr && q.items.filter((x) => x.by === u).length >= POLL_MINE) throw new Error('항목은 한 사람이 ' + POLL_MINE + '개까지 올릴 수 있습니다');
      const it = Object.assign({ id: uid('i'), desc: '', link: '', img: '', by: u, byName: myMem(teamId).profile.name, mgr }, nx);
      q.items.push(it); save(); return { id: it.id };
    }),
    deletePollItem: wrap((teamId, pollId, itemId) => {
      const p = pollPost(teamId, pollId), q = p.poll, o = q.items.find((x) => x.id === itemId), op = isOpView(teamId);
      if (!o || q.type === 'player') throw new Error('없어진 항목입니다');
      if (!op && pollClosed(q)) throw new Error('마감된 투표입니다');
      if (!(op || canPoll(teamId) || (o.by && o.by === me().id))) throw new Error('올린 사람과 대표만 지울 수 있습니다');
      q.items = q.items.filter((x) => x !== o); pollDropItem(q, itemId); save(); return true;
    }),
    closePoll: wrap((teamId, pollId) => {
      const p = pollPost(teamId, pollId);
      if (!canPoll(teamId)) throw new Error('마감은 대표나 권한을 받은 임원만 할 수 있습니다');
      if (pollClosed(p.poll)) return false;
      if (p.poll.type === 'player') p.poll.items = pollItems(p);
      p.poll.closed = true; p.poll.end = nowMin(); save(); return true; // 마감 시간 = 실제로 마감한 때
    }),
    deletePoll: wrap((teamId, pollId) => {
      const p = pollPost(teamId, pollId);
      if (!canPoll(teamId) && !isOpView(teamId)) throw new Error('투표는 대표나 권한을 받은 임원만 지울 수 있습니다');
      db.posts.splice(db.posts.indexOf(p), 1); save(); return true;
    }),

    /* ----- 문의 (다른 팀·사람 → 대표에게. 게스트 참여·교류전 요청 등)
     *  게시판과 같은 표(posts)에 kind 'msg' 로 둔다. 보낸 사람은 자기 문의만, 대표·'msg' 권한 임원은 그 팀에 온 문의를 모두 본다 ----- */
    listMessages: wrap((teamId) => {
      team(teamId);
      const u = me(); if (!u) return [];
      const staff = can(teamId, 'msg');
      return db.posts.filter((p) => p.teamId === teamId && p.kind === 'msg' && (staff || p.userId === u.id)).sort((a, b) => (b.lastAt || b.at) - (a.lastAt || a.at)).map((p) => ({
        id: p.id, type: p.type, name: p.name, fromTeam: p.fromTeam || '', body: p.body, at: p.at, lastAt: p.lastAt || p.at, mine: p.userId === u.id,
        unread: staff && p.userId !== u.id ? !p.readByTeam : !p.readByUser,
        replies: (p.replies || []).map((r) => ({ by: r.by, name: r.name, body: r.body, at: r.at }))
      }));
    }),
    sendMessage: wrap((teamId, type, body) => {
      needLogin();
      const t = team(teamId), u = me();
      const b = clean(body, 1000); if (!b) throw new Error('문의 내용을 입력하세요');
      const ty = MSG_TYPES.some((x) => x[0] === type) ? type : 'etc';
      const recent = db.posts.filter((p) => p.teamId === teamId && p.kind === 'msg' && p.userId === u.id && Date.now() - p.at < 86400e3).length;
      if (recent >= 5) throw new Error('같은 팀에는 하루에 문의를 5개까지 보낼 수 있습니다. 보낸 문의에 이어서 글을 남겨 주세요');
      // 보낸 사람의 소속 팀 이름 (기본 팀, 없으면 첫 소속 팀)
      const pt = (db.prefs[u.id] || {}).primaryTeamId;
      const mine = db.memberships.filter((m) => m.userId === u.id && m.status === 'active' && m.teamId !== teamId && db.teams[m.teamId]);
      const from = (mine.find((m) => m.teamId === pt) || mine[0]);
      const now = Date.now();
      db.posts.push({ id: uid('m'), kind: 'msg', type: ty, teamId, userId: u.id, name: u.nickname, fromTeam: from ? db.teams[from.teamId].name : '', body: b, at: now, lastAt: now, replies: [], readByTeam: false, readByUser: true });
      const pr = prefsOf(u.id), sent = (pr.sent || []).filter((x) => x.teamId !== teamId);
      sent.unshift({ teamId, teamName: t.name, sido: t.sido, at: now }); pr.sent = sent.slice(0, 30);
      save();
      return true;
    }),
    replyMessage: wrap((teamId, msgId, body) => {
      needLogin();
      const p = db.posts.find((x) => x.id === msgId && x.teamId === teamId && x.kind === 'msg');
      if (!p) throw new Error('없는 문의입니다');
      const u = me(), staff = can(teamId, 'msg');
      if (!staff && p.userId !== u.id) throw new Error('보낸 사람과 대표만 답할 수 있습니다');
      const b = clean(body, 1000); if (!b) throw new Error('내용을 입력하세요');
      const asTeam = staff && p.userId !== u.id, now = Date.now();
      const m = myMem(teamId);
      (p.replies || (p.replies = [])).push({ by: asTeam ? 'team' : 'user', userId: u.id, name: asTeam ? (m.profile.name || u.nickname) + ' (' + (m.role === 'owner' ? '대표' : '임원') + ')' : u.nickname, body: b, at: now });
      if (p.replies.length > 50) p.replies = p.replies.slice(-50);
      p.lastAt = now;
      if (asTeam) { p.readByTeam = true; p.readByUser = false; } else { p.readByUser = true; p.readByTeam = false; }
      save();
      return true;
    }),
    readMessage: wrap((teamId, msgId) => {
      needLogin();
      const p = db.posts.find((x) => x.id === msgId && x.teamId === teamId && x.kind === 'msg');
      if (!p) return false;
      const u = me();
      if (p.userId === u.id) { if (p.readByUser) return false; p.readByUser = true; }
      else if (can(teamId, 'msg')) { if (p.readByTeam) return false; p.readByTeam = true; }
      else return false;
      save();
      return true;
    }),
    deleteMessage: wrap((teamId, msgId) => {
      needLogin();
      const p = db.posts.find((x) => x.id === msgId && x.teamId === teamId && x.kind === 'msg');
      if (!p) throw new Error('없는 문의입니다');
      if (p.userId !== me().id && !can(teamId, 'msg')) throw new Error('보낸 사람과 대표만 지울 수 있습니다');
      db.posts.splice(db.posts.indexOf(p), 1); save(); return true;
    }),

    /* ----- 경기 기록 (다른 팀도 볼 수 있음) ----- */
    listGames: wrap((teamId) => {
      const t = team(teamId);
      if (!isActive(teamId) && !privacyOf(t).games) return []; // 대표가 경기 기록을 다른 팀에 숨김
      return db.games.filter((g) => g.teamId === teamId).sort((a, b) => (b.date.localeCompare(a.date)) || (b.gameNo - a.gameNo));
    }),
    saveGame: wrap((teamId, g) => {
      if (!isActive(teamId)) throw new Error('팀원만 기록할 수 있습니다');
      const today = ymd(new Date());
      if (!/^\d{4}-\d{2}-\d{2}$/.test(g.date || '')) throw new Error('날짜가 올바르지 않습니다');
      if (g.date !== today && !can(teamId, 'records')) throw new Error('회원은 경기 당일 기록만 저장할 수 있습니다. 지난 기록은 대표나 권한을 받은 임원이 저장합니다');
      const no = Math.max(1, Math.min(99, parseInt(g.gameNo, 10) || 1));
      const scope = g.scope === 'team' ? 'team' : 'all';
      const who = myMem(teamId).profile.name, now = Date.now();
      const teams = (g.teams || []).slice(0, scope === 'team' ? 1 : 4).map((t, i) => ({
        name: clean(t.name, 12) || String.fromCharCode(65 + i), color: clean(t.color, 12) || '#8d8d8d',
        players: (t.players || []).map((p) => ({ key: clean(p.key, 40), name: clean(p.name, 20), guest: !!p.guest, position: POSITIONS.includes(p.position) ? p.position : '' })),
        recorder: who, at: now
      })).filter((t) => t.players.length);
      if (!teams.length) throw new Error('저장할 선수가 없습니다');
      let row = db.games.find((x) => x.teamId === teamId && x.date === g.date && x.gameNo === no);
      if (!row) { row = { id: uid('g'), teamId, date: g.date, gameNo: no, teams: [], stats: {} }; db.games.push(row); }
      if (scope === 'all') { row.teams = teams; row.stats = {}; }
      else { // 같은 팀 이름의 옛 기록만 지우고 새로 넣는다 (상대 팀 기록은 그대로)
        const old = row.teams.find((t) => t.name === teams[0].name);
        if (old) old.players.forEach((p) => { delete row.stats[p.key]; });
        row.teams = row.teams.filter((t) => t.name !== teams[0].name).concat(teams).sort((x, y) => x.name.localeCompare(y.name));
      }
      let count = 0;
      teams.forEach((t) => t.players.forEach((p) => {
        const src = (g.stats || {})[p.key] || {}, o = {};
        STAT_KEYS.forEach((k) => { o[k] = Math.max(0, Math.min(999, parseInt(src[k], 10) || 0)); });
        row.stats[p.key] = o; count++;
      }));
      Object.assign(row, { day: clean(g.day, 30), recorder: who, at: now });
      save();
      return { id: row.id, count };
    }),
    deleteGame: wrap((teamId, gameId) => {
      if (!can(teamId, 'records')) throw new Error('경기 기록 삭제는 대표나 권한을 받은 임원만 할 수 있습니다');
      db.games = db.games.filter((x) => !(x.id === gameId && x.teamId === teamId)); save(); return true;
    }),

    /* ----- 팀 배정 저장 (팀 편성 → 기록 입력에서 불러쓰기, 팀원만) ----- */
    saveLineup: wrap((teamId, d) => {
      if (!isActive(teamId)) throw new Error('팀원만 저장할 수 있습니다');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date || '')) throw new Error('날짜가 올바르지 않습니다');
      const teams = (d.teams || []).slice(0, 8).map((t, i) => ({
        label: clean(t.label, 12) || String.fromCharCode(65 + i), color: clean(t.color, 12),
        members: (t.members || []).map((m) => ({ key: clean(m.key, 40), name: clean(m.name, 20), position: POSITIONS.includes(m.position) ? m.position : '', guest: !!m.guest }))
      })).filter((t) => t.members.length);
      if (!teams.length) throw new Error('배정된 팀이 없습니다');
      db.lineups = db.lineups.filter((x) => !(x.teamId === teamId && x.date === d.date)); // 같은 날짜로 다시 저장하면 수정
      db.lineups.push({ teamId, date: d.date, dayId: clean(d.dayId, 40), day: clean(d.day, 30), teams, by: myMem(teamId).profile.name, at: Date.now() });
      save();
      return { count: teams.reduce((n, t) => n + t.members.length, 0) };
    }),
    // date 로 저장된 배정, 없으면 그 요일(dayId)로 가장 나중에 저장된 배정
    getLineup: wrap((teamId, q) => {
      if (!isActive(teamId)) throw new Error('팀원에게만 공개됩니다');
      const list = db.lineups.filter((x) => x.teamId === teamId);
      let hit = q && q.date ? list.find((x) => x.date === q.date) : null;
      if (!hit && q && q.dayId) hit = list.filter((x) => x.dayId === q.dayId).sort((x, y) => y.date.localeCompare(x.date))[0];
      return hit ? { date: hit.date, dayId: hit.dayId, day: hit.day, teams: hit.teams } : null;
    }),
    lineupDates: wrap((teamId) => (isActive(teamId) ? db.lineups.filter((x) => x.teamId === teamId).map((x) => [x.date, x.day]) : [])),

    /* ----- 영상 링크 ([날짜, 게임 번호, 주소]. 경기 기록처럼 다른 팀도 볼 수 있음) ----- */
    listVideos: wrap((teamId) => { const t = team(teamId); if (!isActive(teamId) && !privacyOf(t).games) return []; return db.videos.filter((v) => v.teamId === teamId).map((v) => [v.date, v.game, v.url]); }),
    saveVideo: wrap((teamId, date, game, url) => {
      if (!isActive(teamId)) throw new Error('팀원만 등록할 수 있습니다');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new Error('날짜가 올바르지 않습니다');
      const no = Math.max(0, Math.min(99, parseInt(game, 10) || 0));
      const u = clean(url, 300);
      if (u && !/^https?:\/\//i.test(u)) throw new Error('영상 주소를 확인해 주세요');
      db.videos = db.videos.filter((v) => !(v.teamId === teamId && v.date === date && v.game === no)); // 비워서 저장하면 삭제
      if (u) db.videos.push({ teamId, date, game: no, url: u });
      save();
      return true;
    }),

    /* ----- 체험 데이터 ----- */
    resetDemo: wrap(() => { db = seed(); save(); return true; })
  };

  function defaultChecks() { return [{ id: 'paid', label: '회비 납부' }, { id: 'registered', label: '선수등록' }]; } // 데이터를 처음 만들 때도 쓰므로 function 선언으로
  // 로고는 화면에서 작게 줄인 그림(data URL)만 받는다
  const cleanLogo = (v) => (typeof v === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(v) && v.length < 45000 ? v : ''); // 시트 한 칸(5만 자)에 들어가야 한다
  // 팀 색상: 주 색(상단 바·버튼) + 강조 색(아이콘·탭 밑줄). 없으면 null = 앱 기본 색
  const HEX = /^#[0-9a-fA-F]{6}$/;
  // 다른 팀(팀원이 아닌 사람)에게 보일 항목: 팀원 이름·이번 주 참석 인원·경기 기록. 없으면 모두 공개(예전과 같음)
  const privacyOf = (t) => { const p = (t && t.privacy) || {}; return { members: p.members !== false, attendance: p.attendance !== false, games: p.games !== false }; };
  const cleanTheme = (v) => (v && HEX.test(v.main) && HEX.test(v.accent) ? { main: v.main.toLowerCase(), accent: v.accent.toLowerCase() } : null);
  // 상단 바 로고: 크기(s·m·l·xl)·위치(right·left)·테두리·상단 바를 로고 배경색(bg)으로 칠할지. 없으면 null = 기본(보통·오른쪽·테두리)
  const cleanLogoStyle = (v) => (v && typeof v === 'object' ? {
    size: ['s', 'm', 'l', 'xl'].includes(v.size) ? v.size : 'm', pos: v.pos === 'left' ? 'left' : 'right',
    border: v.border !== false, blend: !!v.blend && HEX.test(v.bg), bg: HEX.test(v.bg) ? v.bg.toLowerCase() : ''
  } : null);
  function cleanProfile(p, owner) {
    p = p || {};
    return {
      name: clean(p.name, 20), number: clean(p.number, 3).replace(/[^0-9]/g, ''),
      position: POSITIONS.includes(p.position) ? p.position : '', birthYear: clean(p.birthYear, 4).replace(/[^0-9]/g, ''),
      memberType: '정회원', checks: {}
    };
  }
  function removeTeamData(teamId) {
    delete db.teams[teamId];
    db.memberships = db.memberships.filter((m) => m.teamId !== teamId);
    db.attendance = db.attendance.filter((a) => a.teamId !== teamId);
    db.posts = db.posts.filter((p) => p.teamId !== teamId);
    db.games = db.games.filter((g) => g.teamId !== teamId);
    db.lineups = db.lineups.filter((x) => x.teamId !== teamId);
    db.videos = db.videos.filter((x) => x.teamId !== teamId);
    Object.keys(db.prefs).forEach((k) => { if (db.prefs[k].primaryTeamId === teamId) delete db.prefs[k].primaryTeamId; });
  }

  /* ---------- 체험용 예시 데이터 ---------- */
  function seed() {
    const d = { v: 1, session: null, users: {}, teams: {}, memberships: [], attendance: [], posts: [], games: [], lineups: [], videos: [], prefs: {} };
    let n = 0;
    const user = (nick) => { const u = { id: 'u_demo' + (++n), provider: 'kakao', nickname: nick, createdAt: Date.now() }; d.users[u.id] = u; return u; };
    const wk = weekKey();
    const today = ymd(new Date());
    const pos = ['가드', '가드', '포워드', '포워드', '센터'];
    const plans = [
      { name: '남산 바스켓', sido: '서울', area: '중구 남산체육관', intro: '수·금 저녁에 모이는 동네 농구팀입니다. 초보 환영!', days: [[3, '20:00', '남산체육관', '22:00'], [5, '20:00', '남산체육관', '22:00']], owner: '남산대표', kba: 'yes',
        people: ['김민준', '이서준', '박도윤', '최하준', '정지호', '강은우', '조유준', '윤시우', '장건우'], notice: '이번 주 금요일은 체육관 사정으로 21시에 시작합니다.\n회비는 매달 10일까지 부탁드립니다.' },
      { name: '한강 슈터스', sido: '서울', area: '마포구 망원체육관', intro: '토요일 오전 정기 모임. 3점 슛 좋아하는 분 모십니다.', days: [[6, '09:00', '망원체육관', '12:00']], owner: '한강대표',
        people: ['오현우', '서지환', '신준서', '권도현', '황민재', '안태윤', '송이준'], notice: '토요일 9시 정각 시작, 늦으면 다음 게임부터 들어갑니다.' },
      { name: '해운대 리바운드', sido: '부산', area: '해운대구 국민체육센터', intro: '화·목 저녁 운동, 연습 경기 상대 구합니다.', days: [[2, '19:30', '국민체육센터', '21:30'], [4, '19:30', '국민체육센터', '21:30']], owner: '해운대대표', kba: 'yes',
        people: ['문승우', '배지훈', '홍성민', '유재원', '전우진', '고민혁'], notice: '목요일 연습 경기 있습니다(상대: 수영 바스켓).' }
    ];
    plans.forEach((pl, ti) => {
      const t = { id: 't_demo' + (ti + 1), name: pl.name, sido: pl.sido, area: pl.area, intro: pl.intro, createdAt: Date.now(), notice: pl.notice, demo: true, kba: pl.kba || 'no', logo: '', checkItems: defaultChecks(),
        days: pl.days.map((x, i) => ({ id: 'd_demo' + ti + i, weekday: x[0], time: x[1], end: x[3] || '', place: x[2] })) };
      d.teams[t.id] = t;
      const ow = user(pl.owner);
      t.createdBy = ow.id;
      d.memberships.push({ teamId: t.id, userId: ow.id, role: 'owner', status: 'active', joinedAt: Date.now(), message: '', profile: { name: pl.owner.replace('대표', '') + ' 대표', number: '1', position: '가드', memberType: '정회원', checks: { paid: true, registered: true }, birthYear: '1988' } });
      const keys = [ow.id];
      pl.people.forEach((nm, i) => {
        const u = user(nm);
        keys.push(u.id);
        d.memberships.push({ teamId: t.id, userId: u.id, role: i === 0 ? 'admin' : 'member', status: 'active', joinedAt: Date.now(), message: '',
          profile: { name: nm, number: String(i * 3 + 4), position: pos[i % 5], memberType: i === pl.people.length - 1 ? '게스트' : (i === 4 ? '휴식회원' : '정회원'), checks: { paid: i % 3 !== 2, registered: i % 4 !== 3 }, birthYear: String(1985 + i) } });
        if (i < pl.people.length - 2) {
          d.attendance.push({ teamId: t.id, userId: u.id, week: wk, days: i % 4 === 3 ? ['none'] : t.days.filter((_, k) => (i + k) % 2 === 0 || t.days.length === 1).map((x) => x.id),
            comment: ['이번 주 꼭 갑니다!', '', '조금 늦을 수 있어요', '', '공 챙겨 갈게요', ''][i % 6], at: Date.now() - (10 - i) * 3600e3 });
        }
      });
      d.posts.push({ id: 'p_demo' + ti, teamId: t.id, userId: keys[1], name: pl.people[0], body: '새 유니폼 색깔 투표합니다. 검정 vs 흰색 댓글로 남겨 주세요!', at: Date.now() - 86400e3,
        comments: [{ id: 'c_demo' + ti, userId: keys[2], name: pl.people[1], body: '검정이요', at: Date.now() - 80000e3 }] });
      // 최근 4일 × 4게임 (날마다 팀을 새로 섞는다)
      const mk = (k, i) => ({ key: k, name: i === 0 ? pl.owner.replace('대표', '') + ' 대표' : pl.people[i - 1], guest: false });
      d.games = d.games.concat(demoGames(t.id, ti + 1, keys.map(mk), pl.people[0]));
    });
    d.today = today;
    return d;
  }
  /* 예시 경기 만들기. 선수마다 성향(공격 비중·3점·패스·리바운드·수비)을 정해 두고 그에 맞춰 기록을 뽑는다 */
  function demoGames(teamId, tag, players, recorder) {
    let a = (1000 + tag * 7919) >>> 0;
    const r = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const n = (x) => Math.max(0, Math.round(x));
    const prof = players.map(() => ({ use: 0.5 + r(), three: r(), acc: 0.32 + r() * 0.3, pass: r(), reb: r(), def: r(), care: r() }));
    const out = [];
    [22, 15, 8, 1].forEach((ago, di) => {
      const dt = new Date(); dt.setDate(dt.getDate() - ago);
      const order = players.map((_, i) => i);
      for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); const x = order[i]; order[i] = order[j]; order[j] = x; }
      const half = Math.ceil(order.length / 2);
      const side = (list) => list.map((i) => ({ key: players[i].key, name: players[i].name, guest: false }));
      for (let no = 1; no <= 4; no++) {
        const stats = {};
        order.forEach((i) => {
          const p = prof[i];
          const s = { p2m: 0, p2a: 0, p3m: 0, p3a: 0, ftm: 0, fta: 0, bc: 0 };
          const shots = n(p.use * 4 * (0.6 + r() * 0.8));
          for (let k = 0; k < shots; k++) {
            if (r() < p.three * 0.7) { s.p3a++; if (r() < p.acc * 0.8) s.p3m++; }
            else { s.p2a++; if (r() < p.acc + 0.14) { s.p2m++; if (r() < 0.08) { s.bc++; s.fta++; if (r() < 0.65) s.ftm++; } } }
          }
          if (r() < 0.3 * p.use) for (let k = 0; k < 2; k++) { s.fta++; if (r() < 0.65) s.ftm++; }
          s.reb = n(p.reb * 4 * r() + 0.3); s.ast = n(p.pass * 3 * r()); s.stl = n(p.def * 1.6 * r()); s.blk = n(p.def * p.reb * 1.5 * r());
          s.tov = n((1.2 - p.care) * p.use * 1.5 * r()); s.pf = n(1.8 * r());
          stats[players[i].key] = s;
        });
        out.push({ id: 'g_demo' + tag + '_' + di + no, teamId, date: ymd(dt), gameNo: no,
          teams: [{ name: 'A', color: '#1a1a1a', players: side(order.slice(0, half)), recorder, at: dt.getTime() }, { name: 'B', color: '#f57c00', players: side(order.slice(half)), recorder, at: dt.getTime() }],
          stats, recorder, at: dt.getTime() });
      }
    });
    return out;
  }

  if (ENV) ENV.Api = Api; else window.Api = Api;
})();
