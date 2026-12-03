-- 선플 달기 운동 데이터베이스 (Cloudflare D1)
CREATE TABLE IF NOT EXISTS classes (
  code    TEXT PRIMARY KEY,
  name    TEXT NOT NULL,
  goal    INTEGER NOT NULL DEFAULT 100,
  roster  TEXT NOT NULL DEFAULT '[]',
  avatars TEXT NOT NULL DEFAULT '{}',
  pin     TEXT NOT NULL DEFAULT '',
  guide   TEXT NOT NULL DEFAULT '',
  mode    TEXT NOT NULL DEFAULT 'parent',
  school  TEXT NOT NULL DEFAULT '',        -- 나이스 학교 이름
  school_code TEXT NOT NULL DEFAULT '',    -- 나이스 학교 코드
  office  TEXT NOT NULL DEFAULT '',        -- 시·도 교육청  -- parent: 부모님이 대신 댓글 / self: 학생이 직접
  updated INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS posts (
  id       TEXT PRIMARY KEY,
  code     TEXT NOT NULL,
  num      INTEGER NOT NULL,
  name     TEXT NOT NULL,
  url      TEXT NOT NULL,
  vid      TEXT NOT NULL,
  title    TEXT NOT NULL DEFAULT '',
  note     TEXT NOT NULL DEFAULT '',
  hearts   INTEGER NOT NULL DEFAULT 0,
  fam      INTEGER NOT NULL DEFAULT 0,
  posted   INTEGER NOT NULL DEFAULT 0,   -- 부모님이 유튜브에 단 시각
  img      INTEGER NOT NULL DEFAULT 1,   -- 캡처 사진 있음
  edited   INTEGER NOT NULL DEFAULT 0,   -- 마지막으로 고친 시각
  created  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_posts_code ON posts(code, created);

CREATE TABLE IF NOT EXISTS images (
  id     TEXT PRIMARY KEY,
  full   TEXT NOT NULL,
  thumb  TEXT NOT NULL
);

-- 학급은 사이트의 [선생님 관리실 → 새 학급 만들기]에서 만듭니다.

CREATE TABLE IF NOT EXISTS surveys (
  id       TEXT PRIMARY KEY,          -- 학급코드:역할:번호 (1인 1응답, 다시 내면 바뀜)
  code     TEXT NOT NULL,
  role     TEXT NOT NULL,             -- student / parent
  num      INTEGER NOT NULL,
  name     TEXT NOT NULL DEFAULT '',
  answers  TEXT NOT NULL,             -- [1~5, ...]
  comment  TEXT NOT NULL DEFAULT '',
  created  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_surveys_code ON surveys(code, role);

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
