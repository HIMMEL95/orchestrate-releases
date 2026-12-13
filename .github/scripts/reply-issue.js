// 개발 저장소(Orchestrate_V2)에서 「완료」로 닫힌 복사 이슈(from-releases)를 찾아, 공개 저장소의 원본 이슈에 답하고 닫는다.
// 새 토큰 없이 돈다: V2 읽기 · 라벨은 기존 V2_ISSUES_TOKEN(Orchestrate_V2 Issues 읽기/쓰기), 원본 댓글 · 닫기는 이 저장소 GITHUB_TOKEN.
// 워크플로(reply-issues.yml)가 1시간마다 · 손으로 부른다. 시험은 reply-issue.test.js(node 로 직접).
//
// 공개로 나가는 글은 둘뿐이다 — 정해진 문구, 그리고 V2 이슈에서 저장소 사람(OWNER · MEMBER · COLLABORATOR)이 `/reply` 로
// 시작해 쓴 댓글의 나머지. 그 밖의 V2 댓글 · 본문(원인 · 코드 경로 등 비공개 내용)은 절대 옮기지 않는다.

const TARGET = { owner: "HIMMEL95", repo: "Orchestrate_V2" };
const LABEL = "from-releases";
const DONE_LABEL = "replied-to-source";
const LOOKBACK_DAYS = 30;
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const MAX_REPLY = 8000;
/** 원본 댓글에 숨겨 두는 표식 — 같은 원본에 두 번 답하지 않게(라벨 붙이기가 실패해도). 비공개 번호는 넣지 않는다. */
const REPLY_MARK = "<!-- orchestrate-reply -->";
const FIXED = "수정이 반영됐습니다. 다음 업데이트에 포함됩니다. 알려 주셔서 감사합니다.";

/** 복사 이슈 본문의 `mirror-of:owner/repo#N` → 원본 번호. 이 저장소 것이 아니면 null. */
function sourceNumber(body, src) {
  const m = String(body ?? "").match(/mirror-of:([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)#(\d+)/);
  if (!m || m[1] !== src.owner || m[2] !== src.repo) return null;
  const n = Number(m[3]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** 저장소 사람이 `/reply` 로 시작해 쓴 댓글만 — 그 뒤 글자를 그대로(앞뒤 공백 정리). 빈 것은 버린다. */
function replyTexts(comments) {
  return (comments ?? [])
    .filter((c) => TRUSTED.has(String(c.author_association ?? "")))
    .map((c) => String(c.body ?? "").replace(/\r\n?/g, "\n"))
    .filter((b) => /^\/reply(\s|$)/.test(b))
    .map((b) => b.replace(/^\/reply\s*/, "").trim())
    .filter((t) => t !== "")
    .map((t) => (t.length > MAX_REPLY ? `${t.slice(0, MAX_REPLY)}…` : t));
}

function replyBody(texts) {
  return [FIXED, ...texts, REPLY_MARK].join("\n\n");
}

/**
 * @param {{ github: any, context: any, core: any, getOctokit: (token: string) => any, env?: Record<string, string | undefined>, now?: Date }} a
 * @returns {Promise<{ replied: number[], skipped: string | null }>}
 */
async function run({ github, context, core, getOctokit, env = process.env, now = new Date() }) {
  const src = context.repo;
  const token = env.V2_ISSUES_TOKEN;
  if (!token) { core.setFailed("시크릿 V2_ISSUES_TOKEN 이 없습니다"); return { replied: [], skipped: "no-token" }; }
  const v2 = getOctokit(token);
  const since = new Date(now.getTime() - LOOKBACK_DAYS * 86_400_000).toISOString();

  const list = await v2.paginate(v2.rest.issues.listForRepo, { ...TARGET, labels: LABEL, state: "closed", since, per_page: 100 });
  const todo = list.filter((i) => !i.pull_request && i.state_reason === "completed"
    && !(i.labels ?? []).some((l) => (typeof l === "string" ? l : l.name) === DONE_LABEL));
  if (todo.length === 0) { core.info("답할 이슈 없음"); return { replied: [], skipped: null }; }

  // 완료 표시 라벨 — 없으면 만든다(실패해도 원본 댓글의 숨은 표식이 두 번 답하기를 막는다).
  try { await v2.rest.issues.getLabel({ ...TARGET, name: DONE_LABEL }); }
  catch (e) {
    if (e?.status === 404) {
      await v2.rest.issues.createLabel({ ...TARGET, name: DONE_LABEL, color: "c2e0c6", description: "공개 저장소 원본 이슈에 답하고 닫음(reply-issues)" })
        .catch((x) => core.warning(`라벨 만들기 실패: ${x?.message ?? x}`));
    }
  }

  const replied = [];
  for (const i of todo) {
    const n = sourceNumber(i.body, src);
    if (n === null) { core.warning(`V2#${i.number}: 원본 표식이 없습니다 — 건너뜀`); continue; }
    try {
      const orig = (await github.rest.issues.get({ ...src, issue_number: n })).data;
      const already = (await github.paginate(github.rest.issues.listComments, { ...src, issue_number: n, per_page: 100 }))
        .some((c) => String(c.body ?? "").includes(REPLY_MARK));
      // 원본이 이미 닫혔으면(사람이 직접 답했다) 댓글 없이 표시만 한다.
      if (!already && orig.state === "open") {
        const texts = replyTexts(await v2.paginate(v2.rest.issues.listComments, { ...TARGET, issue_number: i.number, per_page: 100 }));
        await github.rest.issues.createComment({ ...src, issue_number: n, body: replyBody(texts) });
        await github.rest.issues.update({ ...src, issue_number: n, state: "closed", state_reason: "completed" });
        replied.push(n);
        core.info(`답함: ${src.repo}#${n} (V2#${i.number})`);
      }
      await v2.rest.issues.addLabels({ ...TARGET, issue_number: i.number, labels: [DONE_LABEL] });
    } catch (e) {
      core.warning(`V2#${i.number} → #${n} 실패: ${e?.message ?? e}`);
    }
  }
  return { replied, skipped: null };
}

module.exports = run;
module.exports.sourceNumber = sourceNumber;
module.exports.replyTexts = replyTexts;
module.exports.replyBody = replyBody;
module.exports.FIXED = FIXED;
module.exports.REPLY_MARK = REPLY_MARK;
