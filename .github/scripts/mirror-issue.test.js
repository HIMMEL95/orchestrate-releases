// 실행: node --test .github/scripts/mirror-issue.test.js — 가짜 GitHub 객체로 돌린다(네트워크 없음).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const run = require("./mirror-issue.js");

const SRC = { owner: "HIMMEL95", repo: "orchestrate-releases" };
const ISSUE = { number: 8, title: "테마 추가 요청 @someone", body: "본문 `$(rm -rf /)` ${{ secrets.X }} @octocat 를 불러 주세요",
  html_url: "https://github.com/HIMMEL95/orchestrate-releases/issues/8", user: { login: "outsider" }, created_at: "2026-12-09T00:00:00Z" };

function fakes({ found = 0, label = true, eventName = "issues", inputs, issue = ISSUE } = {}) {
  const log = { created: [], comments: [], labels: [], failed: [], tokens: [] };
  const core = { info() {}, warning() {}, setFailed: (m) => log.failed.push(m) };
  const github = { rest: { issues: {
    get: async ({ issue_number }) => ({ data: { ...issue, number: issue_number } }),
    createComment: async (a) => { log.comments.push(a); return { data: {} }; },
  } } };
  const v2 = { rest: {
    search: { issuesAndPullRequests: async ({ q }) => { log.q = q; return { data: { total_count: found, items: found ? [{ html_url: "x" }] : [] } }; } },
    issues: {
      getLabel: async () => { if (!label) { const e = new Error("nf"); e.status = 404; throw e; } return { data: {} }; },
      createLabel: async (a) => { log.labels.push(a); return { data: {} }; },
      create: async (a) => { log.created.push(a); return { data: { number: 600 } }; },
    },
  } };
  const context = { repo: SRC, eventName, payload: eventName === "issues" ? { issue } : { inputs } };
  const getOctokit = (t) => { log.tokens.push(t); return v2; };
  return { log, args: { github, context, core, getOctokit, env: { V2_ISSUES_TOKEN: "tok" } } };
}

test("새 이슈 → Orchestrate_V2 에 경고 머리 · 원본 링크 · 표식과 함께 복사, 원본엔 접수 댓글(비공개 번호 없음)", async () => {
  const { log, args } = fakes({ label: false });
  const r = await run(args);
  assert.deepEqual(r, { created: 600, skipped: null });
  const c = log.created[0];
  assert.equal(c.owner, "HIMMEL95"); assert.equal(c.repo, "Orchestrate_V2");
  assert.match(c.title, /^\[외부 · outsider\] 테마 추가 요청 @​someone$/, "제목에 작성자");
  assert.match(c.body, /작성자: \*\*outsider\*\* \(https:\/\/github\.com\/outsider\)/, "본문에 작성자");
  assert.match(c.body, /신뢰하지 않는 입력/);
  assert.match(c.body, /issues\/8/);
  assert.match(c.body, /<!-- mirror-of:HIMMEL95\/orchestrate-releases#8 -->/);
  assert.ok(c.body.includes("`$(rm -rf /)` ${{ secrets.X }}"), "본문은 데이터 그대로(실행 안 함)");
  assert.ok(!/@octocat/.test(c.body), "멘션은 끊는다");
  assert.deepEqual(c.labels, ["from-releases"]);
  assert.equal(log.labels.length, 1, "라벨이 없으면 만든다");
  assert.equal(log.comments.length, 1);
  assert.doesNotMatch(log.comments[0].body, /Orchestrate_V2|600/);
  assert.deepEqual(log.tokens, ["tok"]);
});

test("이미 복사했으면 건너뛴다", async () => {
  const { log, args } = fakes({ found: 1 });
  assert.deepEqual(await run(args), { created: null, skipped: "already" });
  assert.equal(log.created.length, 0);
  assert.match(log.q, /mirror-of:HIMMEL95\/orchestrate-releases#8/);
});

test("수동 실행(옛 이슈) — 번호로 읽어 복사, 접수 댓글 없음 · 잘못된 번호 거부", async () => {
  const ok = fakes({ eventName: "workflow_dispatch", inputs: { number: "5" } });
  assert.equal((await run(ok.args)).created, 600);
  assert.equal(ok.log.comments.length, 0);
  const bad = fakes({ eventName: "workflow_dispatch", inputs: { number: "5; rm" } });
  assert.equal((await run(bad.args)).skipped, "bad-input");
  assert.equal(bad.log.created.length, 0);
});

test("토큰 없음 · PR 은 복사하지 않는다", async () => {
  const a = fakes(); a.args.env = {};
  assert.equal((await run(a.args)).skipped, "no-token");
  assert.match(a.log.failed[0], /V2_ISSUES_TOKEN/);
  const b = fakes({ issue: { ...ISSUE, pull_request: {} } });
  assert.equal((await run(b.args)).skipped, "pull-request");
});

test("긴 본문 · 빈 제목", () => {
  const t = run.mirrorTitle({ title: "\n" });
  assert.equal(t, "[외부 · 알 수 없음] (제목 없음)");
  const b = run.mirrorBody(SRC, { ...ISSUE, body: "x".repeat(70000) });
  assert.ok(b.length < 61000 && /잘랐습니다/.test(b));
});
