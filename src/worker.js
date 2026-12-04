// 선플 달기 운동 — Cloudflare Worker (API + 정적 파일)
// 학급마다 선생님 비밀번호가 있어요. (선택) 관리자 비밀번호: wrangler secret put TEACHER_PIN

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
const err = (msg, status = 400) => json({ error: msg }, status);

const MAX_FULL = 1_600_000;  // base64 글자 수 (약 1.2MB)
const MAX_THUMB = 300_000;
const AVATARS = ['avatar_01','avatar_02','avatar_03','avatar_04','avatar_05','avatar_06','cheer_boy','cheer_girl','teacher','sleeping_cat','happy_laptop','heart_bubble'];
const IMG_RE = /^data:image\/(jpeg|png|webp);base64,/;

export function parseYouTube(raw) {
  if (!raw) return null;
  let s = String(raw).trim();
  const found = s.match(/https?:\/\/\S+/); if (found) s = found[0];
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { return null; }
  const host = u.hostname.replace(/^(www\.|m\.|music\.)/, '');
  let id = null;
  if (host === 'youtu.be') id = u.pathname.split('/')[1];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else {
      const m = u.pathname.match(/^\/(shorts|live|embed|v)\/([^/?#]+)/);
      if (m) id = m[2];
    }
  }
  if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
  return id;
}

export function normUrl(raw) {
  if (!raw) return null;
  let s = String(raw).trim();
  const f = s.match(/https?:\/\/\S+/); if (f) s = f[0];
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  try { const u = new URL(s); if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.') || s.length > 1000) return null; return u.href; } catch { return null; }
}
function resolveLink(raw) {
  const vid = parseYouTube(raw);
  if (vid) return { vid, link: 'https://www.youtube.com/watch?v=' + vid };
  const link = normUrl(raw);
  return link ? { vid: '', link } : null;
}

async function sha(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const pinHash = (code, pin) => sha('sunple:' + code + ':' + pin);
// 전체 관리자 = 관리자 비밀번호(settings.admin_hash)로 들어와요 (예전 방식: 운영자 학급 코드 + 선생님 비밀번호도 계속 돼요)
async function isAdmin(env, req) {
  const pin = req.headers.get('x-admin-pin') || '';
  const code = cleanCode(req.headers.get('x-admin-code') || '');
  if (!pin) return false;
  if (env.TEACHER_PIN && pin === env.TEACHER_PIN) return true;
  // 관리자 전용 비밀번호 (settings.admin_hash = sha256('sunple:admin:' + 비밀번호))
  const ah = await env.DB.prepare("SELECT value FROM settings WHERE key = 'admin_hash'").first();
  if (ah && ah.value && ah.value === (await sha('sunple:admin:' + pin))) return true;
  const own = await env.DB.prepare("SELECT value FROM settings WHERE key = 'owner_class'").first();
  if (!own || !code || cleanCode(own.value) !== code) return false;
  const row = await getRow(env, code);
  return !!row && !!row.pin && row.pin === (await pinHash(code, pin));
}

async function getRow(env, code) {
  return env.DB.prepare('SELECT * FROM classes WHERE code = ?').bind(code).first();
}
const pub = (row) => ({
  code: row.code, name: row.name, goal: row.goal,
  roster: JSON.parse(row.roster || '[]'), avatars: JSON.parse(row.avatars || '{}'),
  guide: row.guide || '',
  mode: row.mode === 'self' ? 'self' : 'parent',
});

async function isTeacher(env, req, row) {
  const pin = req.headers.get('x-teacher-pin') || '';
  if (!pin) return false;
  if (env.TEACHER_PIN && pin === env.TEACHER_PIN) return true;   // 관리자
  return !!row && !!row.pin && row.pin === (await pinHash(row.code, pin));
}

async function ytTitle(vid) {
  try {
    const r = await fetch(
      'https://www.youtube.com/oembed?format=json&url=' +
        encodeURIComponent('https://www.youtube.com/watch?v=' + vid),
      { cf: { cacheTtl: 86400 } }
    );
    if (!r.ok) return '';
    const j = await r.json();
    return String(j.title || '').slice(0, 120);
  } catch { return ''; }
}

const cleanCode = (c) => String(c || '').trim().toUpperCase().slice(0, 12);
const CODE_RE = /^[A-Z0-9]{4,12}$/;
function randomCode() {
  const L = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const r = crypto.getRandomValues(new Uint32Array(6));
  return L[r[0] % 24] + L[r[1] % 24] + String(r[2] % 10) + String(r[3] % 10) + String(r[4] % 10) + String(r[5] % 10);
}

async function savePost(env, { code, num, name, url, note, img, thumb, imgOptional, noteRequired }) {
  const L = resolveLink(url);
  if (!L) throw new Error('링크 주소가 올바르지 않아요.');
  const vid = L.vid;
  const full = String(img || ''), th = String(thumb || '');
  const hasImg = IMG_RE.test(full) && IMG_RE.test(th);
  if (!hasImg && !imgOptional) throw new Error('댓글 캡처 사진을 올려 주세요.');
  if (hasImg && (full.length > MAX_FULL || th.length > MAX_THUMB)) throw new Error('사진이 너무 커요.');
  if (noteRequired && String(note || '').trim().length < 10) throw new Error('내가 쓴 선플을 10자 이상 써 주세요.');
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  const title = vid ? await ytTitle(vid) : '';
  const created = Date.now();
  const clean = String(note || '').trim().slice(0, 5000);
  const link = L.link;
  const ops = [env.DB.prepare(
    'INSERT INTO posts (id, code, num, name, url, vid, title, note, hearts, fam, posted, img, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?)'
  ).bind(id, code, num, name, link, vid, title, clean, hasImg ? 1 : 0, created)];
  if (hasImg) ops.unshift(env.DB.prepare('INSERT INTO images (id, full, thumb) VALUES (?, ?, ?)').bind(id, full, th));
  await env.DB.batch(ops);
  return { id, code, num, name, url: link, vid, title, note: clean, hearts: 0, fam: 0, posted: 0, img: hasImg ? 1 : 0, created };
}

// 처음 실행될 때 표가 없으면 스스로 만들어요 (schema.sql과 같은 내용)
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS classes (code TEXT PRIMARY KEY, name TEXT NOT NULL, goal INTEGER NOT NULL DEFAULT 100, roster TEXT NOT NULL DEFAULT '[]', avatars TEXT NOT NULL DEFAULT '{}', pin TEXT NOT NULL DEFAULT '', guide TEXT NOT NULL DEFAULT '', updated INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS posts (id TEXT PRIMARY KEY, code TEXT NOT NULL, num INTEGER NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL, vid TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', hearts INTEGER NOT NULL DEFAULT 0, fam INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_posts_code ON posts(code, created)`,
  `CREATE TABLE IF NOT EXISTS images (id TEXT PRIMARY KEY, full TEXT NOT NULL, thumb TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS surveys (id TEXT PRIMARY KEY, code TEXT NOT NULL, role TEXT NOT NULL, num INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', answers TEXT NOT NULL, comment TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_surveys_code ON surveys(code, role)`,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
];
// 나중에 추가된 칸 (이미 있으면 그냥 넘어가요)
const ALTERS = [
  `ALTER TABLE classes ADD COLUMN mode TEXT NOT NULL DEFAULT 'parent'`,
  `ALTER TABLE posts ADD COLUMN posted INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE posts ADD COLUMN img INTEGER NOT NULL DEFAULT 1`,
  `ALTER TABLE posts ADD COLUMN edited INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE classes ADD COLUMN school TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE classes ADD COLUMN school_code TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE classes ADD COLUMN office TEXT NOT NULL DEFAULT ''`,
];

// 나이스 교육정보 개방 포털 — 학교 검색 (인증키 NEIS_API_KEY는 선택, 없으면 결과가 5개까지라 시·도로 좁혀 찾아요)
const OFFICES = ['B10','C10','D10','E10','F10','G10','H10','I10','J10','K10','M10','N10','P10','Q10','R10','S10','T10'];
const KIND_ORDER = { 초등학교: 0, 중학교: 1, 고등학교: 2 };
async function neisSearch(env, q, office, kind) {
  const off = OFFICES.includes(office) ? office : '';
  const knd = ['초등학교', '중학교', '고등학교'].includes(kind) ? kind : '';
  const base = env.NEIS_BASE || 'https://open.neis.go.kr/hub/schoolInfo';
  const url = `${base}?Type=json&pIndex=1&pSize=100&SCHUL_NM=${encodeURIComponent(q)}${off ? `&ATPT_OFCDC_SC_CODE=${off}` : ''}${knd ? `&SCHUL_KND_SC_NM=${encodeURIComponent(knd)}` : ''}${env.NEIS_API_KEY ? `&KEY=${encodeURIComponent(env.NEIS_API_KEY)}` : ''}`;
  const r = await fetch(url, { cf: { cacheTtl: 21600 } });
  if (!r.ok) throw new Error('학교 검색 서버에 연결할 수 없어요.');
  const j = await r.json();
  if (j.RESULT && j.RESULT.CODE === 'INFO-200') return [];
  if (j.RESULT && j.RESULT.CODE !== 'INFO-000') throw new Error('학교 검색 중 문제가 생겼어요.');
  const rows = (j.schoolInfo && j.schoolInfo[1] && j.schoolInfo[1].row) || [];
  return rows.map((x) => ({ name: x.SCHUL_NM, code: x.SD_SCHUL_CODE, officeCode: x.ATPT_OFCDC_SC_CODE, office: x.ATPT_OFCDC_SC_NM,
    kind: x.SCHUL_KND_SC_NM, region: x.LCTN_SC_NM, address: (x.ORG_RDNMA || '').trim() }))
    .sort((a, b) => (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) || a.name.localeCompare(b.name, 'ko'));
}
const cleanSchool = (b) => ({ school: String(b.school || '').trim().slice(0, 40), school_code: String(b.schoolCode || '').replace(/[^0-9A-Za-z]/g, '').slice(0, 12), office: String(b.office || '').trim().slice(0, 20) });
let schemaReady = null;
function ensureSchema(env) {
  if (!schemaReady) schemaReady = (async () => {
    await env.DB.batch(SCHEMA.map((q) => env.DB.prepare(q)));
    for (const q of ALTERS) { try { await env.DB.prepare(q).run(); } catch {} }
  })().catch((e) => { schemaReady = null; throw e; });
  return schemaReady;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    if (!p.startsWith('/api/')) return env.ASSETS.fetch(req);
    await ensureSchema(env);

    try {
      const parts = p.split('/').filter(Boolean); // ['api', ...]
      const method = req.method;

      if (parts[1] === 'ping') return json({ ok: true, neisKey: !!env.NEIS_API_KEY });

      // 전국 학교 검색
      if (parts[1] === 'schools' && method === 'GET') {
        const q = (url.searchParams.get('q') || '').trim();
        if (q.length < 2) return err('학교 이름을 2글자 이상 적어 주세요.');
        try { return json(await neisSearch(env, q.slice(0, 30), url.searchParams.get('office') || '', url.searchParams.get('kind') || '')); }
        catch (e) { return err(e.message || '학교 검색 중 문제가 생겼어요.', 502); }
      }

      // 전체 관리자
      if (parts[1] === 'admin') {
        if (!(await isAdmin(env, req))) return err('관리자 비밀번호가 맞지 않아요.', 401);
        if (parts[2] === 'login' && method === 'POST') return json({ ok: true });
        if (parts[2] === 'overview' && method === 'GET') {
          const { results: cls } = await env.DB.prepare('SELECT code, name, goal, roster, mode, school, office, updated FROM classes ORDER BY school, code').all();
          const { results: ps } = await env.DB.prepare('SELECT code, num, COUNT(*) AS n, SUM(CASE WHEN posted > 0 THEN 1 ELSE 0 END) AS done, MIN(created) AS first, MAX(created) AS last FROM posts WHERE num > 0 GROUP BY code, num').all();
          const { results: sv } = await env.DB.prepare('SELECT code, role, num, answers, comment, created FROM surveys ORDER BY created DESC').all();
          const classes = cls.map((c) => {
            const mine = ps.filter((p) => p.code === c.code);
            return { code: c.code, name: c.name, school: c.school || '', office: c.office || '', goal: c.goal, mode: c.mode || 'parent', students: JSON.parse(c.roster || '[]').length,
              posts: mine.reduce((a, p) => a + p.n, 0), joined: mine.length, done: mine.reduce((a, p) => a + (p.done || 0), 0),
              first: mine.reduce((a, p) => Math.min(a, p.first), Infinity), last: mine.reduce((a, p) => Math.max(a, p.last), 0) };
          }).map((c) => ({ ...c, first: Number.isFinite(c.first) ? c.first : 0 }));
          const names = Object.fromEntries(cls.map((c) => [c.code, c.name]));
          const schools = Object.fromEntries(cls.map((c) => [c.code, c.school || '']));
          // 개인정보 보호: 학생 이름 없이 학급·번호만
          const surveys = sv.map((r) => ({ code: r.code, className: names[r.code] || '', school: schools[r.code] || '', role: r.role, num: r.num, answers: JSON.parse(r.answers), comment: r.comment, created: r.created }));
          return json({ classes, surveys });
        }
        return err('없는 주소예요.', 404);
      }

      // 새 학급 만들기
      if (parts[1] === 'classes' && method === 'POST') {
        const b = await req.json().catch(() => ({}));
        const name = String(b.name || '').trim().slice(0, 30);
        const pin = String(b.pin || '').trim();
        if (!name) return err('학급 이름을 적어 주세요.');
        if (pin.length < 4) return err('선생님 비밀번호는 4자리 이상으로 정해 주세요.');
        let code = cleanCode(b.code);
        if (code) {
          if (!CODE_RE.test(code)) return err('학급 코드는 영어·숫자 4~12자로 정해 주세요.');
          if (await getRow(env, code)) return err('이미 있는 학급 코드예요. 다른 코드로 정해 주세요.', 409);
        } else {
          for (let i = 0; i < 20; i++) { code = randomCode(); if (!(await getRow(env, code))) break; }
        }
        const goal = Math.max(1, Math.min(9999, parseInt(b.goal, 10) || 100));
        const sc = cleanSchool(b);
        if (!sc.school) return err('학교를 검색해서 골라 주세요.');
        await env.DB.prepare('INSERT INTO classes (code, name, goal, roster, avatars, pin, mode, school, school_code, office, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(code, name, goal, '[]', '{}', await pinHash(code, pin), b.mode === 'self' ? 'self' : 'parent', sc.school, sc.school_code, sc.office, Date.now()).run();
        return json(pub(await getRow(env, code)));
      }

      // 이미지
      if (parts[1] === 'img' && parts[2] && method === 'GET') {
        const size = url.searchParams.get('size') === 'thumb' ? 'thumb' : 'full';
        const row = await env.DB.prepare(`SELECT ${size} AS d FROM images WHERE id = ?`).bind(parts[2]).first();
        if (!row) return new Response('not found', { status: 404 });
        const m = String(row.d).match(/^data:(image\/[a-z]+);base64,(.*)$/);
        if (!m) return new Response('bad', { status: 500 });
        const bin = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
        return new Response(bin, {
          headers: { 'content-type': m[1], 'cache-control': 'public, max-age=31536000, immutable' },
        });
      }

      // 부모님이 유튜브에 달았어요
      if (parts[1] === 'posts' && parts[2] && parts[3] === 'posted' && method === 'POST') {
        const body = await req.json().catch(() => ({}));
        const post = await env.DB.prepare('SELECT num FROM posts WHERE id = ?').bind(parts[2]).first();
        if (!post) return err('글을 찾을 수 없어요.', 404);
        if (post.num !== parseInt(body.num, 10)) return err('우리 아이 선플만 표시할 수 있어요.', 403);
        const t = Date.now();
        await env.DB.prepare('UPDATE posts SET posted = ? WHERE id = ?').bind(t, parts[2]).run();
        return json({ ok: true, posted: t });
      }

      // 하트 (친구/가족)
      if (parts[1] === 'posts' && parts[2] && parts[3] === 'heart' && method === 'POST') {
        const body = await req.json().catch(() => ({}));
        const col = body.from === 'family' ? 'fam' : 'hearts';
        await env.DB.prepare(`UPDATE posts SET ${col} = ${col} + 1 WHERE id = ?`).bind(parts[2]).run();
        const row = await env.DB.prepare('SELECT hearts, fam FROM posts WHERE id = ?').bind(parts[2]).first();
        if (!row) return err('글을 찾을 수 없어요.', 404);
        return json(row);
      }

      // /api/class/:code ...
      if (parts[1] === 'class' && parts[2]) {
        const code = cleanCode(parts[2]);
        const row = await getRow(env, code);
        const notFound = () => err('학급 코드를 찾을 수 없어요.', 404);

        if (parts.length === 3 && method === 'GET') return row ? json(pub(row)) : notFound();

        // 선생님 비밀번호 확인
        if (parts[3] === 'teacher' && method === 'POST') {
          if (!row) return notFound();
          return (await isTeacher(env, req, row)) ? json({ ...pub(row), school: row.school || '', schoolCode: row.school_code || '', office: row.office || '' }) : err('비밀번호가 맞지 않아요.', 401);
        }

        // 학급 설정 저장
        if (parts.length === 3 && method === 'PUT') {
          if (!row) return notFound();
          if (!(await isTeacher(env, req, row))) return err('선생님 비밀번호가 필요해요.', 401);
          const b = await req.json();
          const roster = (Array.isArray(b.roster) ? b.roster : [])
            .map((s) => ({ num: parseInt(s.num, 10), name: String(s.name || '').trim().slice(0, 20) }))
            .filter((s) => s.num > 0 && s.name)
            .sort((a, b) => a.num - b.num)
            .slice(0, 60);
          const name = String(b.name || row.name).trim().slice(0, 30);
          const goal = Math.max(1, Math.min(9999, parseInt(b.goal, 10) || 100));
          const guide = String(b.guide ?? row.guide ?? '').slice(0, 1000);
          const sc = b.school ? cleanSchool(b) : { school: row.school || '', school_code: row.school_code || '', office: row.office || '' };
          let pinSql = row.pin;
          if (b.newPin) {
            if (String(b.newPin).length < 4) return err('새 비밀번호는 4자리 이상이에요.');
            pinSql = await pinHash(code, String(b.newPin));
          }
          await env.DB.prepare('UPDATE classes SET name = ?, goal = ?, roster = ?, pin = ?, guide = ?, mode = ?, school = ?, school_code = ?, office = ?, updated = ? WHERE code = ?')
            .bind(name, goal, JSON.stringify(roster), pinSql, guide, b.mode === 'self' ? 'self' : (b.mode === 'parent' ? 'parent' : (row.mode || 'parent')), sc.school, sc.school_code, sc.office, Date.now(), code).run();
          const nr = await getRow(env, code);
          return json({ ...pub(nr), school: nr.school || '', schoolCode: nr.school_code || '', office: nr.office || '' });
        }

        // 내 캐릭터 바꾸기
        if (parts[3] === 'avatar' && method === 'PUT') {
          if (!row) return notFound();
          const b = await req.json();
          const num = parseInt(b.num, 10);
          if (!JSON.parse(row.roster).some((s) => s.num === num)) return err('명단에 없는 번호예요.');
          if (!AVATARS.includes(b.av)) return err('없는 캐릭터예요.');
          await env.DB.prepare(`UPDATE classes SET avatars = json_set(avatars, '$."' || ? || '"', ?) WHERE code = ?`)
            .bind(String(num), b.av, code).run();
          return json({ ok: true, num, av: b.av });
        }

        // 선생님 예시 (학급마다 1개, 번호 0)
        if (parts[3] === 'example' && (method === 'PUT' || method === 'DELETE')) {
          if (!row) return notFound();
          if (!(await isTeacher(env, req, row))) return err('선생님 비밀번호가 필요해요.', 401);
          const { results: old } = await env.DB.prepare('SELECT id FROM posts WHERE code = ? AND num = 0').bind(code).all();
          const b = method === 'PUT' ? await req.json() : null;
          let made = null;
          if (b) made = await savePost(env, { code, num: 0, name: '선생님', url: b.url, note: b.note, img: b.img, thumb: b.thumb, imgOptional: row.mode !== 'self' });
          if (old.length) {
            await env.DB.batch(old.flatMap((o) => [
              env.DB.prepare('DELETE FROM posts WHERE id = ?').bind(o.id),
              env.DB.prepare('DELETE FROM images WHERE id = ?').bind(o.id),
            ]));
          }
          return json(made || { ok: true });
        }

        // 만족도 조사
        if (parts[3] === 'survey' && method === 'GET') {
          const qr = url.searchParams.get('role');
          const role = qr === 'parent' ? 'parent' : qr === 'teacher' ? 'teacher' : 'student';
          const num = role === 'teacher' ? 0 : parseInt(url.searchParams.get('num') || '0', 10);
          const r = await env.DB.prepare('SELECT id FROM surveys WHERE id = ?').bind(`${code}:${role}:${num}`).first();
          return json({ done: !!r });
        }
        if (parts[3] === 'survey' && method === 'POST') {
          if (!row) return notFound();
          const b = await req.json();
          const role = b.role === 'parent' ? 'parent' : b.role === 'teacher' ? 'teacher' : 'student';
          let num, st;
          if (role === 'teacher') {
            // 선생님 설문: 학급 선플이 10개 이상일 때, 선생님 비밀번호가 맞아야 해요
            if (!(await isTeacher(env, req, row))) return err('선생님 비밀번호가 필요해요.', 401);
            const cnt = await env.DB.prepare('SELECT COUNT(*) AS n FROM posts WHERE code = ? AND num > 0').bind(code).first();
            if ((cnt && cnt.n) < 10) return err('학급 선플이 10개 이상 모이면 참여할 수 있어요.');
            num = 0; st = { name: '담임 선생님' };
          } else {
            num = parseInt(b.num, 10);
            st = JSON.parse(row.roster).find((s) => s.num === num);
            if (!st) return err('명단에 없는 번호예요.');
          }
          const answers = (Array.isArray(b.answers) ? b.answers : []).map((v) => Math.max(1, Math.min(5, parseInt(v, 10) || 0)));
          if (answers.length < 1 || answers.length > 10) return err('답을 모두 골라 주세요.');
          await env.DB.prepare('INSERT OR REPLACE INTO surveys (id, code, role, num, name, answers, comment, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .bind(`${code}:${role}:${num}`, code, role, num, st.name, JSON.stringify(answers), String(b.comment || '').trim().slice(0, 300), Date.now()).run();
          return json({ ok: true });
        }
        if (parts[3] === 'surveys' && method === 'GET') {
          if (!row) return notFound();
          if (!(await isTeacher(env, req, row))) return err('선생님 비밀번호가 필요해요.', 401);
          const { results } = await env.DB.prepare('SELECT role, num, name, answers, comment, created FROM surveys WHERE code = ? ORDER BY role, num').bind(code).all();
          return json(results.map((r) => ({ ...r, answers: JSON.parse(r.answers) })));
        }

        if (parts[3] === 'posts') {
          // 목록 (선생님 예시 포함)
          if (parts.length === 4 && method === 'GET') {
            const num = url.searchParams.get('num');
            const q = num
              ? env.DB.prepare('SELECT * FROM posts WHERE code = ? AND num = ? ORDER BY created DESC').bind(code, parseInt(num, 10))
              : env.DB.prepare('SELECT * FROM posts WHERE code = ? ORDER BY created DESC LIMIT 500').bind(code);
            const { results } = await q.all();
            return json(results);
          }
          // 학생이 올리기
          if (parts.length === 4 && method === 'POST') {
            if (!row) return notFound();
            const b = await req.json();
            const num = parseInt(b.num, 10);
            const st = JSON.parse(row.roster).find((s) => s.num === num);
            if (!st) return err('명단에 없는 번호예요.');
            const par = row.mode !== 'self';
            return json(await savePost(env, { code, num, name: st.name, url: b.url, note: b.note, img: b.img, thumb: b.thumb, imgOptional: par, noteRequired: par }));
          }
          // 고치기 (본인 또는 선생님 — 선생님은 언제든 모든 글)
          if (parts.length === 5 && method === 'PUT') {
            if (!row) return notFound();
            const id = parts[4];
            const post = await env.DB.prepare('SELECT * FROM posts WHERE id = ? AND code = ?').bind(id, code).first();
            if (!post) return err('글을 찾을 수 없어요.', 404);
            const b = await req.json();
            const teacher = await isTeacher(env, req, row);
            if (!teacher && (post.num === 0 || post.num !== parseInt(b.num, 10))) return err('내 글만 고칠 수 있어요.', 403);
            const note = String(b.note ?? post.note).trim().slice(0, 5000);
            if (!teacher && row.mode !== 'self' && note.length < 10) return err('내가 쓴 선플을 10자 이상 써 주세요.');
            let { url, vid, title } = post;
            const nu = String(b.url ?? '').trim();
            if (nu && nu !== post.url) {
              const L = resolveLink(nu);
              if (!L) return err('링크 주소가 올바르지 않아요.');
              url = L.link; vid = L.vid; title = vid ? await ytTitle(vid) : '';
            }
            const posted = (note !== post.note || url !== post.url) ? 0 : post.posted;
            const edited = Date.now();
            await env.DB.prepare('UPDATE posts SET note = ?, url = ?, vid = ?, title = ?, posted = ?, edited = ? WHERE id = ?')
              .bind(note, url, vid, title, posted, edited, id).run();
            return json({ ...post, note, url, vid, title, posted, edited });
          }
          // 지우기 (본인 또는 선생님)
          if (parts.length === 5 && method === 'DELETE') {
            const id = parts[4];
            const post = await env.DB.prepare('SELECT num FROM posts WHERE id = ? AND code = ?').bind(id, code).first();
            if (!post) return err('글을 찾을 수 없어요.', 404);
            const num = parseInt(url.searchParams.get('num') || '-1', 10);
            if (!(await isTeacher(env, req, row)) && (post.num === 0 || post.num !== num)) return err('내 글만 지울 수 있어요.', 403);
            await env.DB.batch([
              env.DB.prepare('DELETE FROM posts WHERE id = ?').bind(id),
              env.DB.prepare('DELETE FROM images WHERE id = ?').bind(id),
            ]);
            return json({ ok: true });
          }
        }
      }
      return err('없는 주소예요.', 404);
    } catch (e) {
      return err(e && e.message ? e.message : '서버 오류', e instanceof SyntaxError ? 400 : 500);
    }
  },
};
