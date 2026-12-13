// 실행: node --test .github/scripts/reply-issue.test.js — 가짜 GitHub 객체로 돌린다(네트워크 없음).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const run = require("./reply-issue.js");

const SRC = { owner: "HIMMEL95", repo: "orchestrate-releases" };
const mirror = (v2n, srcN, over = {}) => ({ number: v2n, state: "closed", state_reason: "completed", labels: [{ name: "from-releases" }],
  body: `> 경고\n\n본문\n\n<!-- mirror-of:HIMMEL95/orchestrate-releases#${srcN} -->`, ...over });

function fakes({ v2Issues = [], v2Comments = {}, origState = {}, origComments = {}, label = true, token = "tok" } = {}) {
  const log = { comments: [], updates: [], addLabels: [], createLabel: [], failed: [], warnings: [], listArgs: null };
  const core = { info() {}, warning: (m) => log.warnings.push(m), setFailed: (m) => log.failed.push(m) };
  const paginate = async (fn, args) => (await fn(args)).data;
  const github = { paginate, rest: { issues: {
    get: async ({ issue_number }) => ({ data: { number: issue_number, state: origState[issue_number] ?? "open" } }),
    listComments: async ({ issue_number }) => ({ data: origComments[issue_number] ?? [] }),
    createComment: async (a) => { log.comments.push(a); return { data: {} }; },
    update: async (a) => { log.updates.push(a); return { data: {} }; },
  } } };
  const v2 = { paginate, rest: { issues: {
    listForRepo: async (a) => { log.listArgs = a; return { data: v2Issues }; },
    listComments: async ({ issue_number }) => ({ data: v2Comments[issue_number] ?? [] }),
    getLabel: async () => { if (!label) { const e = new Error("nf"); e.status = 404; throw e; } return { data: {} }; },
    createLabel: async (a) => { log.createLabel.push(a); return { data: {} }; },
    addLabels: async (a) => { log.addLabels.push(a); return { data: {} }; },
  } } };
  const context = { repo: SRC, eventName: "schedule", payload: {} };
  return { log, args: { github, context, core, getOctokit: () => v2, env: { V2_ISSUES_TOKEN: token }, now: new Date("2026-12-13T00:00:00Z") } };
}

test("완료로 닫힌 복사 이슈 → 원본에 정해진 문구 + /reply 댓글만, 원본 닫기, V2 에 완료 라벨", async () => {
  const { log, args } = fakes({
    label: false,
    v2Issues: [mirror(600, 8)],
    v2Comments: { 600: [
      { author_association: "OWNER", body: "원인: src/secret-path.ts 의 경로 판정 — 내부 메모" },
      { author_association: "OWNER", body: "/reply 0.4.15 부터 다크 테마에서도 보입니다." },
      { author_association: "NONE", body: "/reply 외부인이 쓴 글은 나가면 안 된다" },
      { author_association: "MEMBER", body: "/reply" },
    ] },
  });
  const r = await run(args);
  assert.deepEqual(r, { replied: [8], skipped: null });
  assert.equal(log.listArgs.labels, "from-releases");
  assert.equal(log.listArgs.state, "closed");
  assert.equal(log.listArgs.since, "2026-11-13T00:00:00.000Z", "30일 이내만");
  const c = log.comments[0];
  assert.equal(c.repo, "orchestrate-releases"); assert.equal(c.issue_number, 8);
  assert.match(c.body, new RegExp(`^${run.FIXED}`));
  assert.match(c.body, /0\.4\.15 부터 다크 테마에서도 보입니다\./);
  assert.doesNotMatch(c.body, /secret-path|내부 메모/, "/reply 가 아닌 V2 댓글은 나가지 않는다");
  assert.doesNotMatch(c.body, /외부인/, "저장소 사람이 아닌 /reply 는 나가지 않는다");
  assert.doesNotMatch(c.body, /Orchestrate_V2|#600/, "비공개 저장소 이름 · 번호를 적지 않는다");
  assert.ok(c.body.includes(run.REPLY_MARK));
  assert.deepEqual(log.updates, [{ ...SRC, issue_number: 8, state: "closed", state_reason: "completed" }]);
  assert.deepEqual(log.addLabels, [{ owner: "HIMMEL95", repo: "Orchestrate_V2", issue_number: 600, labels: ["replied-to-source"] }]);
  assert.equal(log.createLabel.length, 1, "완료 라벨이 없으면 만든다");
});

test("건너뜀 — 완료 아님(not_planned) · 이미 라벨 · 표식 없음 · 남의 저장소 표식", async () => {
  const { log, args } = fakes({ v2Issues: [
    mirror(601, 9, { state_reason: "not_planned" }),
    mirror(602, 10, { labels: [{ name: "from-releases" }, { name: "replied-to-source" }] }),
    mirror(603, 11, { body: "표식 없음" }),
    mirror(604, 12, { body: "<!-- mirror-of:someone/else#12 -->" }),
  ] });
  const r = await run(args);
  assert.deepEqual(r.replied, []);
  assert.equal(log.comments.length, 0);
  assert.equal(log.updates.length, 0);
  assert.equal(log.warnings.length, 2, "표식 문제 두 건은 경고");
});

test("원본이 이미 닫혔거나 이미 답했으면 댓글 없이 V2 에 라벨만(두 번 답하지 않는다)", async () => {
  const { log, args } = fakes({
    v2Issues: [mirror(605, 13), mirror(606, 14)],
    origState: { 13: "closed" },
    origComments: { 14: [{ body: `수정이 반영됐습니다.\n\n${run.REPLY_MARK}` }] },
  });
  const r = await run(args);
  assert.deepEqual(r.replied, []);
  assert.equal(log.comments.length, 0);
  assert.deepEqual(log.addLabels.map((a) => a.issue_number), [605, 606]);
});

test("토큰 없으면 실패로 멈춘다", async () => {
  const { log, args } = fakes({ token: "" });
  const r = await run(args);
  assert.equal(r.skipped, "no-token");
  assert.match(log.failed[0], /V2_ISSUES_TOKEN/);
});

test("sourceNumber · replyTexts", () => {
  assert.equal(run.sourceNumber("x <!-- mirror-of:HIMMEL95/orchestrate-releases#21 --> y", SRC), 21);
  assert.equal(run.sourceNumber("mirror-of:HIMMEL95/orchestrate-releases#0", SRC), null);
  assert.deepEqual(run.replyTexts([{ author_association: "COLLABORATOR", body: "/reply\r\n둘째 줄\r\n셋째" }]), ["둘째 줄\n셋째"]);
  assert.deepEqual(run.replyTexts([{ author_association: "OWNER", body: "/replyX 아님" }]), []);
});
