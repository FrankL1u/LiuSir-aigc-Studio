"use strict";
/*
 * Short-drama creator desk.
 *
 * The server parses every document (GET /api/series, /api/episode,
 * /api/search); this file only lays the structures out. Markdown is the one
 * source of truth: structured views are read-only, 编辑原文 opens the raw
 * Markdown, and a save goes through PUT /api/file with the version it was
 * opened at. Nothing here generates, renders or submits production; actions
 * become a sentence copied for the assistant.
 *
 * Every piece of project text is escaped before it reaches innerHTML, and
 * geometry is applied through the CSSOM (data-css), so the page runs under a
 * Content-Security-Policy without inline styles.
 */

const hasDocument = typeof document !== "undefined";
const $ = (selector, root) => (typeof document !== "undefined" ? (root || document).querySelector(selector) : null);
const $$ = (selector, root) => (typeof document !== "undefined" ? Array.from((root || document).querySelectorAll(selector)) : []);
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const local = {
  get(key, fallback) { try { const value = localStorage.getItem(`desk.${key}`); return value == null ? fallback : JSON.parse(value); } catch (_error) { return fallback; } },
  set(key, value) { try { localStorage.setItem(`desk.${key}`, JSON.stringify(value)); } catch (_error) { /* private window */ } },
};

/* ================================================================ vocabulary */

const ROOT_ROLES = {
  inputs: "sources", "输入": "sources",
  development: "project", "项目开发": "project",
  bible: "bible", "设定集": "bible",
  episodes: "episodes", "剧集": "episodes",
};

const HIDDEN_ROOTS = new Set([
  ".short-drama", "creator-decisions", "创作者决策", "reviews", "审查",
  "delivery", "交付", "transactions", "事务",
]);

const HIDDEN_FILES = new Set([
  "short-drama.json", "manifest.json", "coverage.json", "delivery-containers.jsonl",
  "screenplay-index.jsonl",
]);

// Reading order inside one group of files: what the creator wrote, then what was built from it.
const SECTION_ORDER = ["story", "project", "sources", "analysis", "cast", "visual", "storyboard", "prompts", "production", "review", "other"];

const CONTENT_META = {
  sources: { label: "原始资料" },
  analysis: { label: "原著分析" },
  project: { label: "项目设定" },
  cast: { label: "资产设定" },
  story: { label: "故事与剧本" },
  prompts: { label: "生成文案" },
  visual: { label: "画面设计" },
  storyboard: { label: "分镜画面" },
  production: { label: "制作成果" },
  review: { label: "审查意见" },
  decisions: { label: "创作者决策" },
  delivery: { label: "交付" },
  other: { label: "其他内容" },
};

// Which stage owns a file travels with /api/status. Path rules stay in charge;
// this map only places what they do not recognise.
const OWNER_SECTIONS = {
  "short-drama": "project",
  "short-drama-novel-analyze": "analysis",
  "short-drama-develop": "project",
  "short-drama-write": "story",
  "short-drama-assets": "cast",
  "short-drama-image-prompts": "prompts",
  "short-drama-storyboard": "storyboard",
  "short-drama-video-prompts": "prompts",
  "short-drama-produce": "production",
  "short-drama-edit": "production",
  "liusir-video-production": "production",
  "liusir-film-review": "review",
  "short-drama-breakdown": "project",
};

// Mirrors project_tool.py's EPISODE_ID_RE.
const EPISODE_ID = /^EP(?:[0-9]{3}|[1-9][0-9]{3,})$/;

// The eight things an episode can have, in the order the work runs.
const STAGES = [
  { key: "script", label: "剧本", doc: "剧本.md", name: "剧本" },
  { key: "settings", label: "设定", doc: "视觉设定.md", name: "视觉设定" },
  { key: "board", label: "分镜", doc: "分镜.md", name: "分镜" },
  { key: "imgp", label: "图片词", doc: "图片提示词.md", name: "图片提示词" },
  { key: "vidp", label: "视频词", doc: "视频提示词.md", name: "视频提示词" },
  { key: "cut", label: "剪辑", doc: "剪辑单.md", name: "剪辑单" },
  { key: "film", label: "成片", doc: "", name: "成片" },
  { key: "review", label: "审查", doc: "", name: "审查意见" },
];
const DOCUMENT_STAGES = STAGES.slice(0, 5);

// The episode workspace's views, in the stage bar's order.
const VIEWS = [
  { key: "", label: "概况" }, { key: "script", label: "剧本" }, { key: "settings", label: "设定" },
  { key: "board", label: "分镜" }, { key: "prompts", label: "提示词" }, { key: "film", label: "成片" },
  { key: "review", label: "审查" },
];
const STUDIO_VIEWS = {
  script: ["剧本与导演", "剧本构思、正式剧本、导演方案及项目开发记录"],
  board: ["分镜", "文字分镜、按场故事板、单镜参考图和分组提示词"],
  style: ["视觉风格", "全片视觉风格、样张与生成原词"],
  settings: ["资产设定", "各类资产、版本、素材与使用镜头"],
  film: ["剪辑与成片", "视频片段、声音素材、剪辑单、成片和交付文件"],
};
const VIEW_DOCS = { script: "剧本.md", settings: "视觉设定.md", board: "分镜.md", film: "剪辑单.md", review: "review" };

// Ordered far to close. 中近景 is its own rung; the rhythm profile's 近景类
// is 近景、特写、大特写、细节 (the server marks each shot's `close`).
const SCALE_RUNG = { "远景": 1, "全景": 1, "中景": 2, "中近景": 3, "近景": 4, "特写": 5, "细节": 5, "大特写": 6 };

const SEVERITY_LABEL = { must: "必须改", should: "建议改", could: "可以更好" };

const COPYABLE_PROMPT_HEADINGS = new Set(["可复制提示词", "首帧提示词", "尾帧提示词"]);
const IMAGE_SUFFIXES = new Set(["png", "jpg", "jpeg", "webp", "gif"]);
const VIDEO_SUFFIXES = new Set(["mp4", "webm", "mov"]);
const AUDIO_SUFFIXES = new Set(["wav", "mp3", "m4a", "aac", "flac", "opus"]);

const INTERNAL_KEY_PARTS = [
  "hash", "sha", "path", "ref", "src", "sources", "owner", "schema", "artifact",
  "authority", "lifecycle", "manifest", "checksum", "evidence", "transaction",
  "snapshot", "candidate", "reviewer", "verdict",
];
const INTERNAL_INLINE_VALUE_PATTERNS = [
  /\b[a-f0-9]{20,128}\b/gi,
  /\bshort-drama-[a-z0-9-]+\b/gi,
  /\b(?:[a-z][a-z0-9+.-]*:\/\/|file:)[^\s，。；、）》\]]*/gi,
  /(?:\.short-drama|剧集|设定集|项目开发|输入|创作者决策|审查|交付|事务|episodes|bible|development|inputs|creator-decisions|reviews|delivery|transactions)[\\/][^\s，。；、）》\]]*/gi,
  /(?:^|[\s(（])(?:[/\\~]|\.\.?[/\\]|[a-z]:[/\\])[^\s，。；、）》\]]*/gi,
];
const INTERNAL_WHOLE_VALUE_PATTERNS = [
  /^(?:[^\\/]+[\\/])+(?:[^\\/]+\.(?:md|txt|jsonl?|ya?ml|mp4|mov|webm|png|jpe?g|webp))$/i,
  /^(?:[^\s\\/]+\\){2,}[^\s\\/]+$/,
];
const INTERNAL_VALUE_TOKENS = new Set([
  "absent", "in_progress", "materialized", "not_run", "pass_with_warnings",
  "not_requested", "provisional", "approve_with_notes", "not_evaluated",
  "delivered", "blocked", "candidate", "artifact", "snapshot", "transaction",
  "accepted", "rejected", "reject", "approve", "ready", "pending", "revise", "stale",
  "failed", "fail", "pass",
]);
const INTERNAL_EXACT_KEYS = new Set([
  "build_state", "validation_state", "creator_acceptance", "independent_review",
  "delivery_gate", "active_transaction", "last_action", "project_root", "project_id",
]);

const FILE_LABELS = {
  "readme.md": "项目说明", "creative-brief.md": "创作简报", "story-engine.md": "核心设定",
  "director-brief.md": "导演阐述", "adaptation-map.jsonl": "改编要点", "series-arc.json": "全剧走向",
  "episode-map.jsonl": "分集安排", "characters.jsonl": "人物设定", "looks.jsonl": "造型设定",
  "locations.jsonl": "场景设定", "location-views.jsonl": "场景视角", "props.jsonl": "关键道具",
  "prop-states.jsonl": "道具变化", "episode-card.json": "本集提要", "beats.jsonl": "剧情节拍",
  "screenplay.md": "剧本", "剧本.md": "剧本", "视觉设定.md": "视觉设定", "分镜.md": "分镜",
  "图片提示词.md": "图片提示词", "视频提示词.md": "视频提示词", "剪辑单.md": "剪辑单",
  "screenplay-index.jsonl": "场次索引", "voice-record-sheet.jsonl": "配音稿",
  "occurrences.jsonl": "出场安排", "decisions.jsonl": "画面选择", "continuity.jsonl": "连续性",
  "image-prompt-specs.jsonl": "图片生成方案", "image-prompts.md": "图片生成文案",
  "shots.jsonl": "镜头表", "keyframes.jsonl": "关键帧", "keyframe-prompts.md": "关键帧生成文案",
  "motion-specs.jsonl": "镜头运动", "video-prompts.md": "视频生成文案",
};

// The server speaks a fixed English protocol; each known message becomes a
// sentence that also says what to do next.
const FAILURE_COPY = {
  "file changed since it was opened": "这份内容在别处已经更新，请重新打开后再修改。",
  "text file cannot be opened safely": "这份内容暂时无法打开，请刷新后重试。",
  "text file cannot be replaced safely": "这份内容暂时无法保存，请刷新后重试。",
  "file is locked or not writable": "这份文件被其他程序占用或不可写；关掉正在用它的程序，或检查文件权限。",
  "file is protected and read-only": "这份文件受保护，只能阅读。",
  "media file cannot be opened safely": "这段画面暂时无法打开，请刷新后重试。",
  "file type is not editable text": "这种内容不能在创作台里直接修改。",
  "content exceeds file limit": "内容太长，无法保存。",
  "file exceeds preview limit": "内容太长，无法在这里展示。",
  "media exceeds preview limit": "这段画面太大，无法在这里预览。",
  "path is not a file": "找不到这份内容，可能已被移动。",
  "media path is not a file": "找不到这段画面，可能已被移动。",
  "project not found": "找不到这个项目。",
  "episode not found": "找不到这一集，可能已被移动或改名。",
  "unknown episode": "集号写法不对，应当像 EP001 这样。",
  "search query is too long": "搜索词太长，请缩短一些。",
  "project path changed during the save": "项目位置在保存过程中发生变化，请重新打开。",
  "unsupported preview media": "这种画面格式无法在这里预览。",
  "request body is too large": "内容太长，无法提交。",
  "internal dashboard error": "创作台遇到问题，请刷新后重试。",
  "invalid dashboard response": "创作台收到无效数据，请刷新后重试。",
};

/* ================================================================ pure helpers */

function friendlyFailure(message) {
  return FAILURE_COPY[String(message || "").trim()] || String(message || "");
}

function creatorTitle(title) {
  return typeof title === "string" && title.trim() ? title.trim() : "未命名短剧";
}

function pathSegments(path) {
  return String(path || "").split("/").filter(Boolean);
}

function ownerSection(path, ownership) {
  const owner = ownership?.[path];
  return owner ? OWNER_SECTIONS[owner] || null : null;
}

function studioProject() {
  return S.projects.find(project => project.id === S.project)?.kind === "studio";
}

function studioSection(path) {
  const [root, ...parts] = pathSegments(path);
  if (root === "输入") return "sources";
  if (root === "审查") return "review";
  if (root === "交付") return "delivery";
  if (root === "创作者决策") return "decisions";
  if (root === "设定集") return parts.length > 1 && !["风格样张", "视觉风格样张"].includes(parts[0]) ? "cast" : "visual";
  if (root !== "影片") return "project";
  if (EPISODE_ID.test(parts[0])) parts.shift();
  const [area, group] = parts;
  if (area === "制作成果") return ["故事板", "分镜参考图"].includes(group) ? "storyboard" : "production";
  if (["分镜.md", "分场依据", "制作计划.json"].includes(area)) return "storyboard";
  if (area === "生成分组表.md" || area?.includes("提示词")) return "prompts";
  if (area === "剪辑单.md" || area === "制作工程") return "production";
  return ["剧本.md", "导演方案.md", "剧本构思.md"].includes(area) ? "story" : "other";
}

function creatorSection(path, ownership = null) {
  if (studioProject()) return studioSection(path);
  const parts = pathSegments(path);
  const first = parts[0] || "";
  const lowerFirst = first.toLowerCase();
  const filename = (parts.at(-1) || "").toLowerCase();
  if (["reviews", "审查"].includes(lowerFirst) && filename.endsWith("-审查.md")) return "review";
  if (!parts.length || HIDDEN_ROOTS.has(first) || HIDDEN_ROOTS.has(lowerFirst)) return null;
  if (HIDDEN_FILES.has(filename)) return null;
  if (parts.length === 1) {
    if (filename === "readme.md") return "project";
    return ownerSection(path, ownership) || "other";
  }
  const root = ROOT_ROLES[first] || ROOT_ROLES[lowerFirst];
  if (parts[1] === "source-analysis") return "analysis";
  if (root === "sources" || root === "project") return root;
  if (root === "bible") return "cast";
  if (root !== "episodes") return ownerSection(path, ownership) || "other";
  const area = (parts[2] || "").toLowerCase();
  if (["production", "制作成果"].includes(area)) return "production";
  if (filename === "视觉设定.md") return "cast";
  if (filename === "分镜.md") return "storyboard";
  if (["图片提示词.md", "视频提示词.md"].includes(filename)) return "prompts";
  if (filename === "剧本.md") return "story";
  if (filename === "剪辑单.md") return "production";
  if (/prompts?\.(?:md|jsonl?)$/i.test(filename) || filename.includes("prompt")) return "prompts";
  if (["assets", "资产"].includes(area)) return "visual";
  if (["storyboard", "分镜"].includes(area)) return "storyboard";
  return "story";
}

function creatorProjection(value) {
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (INTERNAL_VALUE_TOKENS.has(normalized) || INTERNAL_WHOLE_VALUE_PATTERNS.some((pattern) => pattern.test(value.trim()))) return undefined;
    let cleaned = value;
    for (const pattern of INTERNAL_INLINE_VALUE_PATTERNS) cleaned = cleaned.replace(pattern, "");
    cleaned = cleaned.replace(/\s{2,}/g, " ").replace(/\s+([，。；、])/g, "$1").trim();
    return cleaned || undefined;
  }
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(creatorProjection).filter((item) => item !== undefined);
  const projected = {};
  for (const [key, raw] of Object.entries(value)) {
    const normalized = String(key)
      .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
      .toLowerCase()
      .replace(/[^a-z0-9一-鿿]+/g, "_")
      .replace(/^_+|_+$/g, "");
    const keyParts = normalized.split("_").filter(Boolean);
    if (INTERNAL_EXACT_KEYS.has(normalized) || INTERNAL_KEY_PARTS.some((part) => keyParts.includes(part))) continue;
    const child = creatorProjection(raw);
    if (child !== undefined) projected[key] = child;
  }
  return projected;
}

function valueIs(axis, wanted) {
  if (typeof axis === "string") return axis === wanted;
  return Boolean(axis && typeof axis === "object" && Number(axis[wanted]) > 0);
}

function axisOnly(axis, allowed) {
  if (typeof axis === "string") return allowed.includes(axis);
  if (!axis || typeof axis !== "object") return false;
  const active = Object.entries(axis).filter(([, count]) => Number(count) > 0).map(([value]) => value);
  return active.length > 0 && active.every((value) => allowed.includes(value));
}

function hasTrackedArtifactState(axis) {
  if (typeof axis === "string") return Boolean(axis.trim());
  return Boolean(axis && typeof axis === "object" && Object.values(axis).some((count) => Number(count) > 0));
}

function episodeSeriesStatus(rows) {
  const active = (Array.isArray(rows) ? rows : []).filter((row) => row && !row.legacy);
  if (!active.length) return ["创作中", "neutral"];
  const steps = active.map((row) => ({ row, next: nextFor(row) }));
  if (steps.some((item) => item.next.kind === "fix")) return ["需要修改", "danger"];
  if (steps.every((item) => item.next.kind === "done")) return ["可以导出", "success"];
  if (
    steps.some((item) => item.row.has?.review && reviewNeedsAttention(item.row))
    || steps.every((item) => item.next.kind === "review")
  ) return ["待你确认", "warning"];
  return ["创作中", "neutral"];
}

function creatorStatus(lifecycle, recovery = null, rows = null) {
  if (lifecycle && typeof lifecycle === "object") {
    const simple = lifecycle.artifact_state;
    if (hasTrackedArtifactState(simple)) {
      if (valueIs(simple, "revise")) return ["需要修改", "danger"];
      if (valueIs(simple, "update_needed")) return ["需要更新", "warning"];
      if (valueIs(simple, "needs_confirmation")) return ["待你确认", "warning"];
      if (axisOnly(simple, ["approved"])) return ["可以导出", "success"];
      if (valueIs(simple, "accepted") || valueIs(simple, "approved")) return ["已采用", "success"];
      return ["创作中", "neutral"];
    }
    const hasLegacyAxes = [
      "build_state", "validation_state", "creator_acceptance", "independent_review", "delivery_gate",
    ].some((key) => lifecycle[key] !== undefined);
    if (hasLegacyAxes || recovery?.needed) {
      if (
        valueIs(lifecycle.build_state, "failed") || valueIs(lifecycle.build_state, "fail") ||
        valueIs(lifecycle.validation_state, "failed") || valueIs(lifecycle.validation_state, "fail") ||
        valueIs(lifecycle.creator_acceptance, "rejected") || valueIs(lifecycle.independent_review, "rejected") ||
        valueIs(lifecycle.independent_review, "reject") || valueIs(lifecycle.independent_review, "revise")
      ) return ["需要修改", "danger"];
      if (recovery?.needed) return ["需要更新", "warning"];
      if (valueIs(lifecycle.build_state, "stale")) return ["需要更新", "warning"];
      if (valueIs(lifecycle.creator_acceptance, "pending")) return ["待你确认", "warning"];
      const accepted = axisOnly(lifecycle.creator_acceptance, ["accepted"]);
      const reviewed = axisOnly(lifecycle.independent_review, ["approve", "approve_with_notes", "pass"]);
      const ready = axisOnly(lifecycle.delivery_gate, ["ready", "delivered"]);
      const built = lifecycle.build_state === undefined || axisOnly(lifecycle.build_state, ["materialized"]);
      const valid = lifecycle.validation_state === undefined || axisOnly(lifecycle.validation_state, ["pass", "pass_with_warnings"]);
      if (accepted && reviewed && ready && built && valid) return ["可以导出", "success"];
      const unfinished =
        valueIs(lifecycle.build_state, "absent") || valueIs(lifecycle.build_state, "in_progress") ||
        valueIs(lifecycle.validation_state, "not_run") || valueIs(lifecycle.independent_review, "not_requested") ||
        valueIs(lifecycle.independent_review, "provisional") || valueIs(lifecycle.delivery_gate, "not_evaluated") ||
        valueIs(lifecycle.delivery_gate, "blocked");
      if (accepted && unfinished) return ["已采用", "neutral"];
      if (accepted) return ["已采用", "success"];
      return ["创作中", "neutral"];
    }
  }
  return episodeSeriesStatus(rows);
}

function mediaKind(fileOrPath) {
  const path = typeof fileOrPath === "string" ? fileOrPath : fileOrPath?.path;
  const suffix = String(path || "").split(".").at(-1).toLowerCase();
  if (IMAGE_SUFFIXES.has(suffix)) return "image";
  if (VIDEO_SUFFIXES.has(suffix)) return "video";
  if (AUDIO_SUFFIXES.has(suffix)) return "audio";
  return "media";
}

function formatBytes(value) {
  const bytes = Number(value) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

function savedContentIsCurrent(submitted, current) {
  return submitted === current;
}

// IDs such as SHOT-EP001-001 are how the documents cite one another, so an
// unmapped name is shown as written: same case, same hyphens.
function fileLabel(path) {
  const name = pathSegments(path).at(-1) || "内容";
  return FILE_LABELS[name.toLowerCase()] || name.replace(/\.(md|jsonl?|txt)$/i, "");
}

function episodeName(path) {
  const parts = pathSegments(path);
  const root = ROOT_ROLES[parts[0]] || ROOT_ROLES[(parts[0] || "").toLowerCase()];
  if (parts[0] === "影片") return EPISODE_ID.test(parts[1]) ? parts[1] : "EP001";
  if (["审查", "创作者决策"].includes(parts[0])) {
    for (const part of parts.slice(1)) {
      const id = part.split(/[-_. ·]/, 1)[0];
      if (EPISODE_ID.test(id)) return id;
    }
    return "";
  }
  if (root === "episodes") return parts[1] || "";
  if (creatorSection(path) !== "review") return "";
  const subject = /^(.+)-审查\.md$/i.exec(parts.at(-1))?.[1] || "";
  return EPISODE_ID.test(subject) ? subject : "";
}

function creatorEditable(file) {
  // Mirrors the server's TEXT_EXTENSIONS; the server rejects invalid JSON on save.
  return Boolean(file?.writable && /\.(md|txt|srt|ass|json|jsonl)$/i.test(file.path));
}

const fmt = (seconds) => {
  const total = Math.round(Number(seconds) || 0);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};
const pct = (share) => `${Math.round((Number(share) || 0) * 100)}%`;
const num = (value) => String(+Number(value || 0).toFixed(2));
const sceneShort = (id) => String(id || "").replace(/^.*-/, "");

/** Parse `#/EP001/board/SHOT-EP001-011?scene=…` into what to show. */
function parseRoute(hash) {
  const raw = String(hash || "").replace(/^#\/?/, "");
  const [path, query] = raw.split("?");
  const parts = path.split("/").filter(Boolean).map((part) => { try { return decodeURIComponent(part); } catch (_error) { return part; } });
  const q = new URLSearchParams(query || "");
  if (parts[0] && EPISODE_ID.test(parts[0])) return { page: "episode", ep: parts[0], view: parts[1] || "", arg: parts[2] || null, q };
  if (["files", "file", "edit"].includes(parts[0])) return { page: parts[0], ep: null, view: "", arg: null, q };
  return { page: "overview", ep: null, view: "", arg: null, q };
}

/** Where a structured view of a document lives, for 返回 from its editor. */
function viewForPath(path) {
  const parts = pathSegments(path);
  const name = parts.at(-1) || "";
  const episode = episodeName(path);
  if (!episode) return "#/";
  if (/-审查\.md$/.test(name)) return `#/${episode}/review`;
  const view = { "剧本.md": "script", "视觉设定.md": "settings", "分镜.md": "board", "图片提示词.md": "prompts/image", "视频提示词.md": "prompts/video", "剪辑单.md": "film" }[name];
  return view ? `#/${episode}/${view}` : `#/${episode}`;
}

function reviewPassed(row, review = null) {
  if (!row?.has?.review) return false;
  if (Number(row?.review?.must) > 0) return false;
  if (review && Array.isArray(review.findings) && review.findings.some((item) => item.sev === "must")) return false;
  const tone = review?.verdictTone ?? row?.reviewTone;
  if (tone !== undefined && tone !== null) return tone === "ok";
  return true;
}

function reviewNeedsAttention(row, review = null) {
  return Boolean(row?.has?.review) && !reviewPassed(row, review);
}

// Rank preview files independently of adoption and production records.
function previewVersion(path) {
  const stem = path.replace(/\.[^./]+$/, "");
  return [...stem.matchAll(/(?:^|[/_. -])v(\d+(?:\.\d+)*)(?=$|[/_. -])/ig)].at(-1)?.[1] || "";
}

function newestFirst(a, b) {
  const va = previewVersion(a.path), vb = previewVersion(b.path);
  return vb.localeCompare(va, "en", {numeric:true}) ||
    (b.modified || 0) - (a.modified || 0) || b.path.localeCompare(a.path, "zh", {numeric:true});
}

function previewable(file) {
  return !file.oversize && !/(?:存档|归档|已弃用|废稿|备份|已淘汰|已否决)/.test(file.path) &&
    !processFolder.test(file.path) && !processImage.test(file.path);
}

async function loadStudioWorkflows(series, tree, project) {
  const rows = series.episodes.filter(row => row.studioDocs);
  if (!Object.hasOwn(series, "cover") && S.projects.some(item => item.id === project && item.kind === "studio")) {
    const config = await api(`/api/status?${query({project})}`);
    series.cover = flatten(tree.tree).find(file => file.type === "media" && file.path === config.cover && /\.(png|jpe?g|webp)$/i.test(file.path))?.path || null;
  }
  if (!rows.length) return;
  const files = flatten(tree.tree);
  const texts = new Map();
  function read(path) {
    if (!path) return "";
    if (!texts.has(path)) texts.set(path, api(`/api/file?${query({project, path})}`).then(r => r.content).catch(() => ""));
    return texts.get(path);
  }
  const handoff = rows.length === 1 && files.find(f => f.path === "项目开发/导演工作台.md");
  await Promise.all(rows.map(async row => {
    const docs = row.studioDocs;
    const [index, style, register, groupDoc, director, storyboard] = await Promise.all([
      read(docs["视频提示词.md"]), read(docs["视觉设定.md"]), read(handoff?.path), read(docs["生成分组表.md"]), read(docs["导演方案.md"]), read(docs["分镜.md"]),
    ]);
    const tail = register.match(/^##\s*9[.．、]\s*[^\n]*下一步[^\n]*\n([\s\S]*)/m)?.[1].split(/\n##\s/)[0].trim() || "";
    const latest = tail.split(/\n\s*\n/).at(-1).replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
    const intro = text => text.split(/^\s*\||^##\s/m)[0];
    const videoNotes = intro(index) + "\n" + intro(groupDoc);
    const statusWords = tail + "\n" + videoNotes;
    const under = (dir, pattern) => files.filter(f => f.path.startsWith(row.base + "/" + dir + "/") && pattern.test(f.path));
    const masters = (row.promptFiles || []).filter(p => !p.includes("/模型投送稿/"));
    const deliveries = under("视频提示词/模型投送稿", /\.(md|txt)$/i).map(f => f.path);
    const filesOf = dir => under("制作成果/" + dir, /\.(png|jpe?g|webp|avif|gif)$/i);
    const visiblePreview = previewable;
    const notes = new Set(under("制作成果/故事板", /\.md$/i).map(file => file.path));
    const boards = filesOf("故事板").filter(visiblePreview).filter(file =>
      /(?:故事板|第\s*\d+\s*页|page[_ -]?\d+)/i.test(file.name) ||
      notes.has(file.path.replace(/\.[^.]+$/, "_原词.md"))).sort(newestFirst);
    await Promise.all(boards.map(async board => {
      const path = board.path.replace(/\.[^.]+$/, "_原词.md");
      const record = path.slice(0, path.lastIndexOf("/") + 1) + "出图记录.md";
      const source = notes.has(path) ? path : notes.has(record) ? record : null;
      if (source) board.panelLayout = boardPanelLayout(await read(source));
    }));
    const singles = filesOf("分镜参考图").filter(visiblePreview).filter(file => !/宫格|拼图|合看|对照/.test(file.name)).sort(newestFirst);
    const clips = ["视频片段", "视频素材"].flatMap(dir => under("制作成果/" + dir, /\.(mp4|mov|webm|m4v)$/i));
    const multi = masters.filter(p => /^GROUP-/i.test(pathSegments(p).at(-1))).length;
    const single = masters.filter(p => /^MOTION-/i.test(pathSegments(p).at(-1))).length;
    row.flow = {
      masters, deliveries, boards, singles, latest, director, shotRows:studioShotRows(storyboard),
      groups: readBoardGroups(groupDoc || index, row.base, new Set([...masters, ...deliveries]), new Set(clips.map(file => file.path))),
      clips,
      finals: under("制作成果/成片", /\.(mp4|mov|webm|m4v)$/i),
      grouped: Boolean(groupDoc || /分组已(?:采用|确认)|\|[^\n]*(?:分组理由|合拍|单拍)/.test(index)),
      adopted: /分组已(?:采用|确认)/.test(statusWords),
      styleAdopted: /(?:视觉风格|风格方案|风格)已(?:采用|确认)/.test(intro(style)),
      pending: /(?:母稿[^。；\n]{0,16}待审阅)/.test(statusWords),
      modelPending: /(?:目标)?模型待定|尚未选定目标模型/.test(statusWords),
      groupCounts: multi + single > 0 && multi + single === masters.length ? `${multi} 组合拍、${single} 镜单拍` : "",
    };
  }));
}

function studioPreviewLink(row) {
  const image = row.flow?.boards[0];
  if (!image) return "";
  const scene = pathSegments(image.path).slice(-2, -1)[0];
  return `<a class="small" href="#/${esc(row.id)}/board?preview=1">查看${esc(scene)}故事板</a>`;
}

function boardProgress(row) {
  const f = row.flow;
  const groups = f.groups.filter(group => !group.edit);
  const deliveries = new Set(f.deliveries);
  const ready = groups.filter(group => group.files.some(path => deliveries.has(path))).length;
  return {complete: Boolean(row.has.board && groups.length && ready === groups.length), waiting: f.pending && ready < (groups.length || 1)};
}

function progressCells(row) {
  if (row.flow) {
    const f = row.flow;
    const statuses = studioStageStatus(row, S.episodes.get(row.id));
    statuses.board = [statuses.board, f.boards.length && `故事板 ${f.boards.length} 张`, f.singles.length && `单镜图 ${f.singles.length} 张`].filter(Boolean).join(" · ");
    if (f.deliveries.length) statuses.prompts = `${f.deliveries.length} 份视频提示词可投送`;
    else if (f.masters.length) statuses.prompts = `${f.masters.length} 份${f.pending ? "待审阅" : "视频提示词"}`;
    else if (f.grouped || f.adopted) statuses.prompts = "已分组，待编写";
    statuses.board = [statuses.board, statuses.prompts].filter(Boolean).join(" · ");
    const board = boardProgress(row);
    const complete = {script: row.has.script && f.director.trim(), board: board.complete,
      style: f.styleAdopted, film: row.has.film || f.finals.length};
    return Object.entries(STUDIO_VIEWS).map(([key, [label]]) => {
      if (key === "settings") return {key, label, dest: "settings?scope=series", status: "查看全剧资产库", shared: true};
      return {key, label, dest: key, status: statuses[key] || "待制作", present: Boolean(complete[key]),
        pending: !complete[key] && Boolean(statuses[key])};
    });
  }
  return STAGES.map(({ key, label }) => {
    const warn = key === "review" && reviewNeedsAttention(row);
    const present = row.has[key];
    const status = warn ? (row.review.must ? "有必须改的意见" : row.reviewLabel || "审查未通过") : present ? "已有" : "还没有";
    return { key, label, status, present, warn };
  });
}

function masterReviewRequest(row) {
  return `请用刘Sir工作室的作品审查 Skill（liusir-film-review）独立审阅《${S.series.title}》的${row.base}目录中现有的 ${row.flow.masters.length} 份视频母稿。对照导演方案、分镜与已采用的分组，判断构图、镜头语言、揭示时机、表演和跨组衔接，按组说明依据、影响和返修归属。将报告保存到「审查/${row.id}/视频母稿/」，注明受审版本、范围和判断依据。`;
}

function studioNext(row) {
  const f = row.flow, docs = row.studioDocs;
  const options = [
    [row.has.film || f.finals.length, "查看已交付成片", "film?phase=edit"],
    [row.has.cut, "核对剪辑单与现有素材", "film?phase=edit"],
    [f.clips.length, "回看已生成片段，核对缺镜并选条", "film?phase=production"],
    [f.deliveries.length, "核对视频提示词和参考素材，选择要生成的组", "prompts/video"],
    [f.masters.length, f.pending ? "独立审阅视频母稿" : "核对视频提示词，准备生成视频", "prompts/video", f.pending && masterReviewRequest(row)],
    [f.grouped, f.adopted ? "按已采用的分组编写视频提示词" : "审阅分组，采用后编写视频提示词", "prompts/video"],
    [docs["视频提示词.md"], "核对视频提示词索引与制作范围", "prompts/video"],
    [docs["制作计划.json"], "核对逐镜制作方式、资产与预览", "board?scene=all"],
    [f.boards.length || f.singles.length, "核对画面预览，规划逐镜制作", "board?preview=1"],
    [row.has.settings && row.has.board, "预览故事板或单镜，核对制作方式", "board?preview=1"],
    [row.has.style && row.has.board, f.styleAdopted ? "按已采用的风格整理本片资产" : "审阅全片视觉风格，再整理资产设定", f.styleAdopted ? "settings" : "style"],
    [row.has.board, "审阅文字分镜，接续全片视觉风格", "board"],
    [docs["导演方案.md"], "审阅导演方案，准备文字分镜", docs["导演方案.md"]],
    [row.has.script, "审阅剧本，准备导演方案", "script"],
    [docs["剧本构思.md"], "审阅剧本构思，决定采用或调整", docs["剧本构思.md"]],
  ];
  const [, text, dest, request] = options.find(([present]) => present) || [true, "核对项目基本信息，选择深度访谈或交给导演创作", ""];
  const detail = f.latest || (f.masters.length && !f.deliveries.length ? "确认目标模型后，可按组制作投送稿。" : "");
  const href = dest.endsWith(".md") ? "#/file?" + query({path:dest}) : `#/${row.id}/${dest}`;
  return {kind:"write", rank:1, text, href, detail, ask:request || `请用刘Sir工作室继续《${S.series.title}》的${row.base}，${text}。`};
}

/** The next thing an episode needs, as a sentence to hand to the assistant. */
function nextFor(row) {
  const id = row.id;
  if (row.studioDocs) return studioNext(row);
  if (row.legacy) return { kind: "legacy", rank: 6, text: "旧版格式，按原文阅读", detail: "这一集没有五份创作文档，创作台只列出原文件", ask: "", href: `#/${id}` };
  const must = row.must || [];
  if (must.length) {
    const ids = must.map((item) => item.id).join("、");
    return {
      kind: "fix", rank: 0, text: `处理 ${must.length} 条必须改的审查意见`, detail: must[0].title,
      ask: `请按 ${id} 的审查意见，先改必须改的 ${must.length} 条（${ids}）。`, href: `#/${id}/review`,
    };
  }
  if (row.has.review && row.reviewTone === "bad") {
    const redo = /重做/.test(row.reviewLabel || "");
    return {
      kind: "fix", rank: 0,
      text: redo ? "按审查结论重做这一集" : "按审查意见修改这一集",
      detail: row.reviewLabel || (redo ? "需要重做" : "需要修改"),
      ask: redo ? `请按 ${id} 的审查结论重做这一集。` : `请按 ${id} 的审查意见修改这一集。`,
      href: `#/${id}/review`,
    };
  }
  const skipImgp = Boolean(row.has.vidp || row.has.cut || row.has.film);
  const started = DOCUMENT_STAGES.some((stage) => row.has[stage.key]) || skipImgp;
  const missing = DOCUMENT_STAGES.find((stage) => !row.has[stage.key] && !(stage.key === "imgp" && skipImgp));
  if (missing) {
    return {
      kind: started ? "write" : "start", rank: started ? 1 : 5, text: `写${missing.name}`,
      ask: `请为 ${id} 写${missing.doc}。`, href: `#/${id}`,
    };
  }
  if (!row.has.cut) return { kind: "cut", rank: 2, text: "出片后写剪辑单", ask: `请为 ${id} 写剪辑单.md。`, href: `#/${id}/film` };
  if (!row.has.film) return { kind: "render", rank: 3, text: "按剪辑单渲染成片", ask: `请按 ${id} 的剪辑单.md 渲染成片。`, href: `#/${id}/film` };
  if (!row.has.review) return { kind: "review", rank: 4, text: "审查这一集", ask: `请审查 ${id}。`, href: `#/${id}` };
  if (!reviewPassed(row)) {
    const provisional = /待补/.test(row.reviewLabel || "");
    return {
      kind: "review", rank: 4,
      text: provisional ? "补齐材料后复核审查" : "确认审查结论",
      detail: row.reviewLabel || "审查结论待确认",
      ask: provisional ? `请补齐 ${id} 待核对的材料后重新审查。` : `请核对 ${id} 的审查结论。`,
      href: `#/${id}/review`,
    };
  }
  return { kind: "done", rank: 8, text: "可以导出", ask: `请导出 ${id} 的完整制作资料。`, href: `#/${id}` };
}

/** Up to three next steps across the series: must-fix, then the first missing document, then editing. */
function seriesTodos(rows, limit = 3) {
  return rows
    .map((row, order) => ({ row, order, next: nextFor(row) }))
    .filter((item) => item.next.kind !== "done")
    .sort((a, b) => a.next.rank - b.next.rank || a.order - b.order)
    .slice(0, limit);
}

/** A gauge: is the measured value inside what the accepted profile allows? */
function rhythmChecks(metrics, profile, target) {
  const checks = [];
  if (target != null && metrics?.shots) {
    checks.push({ key: "seconds", label: "全集时长", value: metrics.seconds, unit: " 秒", rule: "目标", goal: target, ok: null });
  }
  if (profile?.target_avg_shot_seconds != null && metrics?.avg != null) {
    checks.push({ key: "avg", label: "平均镜长", value: metrics.avg, unit: " 秒", rule: "目标", goal: profile.target_avg_shot_seconds, ok: null });
  }
  if (profile?.close_shot_share_min != null && metrics?.close != null) {
    checks.push({ key: "close", label: "近景类占比", value: metrics.close, share: true, rule: "不少于", goal: profile.close_shot_share_min, ok: metrics.close >= profile.close_shot_share_min });
  }
  if (profile?.vo_share_max != null && metrics?.vo != null) {
    checks.push({ key: "vo", label: "旁白占台词", value: metrics.vo, share: true, rule: "不超过", goal: profile.vo_share_max, ok: metrics.vo <= profile.vo_share_max });
  }
  return checks;
}

function rhythmProfileRows(profile) {
  if (!profile) return [];
  const rows = [];
  if (profile.form != null && profile.form !== "") rows.push(["制作形态", String(profile.form)]);
  if (profile.first_hook_seconds != null) rows.push(["第一个钩子最迟", `${num(profile.first_hook_seconds)} 秒`]);
  if (profile.target_avg_shot_seconds != null) rows.push(["目标平均镜长", `${num(profile.target_avg_shot_seconds)} 秒`]);
  if (profile.close_shot_share_min != null) rows.push(["近景类镜头不少于", pct(profile.close_shot_share_min)]);
  if (profile.vo_share_max != null) rows.push(["旁白占台词不超过", pct(profile.vo_share_max)]);
  if (profile.beat_interval_seconds_max != null) rows.push(["情绪触点最长间隔", `${num(profile.beat_interval_seconds_max)} 秒`]);
  if (profile.opposed_reversals_per_episode_min != null) rows.push(["每集至少反转", `${profile.opposed_reversals_per_episode_min} 次`]);
  if (profile.end_on_peak != null) rows.push(["集尾停在峰值", profile.end_on_peak ? "是" : "否"]);
  if (profile.reprise_previous_last_beat != null) rows.push(["承接上集尾钩", profile.reprise_previous_last_beat ? "是" : "否"]);
  if (profile.first_major_payoff_by_episode != null) rows.push(["第一个大爽点不晚于", `第 ${profile.first_major_payoff_by_episode} 集`]);
  return rows;
}

/** Subtitles the cut list quotes verbatim: the only line-to-shot link trusted. */
function lineShots(cuts) {
  const map = new Map();
  for (const cut of (cuts || []).filter((item) => item.shot)) {
    for (const sub of cut.subs) if (!map.has(squash(sub.text))) map.set(squash(sub.text), cut.shot);
    for (const text of cut.texts) for (const item of text.items) if (!map.has(squash(item))) map.set(squash(item), cut.shot);
  }
  return map;
}
const squash = (text) => String(text || "").replace(/\s/g, "");
function lineShot(map, text) {
  const key = squash(text);
  if (map.has(key)) return map.get(key);
  for (const [line, shot] of map) if (line && key.includes(line)) return shot;
  return null;
}

/* ================================================================ Markdown */

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text, className, action) {
  const node = element("button", className, text);
  node.onclick = action;
  return node;
}

function appendInlineText(node, text) {
  const tokens = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).filter(Boolean);
  for (const token of tokens) {
    if (token.startsWith("`") && token.endsWith("`")) node.append(element("code", "", token.slice(1, -1)));
    else if (token.startsWith("**") && token.endsWith("**")) node.append(element("strong", "", token.slice(2, -2)));
    else node.append(document.createTextNode(token));
  }
}

// What a copy button copies is the block's source text -- quote markers
// removed, lines joined by newlines -- not the rendering.
function copyablePrompt(block) {
  const wrapper = element("div", "copy-block");
  const control = button("复制", "copy-button", () => copyPrompt(control, block));
  control.type = "button";
  control.dataset.copyText = "";
  wrapper.append(block, control);
  return { wrapper, control };
}

async function writeClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (_error) {
    const scratch = element("textarea", "clipboard-scratch");
    scratch.value = text;
    scratch.setAttribute("readonly", "");
    (document.activeElement?.closest("dialog[open]") || document.body).append(scratch);
    scratch.select();
    let copied = false;
    try { copied = document.execCommand("copy"); } catch (_ignored) { copied = false; }
    scratch.remove();
    return copied;
  }
}

async function copyPrompt(control, block) {
  const copied = await writeClipboard(control.dataset.copyText);
  control.focus({ preventScroll: true });
  if (copied) {
    control.textContent = "已复制";
    control.dataset.state = "copied";
    setTimeout(() => { control.textContent = "复制"; delete control.dataset.state; }, 1600);
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(block);
  getSelection().removeAllRanges();
  getSelection().addRange(range);
  toast("无法直接写入剪贴板，已选中这段提示词，请按 ⌘/Ctrl + C 复制。");
}

function renderMarkdown(content) {
  const normalized = String(content || "").replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  const fragment = document.createDocumentFragment();
  let list = null;
  let listKind = null;
  let fence = null;
  // Consecutive `>` lines are one blockquote: a copyable prompt is written that way on purpose.
  let quoteNode = null;
  let copyable = false;
  let quoteCopy = null;
  // Markdown comments hold creator notes; closed ones are dropped, an
  // unterminated one is rendered verbatim rather than eating the document.
  let comment = null;
  const closeList = () => { list = null; listKind = null; };
  const closeQuote = () => { quoteNode = null; quoteCopy = null; };
  const paragraph = (text) => {
    const node = element("p");
    appendInlineText(node, text);
    fragment.append(node);
  };
  const appendQuoteLine = (text) => {
    if (quoteNode) quoteNode.append(element("br"));
    else {
      quoteNode = element("blockquote");
      if (copyable) {
        const { wrapper, control } = copyablePrompt(quoteNode);
        quoteCopy = { control, lines: [] };
        fragment.append(wrapper);
      } else {
        fragment.append(quoteNode);
      }
    }
    appendInlineText(quoteNode, text);
    if (quoteCopy) {
      quoteCopy.lines.push(text);
      quoteCopy.control.dataset.copyText = quoteCopy.lines.join("\n");
    }
  };
  const codeBlock = (lines) => {
    const pre = element("pre", "code-block");
    pre.append(element("code", "", lines.join("\n")));
    if (!copyable) { fragment.append(pre); return; }
    const { wrapper, control } = copyablePrompt(pre);
    control.dataset.copyText = lines.join("\n");
    fragment.append(wrapper);
  };
  for (let line of normalized.split("\n")) {
    if (fence !== null) {
      if (fence.closeRe.test(line)) { codeBlock(fence.lines); fence = null; } else fence.lines.push(line);
      continue;
    }
    if (comment !== null) {
      const closeAt = line.indexOf("-->");
      if (closeAt === -1) { comment.push(line); continue; }
      comment = null;
      line = line.slice(closeAt + 3);
      if (!line.trim()) { closeQuote(); continue; }
    }
    const fenceOpen = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceOpen) {
      closeList();
      closeQuote();
      const ch = fenceOpen[1][0];
      fence = { closeRe: new RegExp(`^\\s*${ch}{${fenceOpen[1].length},}\\s*$`), lines: [] };
      continue;
    }
    if (copyable) {
      const copyQuote = /^>\s?(.*)$/.exec(line);
      if (copyQuote) {
        closeList();
        appendQuoteLine(copyQuote[1]);
        continue;
      }
    }
    let stripped = line;
    for (let previous = null; previous !== stripped;) {
      previous = stripped;
      stripped = stripped.replace(/<!--[\s\S]*?-->/g, "");
    }
    const openAt = stripped.indexOf("<!--");
    if (openAt !== -1) {
      closeList();
      closeQuote();
      const before = stripped.slice(0, openAt);
      if (before.trim()) paragraph(before);
      comment = [stripped.slice(openAt)];
      continue;
    }
    if (stripped !== line) {
      if (!stripped.trim()) { if (!quoteCopy) closeQuote(); continue; }
      line = stripped;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      closeList();
      closeQuote();
      const node = element(`h${heading[1].length}`);
      appendInlineText(node, heading[2]);
      fragment.append(node);
      copyable = COPYABLE_PROMPT_HEADINGS.has(heading[2].trim());
      continue;
    }
    const bullet = /^[-*]\s+(.+)$/.exec(line);
    const ordered = /^\d+[.)]\s+(.+)$/.exec(line);
    if (bullet || ordered) {
      closeQuote();
      const kind = bullet ? "ul" : "ol";
      if (!list || listKind !== kind) { list = element(kind); listKind = kind; fragment.append(list); }
      const node = element("li");
      appendInlineText(node, (bullet || ordered)[1]);
      list.append(node);
      continue;
    }
    closeList();
    if (!line.trim()) { if (!quoteCopy) closeQuote(); continue; }
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      appendQuoteLine(quote[1]);
      continue;
    }
    closeQuote();
    paragraph(line);
  }
  if (comment !== null) for (const line of comment) paragraph(line);
  if (fence !== null && fence.lines.length) codeBlock(fence.lines);
  return fragment;
}

// A half-written file must still preview: one truncated record from an
// interrupted agent run should not hide every valid record around it.
function readJsonLines(content) {
  return String(content || "").replace(/^\ufeff/, "").replace(/\r\n?/g, "\n").split("\n").map((line, index) => ({ line: index + 1, text: line.trim() })).filter((row) => row.text).map((row) => {
    try { return { line: row.line, record: JSON.parse(row.text) }; }
    catch (error) { return { line: row.line, error: error.message, text: row.text }; }
  });
}

function friendlyKey(key) {
  const labels = {
    id: "编号", name: "名称", title: "标题", description: "说明", summary: "概要",
    character: "人物", character_id: "人物编号", location: "场景", location_id: "场景编号",
    dialogue: "台词", action: "动作", prompt: "生成文案", role: "作用", type: "类型",
    episode_id: "剧集", scene_id: "场次", shot_id: "镜头", beat_id: "剧情节拍",
    objective: "目标", conflict: "冲突", turn: "转折", emotion: "情绪", relationship: "关系",
    costume: "服装", prop: "道具", props: "道具", lighting: "光线", camera: "摄影",
    composition: "构图", duration: "时长", start_boundary: "开始画面", end_boundary: "结束画面",
    boundary_role: "画面位置", continuity_state: "连续性", notes: "备注", value: "内容",
  };
  const normalized = String(key).toLowerCase().replace(/-/g, "_");
  if (labels[normalized]) return labels[normalized];
  if (/[一-鿿]/.test(String(key))) return String(key).replace(/[_-]/g, " ");
  return String(key).replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim() || "补充信息";
}

function appendStructuredValue(node, value) {
  if (Array.isArray(value)) {
    if (!value.length) { node.textContent = "—"; return; }
    const list = element("ul");
    for (const item of value) { const row = element("li"); appendStructuredValue(row, item); list.append(row); }
    node.append(list);
    return;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value);
    if (!entries.length) { node.textContent = "—"; return; }
    const list = element("dl");
    for (const [key, child] of entries) {
      const detail = element("dd");
      appendStructuredValue(detail, child);
      list.append(element("dt", "", friendlyKey(key)), detail);
    }
    node.append(list);
    return;
  }
  node.textContent = value === null || value === "" ? "—" : String(value);
}

function structuredCard(value, index) {
  const card = element("article", "structured-card");
  const projected = creatorProjection(value);
  if (projected === undefined || projected === null || typeof projected !== "object") {
    card.append(element("p", "", projected === undefined ? "暂无可展示内容" : String(projected)));
    return card;
  }
  if (index !== null) card.append(element("span", "record-number", `第 ${index + 1} 项`));
  const list = element("dl");
  for (const [key, raw] of Object.entries(projected)) {
    const detail = element("dd");
    appendStructuredValue(detail, raw);
    list.append(element("dt", "", friendlyKey(key)), detail);
  }
  if (!list.childNodes.length) list.append(element("dt", "", "内容"), element("dd", "", "暂无可展示内容"));
  card.append(list);
  return card;
}

function renderDocument(path, content) {
  const host = element("div", "doc");
  try {
    if (/\.md$/i.test(path)) host.append(renderMarkdown(content));
    else if (/\.json$/i.test(path)) host.append(structuredCard(JSON.parse(content), null));
    else if (/\.jsonl$/i.test(path)) {
      readJsonLines(content)
        .filter((row) => !(row.record && typeof row.record === "object" && row.record.record_type === "sources"))
        .forEach((row, index) => host.append(row.error
          ? element("p", "preview-warning", `第 ${row.line} 项内容还不完整，暂时无法展示。`)
          : structuredCard(row.record, index)));
    } else host.append(element("pre", "", content));
  } catch (_error) {
    host.replaceChildren(element("p", "preview-warning", "这份内容还不完整，暂时无法展示。"));
  }
  return host;
}

/* ================================================================ icons */

const IC = {
  assistant: '<path d="M4 5.5h16v11H10l-5 4v-4H4z"/><path d="M8 10h8M8 13h5"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  left: '<path d="m14.5 6-6 6 6 6"/>', right: '<path d="m9.5 6 6 6-6 6"/>', down: '<path d="m6 9.5 6 6 6-6"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>', check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>',
  edit: '<path d="M4.5 19.5h4l10-10a2.1 2.1 0 0 0-4-4l-10 10v4Z"/><path d="m13.5 6.5 4 4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M2.5 12h2M19.5 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4"/>',
  moon: '<path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10Z"/>',
  play: '<path d="M8 5.5v13l10.5-6.5L8 5.5Z"/>',
  voice: '<path d="M12 4.5a3 3 0 0 0-3 3v4a3 3 0 0 0 6 0v-4a3 3 0 0 0-3-3Z"/><path d="M6 11.5a6 6 0 0 0 12 0M12 17.5v2.5"/>',
  sfx: '<path d="M5 13v-2M9 16V8M13 19V5M17 16V8M21 13v-2"/>',
  text: '<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="M8 10h8M8 14h5"/>',
  lock: '<rect x="5.5" y="10.5" width="13" height="9" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6.5V12l4 2.5"/>',
  alert: '<path d="M12 4 2.8 19.5h18.4L12 4Z"/><path d="M12 10v4.5M12 17.2v.3"/>',
  film: '<rect x="4.5" y="3.5" width="15" height="17" rx="2"/><path d="M4.5 8h15M4.5 16h15M9 3.5v4.5M15 3.5v4.5M9 16v4.5M15 16v4.5"/>',
  place: '<path d="M12 20.5s-6-5.2-6-10a6 6 0 0 1 12 0c0 4.8-6 10-6 10Z"/><circle cx="12" cy="10.5" r="2.2"/>',
  prop: '<path d="M7 7.5h10l-1 12H8l-1-12Z"/><path d="M9.5 7.5V5.5h5v2"/>',
  person: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 19.5c1.2-3.4 3.9-5 7-5s5.8 1.6 7 5"/>',
  list: '<path d="M9 6.5h11M9 12h11M9 17.5h11M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01"/>',
  grid: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
  doc: '<path d="M7 3.5h7l4 4v13H7z"/><path d="M14 3.5v4h4M9.5 12h6M9.5 15.5h6"/>',
  media: '<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="m10 9.5 4.5 2.5-4.5 2.5z"/>',
};
const icon = (name, cls = "i") => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${IC[name] || ""}</svg>`;
const studioIcon = name => `<svg class="i studio-icon" aria-hidden="true" viewBox="0 0 24 24"><use href="/vendor/tabler-icons.svg#${name}"></use></svg>`;
const stageIcons = {home:"layout-dashboard", script:"script", board:"layout-board", style:"color-swatch", settings:"stack-2", film:"movie", prompts:"notes", review:"notes"};
const fillIcon = (name) => icon(name, "i fill");

/* ================================================================ state */

const S = {
  apiBase: "",
  projects: [],
  project: null,
  series: null,
  tree: null,
  fileIndex: new Map(),
  status: null,
  libtv: null,
  libtvBusy: false,
  libtvRevision: 0,
  episodes: new Map(),
  theme: local.get("theme", "auto"),
  layout: local.get("layout", "cards"),
  reviewFilter: "all",
  copied: new Set(),
  edit: null,
  lastHash: "",
  navigation: null,
  projectSequence: 0,
  renderSequence: 0,
  pendingLine: null,
  palette: { sel: 0, items: [], scope: "ep", timer: null, sequence: 0 },
};

async function api(path, options) {
  const requestPath = S.apiBase && path.startsWith("/api/") ? `${S.apiBase}${path}` : path;
  const response = await fetch(requestPath, options);
  let data;
  try { data = await response.json(); } catch (_error) { throw new Error("invalid dashboard response"); }
  if (!response.ok) {
    const error = new Error((data && data.error) || `HTTP ${response.status}`);
    error.status = response.status;
    error.code = data?.code;
    throw error;
  }
  return data;
}

async function establishSession() {
  const raw = location.hash.startsWith("#") ? location.hash.slice(1) : "";
  const token = raw && !raw.startsWith("/") ? raw : "";
  const storageKey = "shortDramaApiBase";
  if (!token) {
    try { S.apiBase = sessionStorage.getItem(storageKey) || ""; } catch (_error) { S.apiBase = ""; }
    return;
  }
  const response = await fetch("/api/session", { method: "POST", headers: { "X-Short-Drama-Token": token } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  if (typeof data.apiBase !== "string" || !data.apiBase.startsWith("/_short_drama/")) throw new Error("本机会话响应无效");
  S.apiBase = data.apiBase;
  try { sessionStorage.setItem(storageKey, S.apiBase); } catch (_error) { /* private window */ }
  history.replaceState(null, "", `${location.pathname}${location.search}#/`);
}

const query = (params) => new URLSearchParams(params).toString();
const mediaUrl = (path) => `${S.apiBase}/api/media/content?${query({ project: S.project, path })}`;

function flatten(nodes, out = []) {
  for (const node of nodes || []) {
    if (node.type === "directory") flatten(node.children, out);
    else out.push(node);
  }
  return out;
}

async function loadProject(id) {
  const sequence = ++S.projectSequence;
  const [series, tree, libtv] = await Promise.all([
    api(`/api/series?${query({ project: id })}`),
    api(`/api/tree?${query({ project: id })}`),
    readLibTV(id),
  ]);
  await loadStudioWorkflows(series, tree, id);
  if (sequence !== S.projectSequence) return false;
  S.project = id;
  S.libtv = libtv;
  S.libtvBusy = false;
  S.series = { ...series, title: S.projects.find(item => item.id === S.project)?.display_title || series.title };
  S.tree = tree;
  S.files = flatten(tree.tree);
  S.fileIndex = new Map(S.files.map(file => [file.path, file]));
  S.episodes = new Map();
  S.status = null;
  S.copied = new Set(local.get(`copied.${id}`, []));
  local.set("project", id);
  if (hasTrackedArtifactState(series?.lifecycle?.artifact_state)) {
    const status = await api(`/api/status?${query({ project: id })}`).catch(() => null);
    if (sequence !== S.projectSequence || S.project !== id) return false;
    S.status = status;
  }
  return true;
}

async function loadEpisode(ep) {
  if (S.episodes.has(ep)) return S.episodes.get(ep);
  const projectId = S.project;
  const episodesMap = S.episodes;
  // A save or project switch may swap S.episodes / S.project while this request is in flight;
  // never populate a newer cache with stale data.
  const data = await api(`/api/episode?${query({ project: projectId, ep })}`);
  if (S.project === projectId && S.episodes === episodesMap) {
    episodesMap.set(ep, data);
  }
  return data;
}

async function refreshProject() {
  const projectId = S.project;
  const sequence = S.projectSequence;
  const libtvRevision = S.libtvRevision;
  if (!projectId) return false;
  const [series, tree, libtv] = await Promise.all([
    api(`/api/series?${query({ project: projectId })}`),
    api(`/api/tree?${query({ project: projectId })}`),
    readLibTV(projectId),
  ]);
  await loadStudioWorkflows(series, tree, projectId);
  if (S.project !== projectId || sequence !== S.projectSequence) return false;
  if (!S.libtvBusy && S.libtvRevision === libtvRevision && (libtv.ready || !S.libtv?.loginRequired)) S.libtv = libtv;
  S.series = { ...series, title: S.projects.find(item => item.id === S.project)?.display_title || series.title };
  S.tree = tree;
  S.files = flatten(tree.tree);
  S.fileIndex = new Map(S.files.map(file => [file.path, file]));
  S.episodes = new Map();
  return true;
}

/* ================================================================ chrome */

const rowById = (id) => S.series?.episodes.find((row) => row.id === id) || null;
const target = () => S.series?.format?.target_seconds_per_episode || null;
const isDark = () => S.theme === "dark" || (S.theme === "auto" && typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches);

function applyTheme() {
  if (S.theme === "auto") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.dataset.theme = S.theme;
}

function readLibTV(project) {
  return api(`/api/libtv?${query({project})}`).catch(error => ({readError: error.message}));
}

function showLibTV(open) {
  const button = $("#libtvButton"), panel = $("#libtvPanel");
  if (!panel || !button) return;
  panel.hidden = !open;
  button.setAttribute("aria-expanded", String(open));
  if (!open) delete panel.dataset.pinned;
}

function renderLibTV() {
  const host = $("#libtvEntry");
  if (!host) return;
  const info = S.libtv || {};
  const label = S.libtvBusy ? (info.loginRequired ? "等待 LibTV 授权…" : "处理中…") : info.ready ? "LibTV 已关联" : info.loginRequired ? "登录 LibTV" : info.readError ? "读取 LibTV 信息" : info.needsCreate ? "新建 LibTV " + info.needsCreate : "LibTV 本地未关联";
  const panel = info.ready ? `<strong>${esc(info.name || S.series.title)}</strong>
    ${info.workspaceId ? `<div>项目 ID <code>${esc(info.workspaceId)}</code></div>` : ""}
    ${info.canvases.map(canvas => `<div>画布 · ${esc(canvas.name)}</div><a href="${esc(canvas.url)}" target="_blank" rel="noopener noreferrer">${esc(canvas.url)} ↗</a>`).join("")}
    <small>本地登记</small><code>${esc(info.recordPath)}</code>` :
    esc(info.error || info.readError || (info.needsCreate ? "当前账号未找到匹配的" + info.needsCreate + "。点击新建；已有其他名称的画布时，可用画布链接关联。" : "点击查找已有的 LibTV 项目和画布。"));
  host.innerHTML = `<button type="button" id="libtvButton" class="libtv-button ${info.ready ? "ready" : ""}" aria-expanded="false" aria-controls="libtvPanel" ${S.libtvBusy ? "disabled" : ""}><span aria-hidden="true"></span>${label}</button>
    <div id="libtvPanel" class="libtv-panel" hidden>${panel}</div>`;
  const button = host.querySelector("button");
  host.onpointerenter = event => { if (event.pointerType === "mouse") showLibTV(true); };
  host.onpointerleave = () => { if (!$("#libtvPanel")?.dataset.pinned && !host.contains(document.activeElement)) showLibTV(false); };
  host.onfocusout = event => { if (!host.contains(event.relatedTarget)) showLibTV(false); };
  button.onclick = async () => {
    if (S.libtvBusy) return;
    if (info.ready) {
      const pane = $("#libtvPanel");
      if (pane.dataset.pinned) showLibTV(false);
      else { showLibTV(true); pane.dataset.pinned = "1"; }
      return;
    }
    const project = S.project, episode = parseRoute(location.hash).ep || "";
    S.libtvBusy = true;
    renderLibTV();
    let waitingForLogin = Boolean(info.loginRequired);
    try {
      if (waitingForLogin) {
        await api("/api/libtv/login", {method:"POST"});
        waitingForLogin = false;
        if (S.project !== project) return;
      }
      const result = info.readError ? await readLibTV(project) :
        await api(`/api/libtv?${query({project, episode, ...(info.needsCreate && !info.loginRequired ? {create:"1"} : {})})}`, {method:"POST"});
      if (S.project === project) S.libtv = result;
    } catch (error) {
      if (S.project === project) S.libtv = {...info, needsCreate:null, loginRequired:waitingForLogin || error.code === "libtv_login_required", error:error.message};
    } finally {
      if (S.project === project) {
        S.libtvBusy = false;
        S.libtvRevision++;
        renderLibTV();
        $("#libtvButton")?.focus();
        showLibTV(true);
      }
    }
  };
}

const studioBrand = '<a class="studio-brand" href="#/" aria-label="回到全剧" title="LiuSir Studio · 项目首页"><img src="/studio-mark.svg" alt="" width="34" height="34"><strong>LiuSir Studio</strong></a>';

function renderTop(route) {
  const single = singleEpisode();
  if (single && route.page === "overview") route = {...route, page:"episode", ep:single.id};
  const rows = S.series?.episodes || [];
  // A raw document or its editor still sits inside its episode.
  const crumbEp = route.ep || episodeName(route.q.get("path") || "");
  const row = crumbEp ? rowById(crumbEp) : null;
  const index = row ? rows.indexOf(row) : -1;
  const title = creatorTitle(S.series?.title);
  const project = S.projects.length > 1
    ? `<select id="projectSelect" aria-label="选择作品">${S.projects.map((item) => `<option value="${esc(item.id)}" ${item.id === S.project ? "selected" : ""}>《${esc(creatorTitle(item.title))}》</option>`).join("")}</select>`
    : `<span class="t">《${esc(title)}》</span>`;
  const viewKey = route.page === "episode" ? route.view : "";
  $("#topbar").innerHTML = `
    ${route.page !== "overview" && !(singleEpisode() && route.page === "episode" && !viewKey) && !["file", "edit"].includes(route.page) && !(route.view === "board" && route.arg) ? `<a class="icon-btn" data-return href="${esc(returnTarget(route))}" aria-label="返回上一页" title="返回上一页">${icon("left")}</a>` : ""}
    ${studioBrand}
    <nav class="crumbs" aria-label="位置">
      ${S.projects.length > 1 ? `<span class="crumb proj">${project}</span>` : `<a class="crumb proj" href="#/">${project}${row || singleEpisode() ? "" : '<span class="s">全剧</span>'}</a>`}
      ${row && !singleEpisode() ? `<span class="crumb-sep hide-s">/</span>
        <a class="crumb series-home" href="#/">全剧概况</a>
        <button class="crumb" id="epMenuBtn" type="button" aria-haspopup="true"><span class="t">第 ${Number(row.id.slice(2))} 集</span><span class="s">${esc(row.title || "未命名")}</span>${icon("down")}</button>
        <button class="step-btn" type="button" data-go="#/${esc(rows[index - 1]?.id || "")}/${esc(viewKey)}" ${index > 0 ? "" : "disabled"} aria-label="上一集">${icon("left")}</button>
        <button class="step-btn" type="button" data-go="#/${esc(rows[index + 1]?.id || "")}/${esc(viewKey)}" ${index >= 0 && index < rows.length - 1 ? "" : "disabled"} aria-label="下一集">${icon("right")}</button>` : ""}
    </nav>
    <span class="spacer"></span>
    <button class="search-trigger" type="button" data-act="search" aria-label="搜索">${icon("search")}<span>搜索台词、镜头、设定…</span><kbd>⌘K</kbd></button>
    <button class="icon-btn theme-btn" type="button" data-act="theme" aria-label="${isDark() ? "切换到浅色" : "切换到深色"}">${icon(isDark() ? "sun" : "moon")}</button>
    <div id="libtvEntry" class="libtv-entry"></div>`;
  renderLibTV();
  const bar = $("#stagebar");
  bar.hidden = !(route.page === "episode" && row) || Boolean(row?.legacy);
  if (bar.hidden) { bar.innerHTML = ""; return; }
  const E = S.episodes.get(row.id);
  const studio = row.studioDocs ? studioStageStatus(row, E) : null;
  const meta = studio || stageMeta(row, E);
  const dot = (key) => {
    if (!key) return "";
    const state = studio ? (studio[key] ? "on" : "") : stageState(row, key);
    return `<i class="dot ${state}" aria-hidden="true"></i>`;
  };
  const views = studio ? [VIEWS[0], ...Object.entries(STUDIO_VIEWS).map(([key, [label]]) => ({key, label}))] : VIEWS;
  bar.innerHTML = views.map((view, i) => `${i > 1 ? '<span class="tab-sep"></span>' : ""}<a class="tab" data-stage="${view.key || "home"}" href="${!view.key && single ? "#/" : `#/${esc(row.id)}${view.key ? `/${view.key}` : ""}`}" ${route.view === view.key ? 'aria-current="page"' : ""}>${studioIcon(stageIcons[view.key || "home"])}<span class="lbl">${studio && view.key ? STUDIO_VIEWS[view.key][0] : view.label}</span>${view.key ? `<span class="meta">${dot(view.key)}${esc(meta[view.key] || "待生成")}</span>` : ""}</a>`).join("");
  const current = $(".tab[aria-current]", bar);
  if (current) bar.scrollLeft = Math.max(0, current.offsetLeft - bar.clientWidth / 2 + current.clientWidth / 2);
}

function stageState(row, key) {
  if (key === "review") return !row.has.review ? "" : reviewPassed(row) ? "on" : "warn";
  if (key === "prompts") return row.has.imgp && row.has.vidp ? "on" : "";
  if (key === "film") return row.has.film ? "on" : "";
  return row.has[key] ? "on" : "";
}

function studioStageStatus(row, episode) {
  const docs = row.studioDocs;
  const film = stageFiles(row, "film");
  const clips = row.flow.clips;
  const settings = stageFiles(row, "settings");
  const style = styleSources(row, episode);
  const assets = settings.filter(file => /^设定集\/[^/]+\/[^/]+\/资产(?:设定|合同)\.json$/.test(file.path)).length;
  return {
    script: docs["导演方案.md"] ? "已有导演方案" : row.has.script ? "已有剧本" : docs["剧本构思.md"] ? "已有构思" : stageFiles(row, "script").length ? "有开发资料" : "",
    style: row.flow.styleAdopted ? "已采用" : style.plan ? "已有方案" : style.master ? "已有母提示词" : style.files.length ? "有样张资料" : "",
    settings: assets ? `${assets} 项资产` : settings.length ? "有设定资料" : "",
    board: row.shots ? `${row.shots} 镜` : row.has.board ? "已有文字分镜" : stageFiles(row, "board").length ? "有分镜资料" : "",
    prompts: row.flow.deliveries.length ? "已有投送稿" : row.flow.masters.length ? (row.flow.pending ? "母稿待审阅" : "已有母稿") : row.has.vidp ? "已有视频词" : docs["配乐提示词.md"] ? "已有配乐词" : docs["生成分组表.md"] ? "已有分组" : row.has.imgp || episode?.imagePromptFiles?.length ? "已有图片词" : stageFiles(row, "prompts").length ? "有提示词资料" : "",
    film: row.has.film || row.flow.finals.length ? "已有成片" : row.has.cut ? "已有剪辑单" : clips.length ? `${clips.length} 段视频` : film.length ? "有相关文件" : "",
  };
}

function stageMeta(row, E) {
  const findings = row.review.must + row.review.should + row.review.could;
  const prompts = E ? (E.imagePrompts?.length || 0) + (E.videoPrompts?.length || 0) + (E.musicPrompts?.length || 0) + (E.promptFiles?.length || 0) + (E.imagePromptFiles?.length || 0) : null;
  return {
    "": "",
    script: row.has.script ? (E?.script ? `${E.script.scenes.length} 场` : "已写") : row.studioDocs?.["剧本构思.md"] ? "已有构思" : "未写",
    settings: row.has.settings ? (E?.settings ? `${E.settings.items.length} 项` : "已写") : "未写",
    board: row.has.board ? `${row.shots || "—"} 镜` : "未写",
    prompts: row.has.imgp || row.has.vidp ? (prompts != null ? `${prompts} 条` : "已写") : "未写",
    film: row.has.film ? fmt(row.cutSeconds || row.seconds) : row.has.cut ? "未渲染" : "未剪",
    review: row.has.review ? (findings ? `${findings} 条` : "已审") : "无",
  };
}

function episodeMenu(anchor) {
  closeMenus();
  const route = parseRoute(location.hash);
  const menu = document.createElement("div");
  menu.className = "menu";
  menu.id = "epMenu";
  menu.innerHTML = (S.series?.episodes || []).map((row) => `<a href="#/${esc(row.id)}/${esc(route.view)}" ${row.id === route.ep ? 'aria-current="true"' : ""}><span class="menu-id">${esc(row.id)}</span><span class="menu-t">${esc(row.title || "未命名")}</span>${pips(row)}</a>`).join("");
  const box = anchor.getBoundingClientRect();
  menu.dataset.css = `left:${Math.max(8, Math.min(box.left, innerWidth - 300))}px;top:${box.bottom + 6}px`;
  document.body.append(menu);
  applyCss(menu.parentNode);
}
const closeMenus = () => $$(".menu").forEach((menu) => menu.remove());

function pips(row) {
  return `<span class="pips" aria-hidden="true">${STAGES.map((stage) => `<i class="${stage.key === "review" ? (!row.has.review ? "" : reviewPassed(row) ? "on" : "warn") : row.has[stage.key] ? "on" : ""}"></i>`).join("")}</span>`;
}

/* ================================================================ shared bits */

function copyButton(text, key, label = "复制") {
  const done = key && S.copied.has(key);
  return `<button class="btn sm ${done ? "done" : ""}" type="button" data-copy="${esc(text)}" ${key ? `data-key="${esc(key)}"` : ""}>${icon(done ? "check" : "copy")}${done ? "已复制" : label}</button>`;
}
function askButton(ask, primary = true, label = "复制给助手") {
  if (!ask) return "";
  return `<button class="btn sm ${primary ? "primary" : ""}" type="button" data-agent-label="${esc(label.replace(/^复制(.+)审查指令$/, "审查$1"))}" data-copy="${esc(ask)}" data-copy-label="已复制，去对话里发送">${icon("copy")}${esc(label)}</button>`;
}
function agentIcon(label, ask) {
  const hint = "复制指令 · " + label;
  return `<button class="agent-copy" type="button" title="${esc(hint)}" aria-label="${esc(hint)}" data-agent-label="${esc(label)}" data-copy="${esc(ask)}" data-copy-label="已复制，可粘贴到 Agent 对话">${icon("copy")}</button>`;
}

function shotImageAction(row, shot) {
  const subject = [sceneShort(shot.scene), "第 " + shot.n + " 镜"].filter(Boolean).join(" · ");
  return agentIcon(`生成分镜图 · ${subject}`, `请为《${S.series.title}》${row.id} 的${subject}生成单镜参考图。按本镜文字分镜、已采用的视觉风格和对应资产处理构图与人物动作。`);
}

function mountAgentPrompts(view, row) {
  const launch = `<button type="button" class="agent-launch" aria-haspopup="dialog" aria-controls="agentPanel">${icon("assistant")}<span>助手指令</span></button>`;
  for (const host of [view, ...view.querySelectorAll("dialog.asset-drawer")]) {
    host.insertAdjacentHTML("beforeend", launch);
    host.lastElementChild.onclick = () => openAgentPrompts(host, row);
  }
}

function openAgentPrompts(host, row) {
  const panel = $("#agentPanel");
  const current = new Map();
  for (const button of host.querySelectorAll("[data-agent-label]")) {
    if (button.closest("dialog") !== host.closest("dialog") || button.closest("[hidden]")) continue;
    current.set(button.dataset.copy, button.dataset.agentLabel);
  }
  const project = "《" + S.series.title + "》";
  const route = parseRoute(location.hash);
  if (route.page === "overview" || route.page === "files" || (row && !route.view)) {
    current.set(`请梳理${project}${row ? row.id : ""}已保存的制作资料，列出已完成的阶段、缺少的交付物和接下来需要我决定的事项。`, "梳理制作进度");
  }
  const fileEpisode = ["file", "edit"].includes(route.page) && episodeName(route.q.get("path") || "");
  const activeRow = row || (fileEpisode && rowById(fileEpisode));
  const rows = activeRow ? [activeRow] : S.series.episodes;
  const choices = rows.map(r => ({row:r, next:nextFor(r)})).filter(item => item.next.ask).sort((a,b) => a.next.rank - b.next.rank);
  const entry = (label, ask, extra = "") => `<div class="agent-entry"><details><summary>${esc(label)}</summary><p>${esc(ask)}</p>${extra}</details>${agentIcon(label, ask)}</div>`;
  const workflow = choices.map(({row:r,next}) => entry((row ? "" : r.id + " · ") + next.text, next.ask,
    `${next.detail ? `<p class="muted small">${esc(next.detail)}</p>` : ""}<div class="agent-links"><a href="${esc(next.href)}">查看对应页面</a>${studioPreviewLink(r)}</div>`)).join("");
  panel.innerHTML = `<header><h2 id="agentTitle">助手指令</h2><button class="icon-btn" aria-label="关闭助手指令" autofocus>${icon("close")}</button></header>
    <p class="agent-hint">展开查看指令，点击复制后粘贴到 Agent 对话。</p>
    <div class="agent-body"><h3>流程下一步</h3>${workflow || '<p class="muted small">当前没有待办指令。</p>'}
    <h3>当前页面</h3>${[...current].map(([ask,label]) => entry(label,ask)).join("") || '<p class="muted small">当前内容没有专用指令。</p>'}</div>
    <output class="agent-status" role="status"></output>`;
  panel.querySelector("header button").onclick = () => panel.close();
  panel.onclick = event => {
    if (event.target === panel) {
      const box = panel.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) panel.close();
    } else if (event.target.closest("a")) panel.close();
  };
  panel.showModal();
}

/** Distance from a target value, stated without judging it: the profile gives the target, not a tolerance. */
function gapText(value, goal) {
  const d = Math.round((value - goal) * 10) / 10;
  return d === 0 ? "与目标相同" : `${d > 0 ? "多" : "少"} ${num(Math.abs(d))} 秒`;
}
const gap = (value, goal) => `<span class="status">${esc(gapText(value, goal))}</span>`;
function statusMark(ok, words = ["符合", "偏离"]) {
  return `<span class="status ${ok ? "ok" : "warn"}">${icon(ok ? "check" : "alert")}${ok ? words[0] : words[1]}</span>`;
}
function problemNotices(E) {
  return (E.problems || []).map((problem) => `<div class="notice" role="note">${icon("alert")}<span>${esc(problem)}</span></div>`).join("");
}
function editButton(path, at = "", label = "编辑原文", cls = "btn") {
  if (!path) return "";
  if (S.projects.find(item => item.id === S.project)?.kind === "studio") {
    return `<a class="${cls}" href="#/file?${esc(query({ path }))}">查看原文</a>`;
  }
  const back = (typeof location !== "undefined" && location.hash) || "#/";
  return `<a class="${cls}" href="#/edit?${esc(query({ path, ...(at ? { at } : {}), back }))}">${icon("edit")}${label}</a>`;
}
function missingView(row, what) {
  if (row.studioDocs) {
    const [title, content] = STUDIO_VIEWS[what] || ["提示词", "视频、图片与配乐提示词"];
    const populated = stageFiles(row, what).length > 0;
    const request = {script:"整理剧本构思", board:"准备文字分镜", settings:"整理资产设定", prompts:"规划提示词制作范围"}[what];
    const action = request ? agentIcon(request, `请为《${S.series.title}》的${row.base}${request}，结合已有资料列出所需上游内容与本次可完成的工作。`) : "";
    return `<div class="wrap" data-view="${what}"><div class="head"><div><h2>${title} ${action}</h2><div class="sub">${content}</div></div></div>${populated ? "" : '<p class="muted">当前项目尚无此阶段的文件。</p>'}</div>`;
  }
  const stage = { script: "剧本", settings: "视觉设定", board: "分镜", prompts: "提示词", film: "剪辑单", review: "审查意见" }[what];
  const ask = what === "film" ? `请为 ${row.id} 写剪辑单.md。` : what === "review" ? `请审查 ${row.id}。` : what === "prompts" ? `请为 ${row.id} 写图片提示词.md 和视频提示词.md。` : `请为 ${row.id} 写${stage}.md。`;
  return `<div class="wrap"><div class="empty"><h3>${esc(row.id)} 还没有${stage}</h3><p>在和助手的对话里开始这一步；写好后回到这里就能看到。</p><button class="btn primary" type="button" data-agent-label="编写${esc(stage)}" data-copy="${esc(ask)}" data-copy-label="已复制，去对话里发送">${icon("copy")}编写${esc(stage)}</button></div></div>`;
}
function rawFallback(E, path, heading) {
  return `<div class="wrap"><div class="head"><div><h2>${esc(heading)}</h2><div class="sub">按原文显示</div></div><div class="actions">${editButton(path)}</div></div>${problemNotices(E)}<div data-raw="${esc(path)}"><div class="loading">正在读取原文…</div></div></div>`;
}

function placeholderSVG(shot) {
  // A framing diagram: how much of a person this shot size shows.
  const sizes = { "远景": [0.22, 0.62], "全景": [0.42, 0.52], "中景": [0.9, 0.62], "中近景": [1.35, 0.72], "近景": [1.9, 0.82], "特写": [3.2, 1.02], "大特写": [5.4, 1.35] };
  const size = sizes[shot.scale];
  let figure;
  if (!size) {
    figure = shot.scale === "细节"
      ? '<rect class="ph-fig" x="27" y="62" width="36" height="36" rx="6" stroke-width="1.5"/><circle class="ph-dot" cx="45" cy="80" r="6"/>'
      : '<text x="45" y="84" text-anchor="middle" font-size="22">?</text>';
  } else {
    const [zoom, y] = size;
    figure = `<g class="ph-fig" transform="translate(45 ${(160 * y * 0.5 + 18).toFixed(1)}) scale(${zoom})" stroke-width="${(1.4 / zoom).toFixed(3)}"><circle cx="0" cy="-26" r="11"/><path d="M-24 22c0-17 10-30 24-30s24 13 24 30v60h-48z"/></g>`;
  }
  return `<svg class="ph" viewBox="0 0 90 160" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><rect class="ph-bg" width="90" height="160"/><path class="ph-edge" d="M0 0h90v160H0z"/>${figure}<text x="45" y="150" text-anchor="middle" font-size="9">${esc(shot.scale || "未写景别")}</text></svg>`;
}

/* ================================================================ episode context */

/** A still's 「运镜」 as the cut list writes it: 固定, or 推近 6%. */
const moveLabel = (cut) => (!cut.move || cut.move.kind === "固定" ? "固定" : cut.move.rate != null ? `${cut.move.kind} ${cut.move.rate}%/秒` : `${cut.move.kind} ${cut.move.amount}%`);

function context(E) {
  const shots = E.board?.shots || [];
  const cuts = E.cutlist?.cuts || [];
  const clipByShot = {};
  for (const cut of cuts) {
    if (!E.media.clips[cut.id]) continue;
    const targets = Array.isArray(cut.group_shots) && cut.group_shots.length ? cut.group_shots : cut.shot ? [cut.shot] : [];
    for (const shotId of targets) if (!clipByShot[shotId]) clipByShot[shotId] = { path: E.media.clips[cut.id], cut };
  }
  const promptByShot = Object.fromEntries((E.videoPrompts || []).map((prompt) => [prompt.shot, prompt]));
  return {
    E,
    shots,
    shot: Object.fromEntries(shots.map((shot) => [shot.id, shot])),
    total: shots.reduce((sum, shot) => sum + shot.sec, 0),
    cuts,
    cutTotal: E.cutlist?.seconds || 0,
    scenes: E.script?.scenes || [],
    findings: E.review?.findings || [],
    profile: S.series?.rhythm || null,
    target: target(),
    clipByShot,
    promptByShot,
    lines: lineShots(cuts),
    frame: (shot) => E.media.frames[shot.id] || null,
  };
}
const findingsFor = (C, id) => C.findings.filter((finding) => finding.targets.includes(id));
const placeOf = (C, sceneId) => C.scenes.find((scene) => scene.id === sceneId)?.place || "";

function thumb(C, shot, withSeconds = true) {
  const frame = C.frame(shot);
  const clip = C.clipByShot[shot.id];
  return `<div class="thumb">${frame ? `<img src="${esc(mediaUrl(frame))}" alt="${esc(shot.title)} 起始帧" loading="lazy">` : placeholderSVG(shot)}${clip ? `<span class="clip" title="已有素材">${fillIcon("play")}</span>` : ""}${withSeconds ? `<span class="sec">${esc(num(shot.sec))}s</span>` : ""}</div>`;
}

/* ================================================================ overview */

function aspectLabel(ratio) {
  const r = String(ratio || "").trim();
  if (!r) return "";
  const match = /^(\d+(?:\.\d+)?)\s*[:：/]\s*(\d+(?:\.\d+)?)$/.exec(r);
  if (!match) return `画幅 ${r}`;
  const w = Number(match[1]);
  const h = Number(match[2]);
  if (!(w > 0 && h > 0)) return `画幅 ${r}`;
  if (w < h) return `竖屏 ${r}`;
  if (w > h) return `横屏 ${r}`;
  return `方画幅 ${r}`;
}

function overviewCover() {
  const cover = S.series.cover;
  if (!cover) return "";
  return `<a class="cover-art" href="#/file?${esc(query({path:cover}))}" aria-label="查看作品封面">
    <img alt="作品封面" src="${esc(mediaUrl(cover))}"><span>${studioIcon("photo")}作品封面${studioIcon("arrow-up-right")}</span></a>`;
}

function plannedEpisodes(series) {
  if (!series) return 0;
  const planned = Number(series.format?.episode_count);
  return series.episodes.reduce((last, row) => Math.max(last, Number(row.id.slice(2))), Number.isSafeInteger(planned) && planned > 0 ? planned : 0);
}

function singleEpisode() {
  const series = S.series;
  return series && plannedEpisodes(series) === 1 && !series.episodes[0]?.legacy ? series.episodes[0] : null;
}

function viewOverview(singleData = null, q = new URLSearchParams()) {
  const series = S.series;
  const rows = series.episodes;
  const headings = studioProject() ? Object.values(STUDIO_VIEWS).map(([label]) => ({label})) : STAGES;
  const count = plannedEpisodes(series);
  const single = count === 1;
  const pageSize = 10;
  const pages = Math.max(1, Math.ceil(count / pageSize));
  const page = Math.max(1, Math.min(pages, Number.parseInt(q.get("page"), 10) || 1));
  const start = (page - 1) * pageSize;
  const byId = new Map(rows.map(row => [row.id, row]));
  const batch = Array.from({length: Math.min(pageSize, count - start)}, (_, index) => {
    const number = start + index + 1;
    const row = byId.get("EP" + String(number).padStart(3, "0"));
    return {number, row, cells: row && progressCells(row)};
  });
  const perEpisode = target();
  const [statusLabel] = creatorStatus(series.lifecycle, null, rows);
  const withStage = (key) => rows.filter((row) => row.has[key]).length;
  const cut = rows.filter((row) => row.has.film || row.has.cut).reduce((sum, row) => sum + (row.cutSeconds || 0), 0);
  const whole = perEpisode ? count * perEpisode : 0;
  const meta = [aspectLabel(series.format.aspect_ratio), single ? "" : `计划 ${count} 集`, singleData?.script?.scenes.length && `${singleData.script.scenes.length} 场`, singleData?.board?.shots.length && `${singleData.board.shots.length} 镜`, series.format.duration || (perEpisode ? `每集目标 ${perEpisode} 秒` : ""), series.format.type, series.format.medium, series.format.platform].filter(Boolean);
  const kpi = (label, value, of, unit) => `<div class="card kpi"><div class="k">${label}</div><div class="v">${value}<small>/ ${of} ${unit}</small></div><div class="bar"><i data-css="width:${of ? Math.min(100, (value / of) * 100) : 0}%"></i></div></div>`;
  const directorPlans = rows.flatMap(row => {
    const path = row.studioDocs?.["导演方案.md"] || S.files.find(file => episodeName(file.path) === row.id && file.path.endsWith("/导演方案.md"))?.path;
    if (!path) return [];
    const text = row.flow?.director || "";
    const excerpt = text.match(/^##[ \t]+(?:观众与叙事|导演意图)[ \t]*\r?\n\s*([^#|\s][^\n]*(?:\n(?![#|\s])[^\n]+)*)/m)?.[1];
    const label = rows.length > 1 ? row.id + " · 查看导演方案" : "查看导演方案";
    return [`<article class="card home-director">${excerpt ? `<p>${esc(excerpt)}</p>` : ""}<a href="#/file?${esc(query({path}))}">${esc(label)}</a></article>`];
  });
  const keyPaths = ["输入/创作需求.md", "项目开发/导演工作台.md", "项目开发/导演访谈.md", "项目开发/剧本构思.md",
    ...rows.map(row => row.studioDocs?.["剧本构思.md"]).filter(Boolean), "设定集/视觉风格.md", "设定集/资产登记.json"];
  const projectFiles = studioProject()
    ? keyPaths.map(path => S.files.find(file => file.path === path)).filter(Boolean)
    : (S.files || []).filter((file) => !episodeName(file.path) && creatorSection(file.path, S.status?.ownership));
  return `<div class="wrap" data-view="overview">
  <section class="hero">
    <div class="project-cover">
      ${overviewCover()}
      <div class="hero-t">
      <div class="eyebrow">${studioIcon("movie")} ${single ? "作品概况" : "全剧概况"} · ${esc(statusLabel)}</div>
      <h1>${esc(creatorTitle(series.title))}</h1>
      <div class="meta">${meta.map((item) => `<span>${esc(item)}</span>`).join("")}</div>
      </div>
    </div>
      ${single ? "" : `<div class="kpis">
        ${kpi("剧本", withStage("script"), count, "集")}
        ${kpi("分镜", withStage("board"), count, "集")}
        ${kpi("成片", withStage("film"), count, "集")}
        <div class="card kpi"><div class="k">${whole ? "已剪时长 / 全剧目标" : "已剪时长"}</div><div class="v">${fmt(cut)}${whole ? `<small>/ ${fmt(whole)}</small>` : ""}</div><div class="bar"><i data-css="width:${whole ? Math.min(100, (cut / whole) * 100) : 0}%"></i></div></div>
      </div>`}
  </section>

  ${singleData ? `<section class="ephome single-workflow"><div>${problemNotices(singleData)}${workflowPanel(rows[0],singleData)}</div></section>` : `<div class="section-t"><h3>${studioIcon("timeline")}分集进度</h3><span class="n">已建立 ${rows.length} 集 · 待建立 ${Math.max(0,count - rows.length)} 集</span>
    ${pages > 1 ? `<nav class="batch-nav" aria-label="分集翻页">${page > 1 ? `<a class="btn sm" href="#/?page=${page-1}">上一组</a>` : ""}
    <select aria-label="选择集数范围" id="episodeBatch">${Array.from({length:pages}, (_, i) => `<option value="${i+1}" ${page === i+1 ? "selected" : ""}>第 ${i*pageSize+1}–${Math.min(count,(i+1)*pageSize)} 集</option>`).join("")}</select>
    ${page < pages ? `<a class="btn sm" href="#/?page=${page+1}">下一组</a>` : ""}</nav>` : ""}</div>
  ${count ? `<div class="card matrix-wrap"><table class="matrix">
    <thead>
      <tr><th>集</th><th>集名</th>${headings.map(({label}) => `<th class="c">${esc(label)}</th>`).join("")}<th>时长 / 目标</th><th>下一步</th></tr>
    </thead>
    <tbody>${batch.map(({number, row, cells}) => {
      if (!row) return `<tr class="planned-row"><td>第 ${number} 集</td><td colspan="${headings.length + 3}">待建立</td></tr>`;
      const next = nextFor(row);
      const dur = row.cutSeconds || row.seconds;
      const dim = !cells.some(cell => cell.present || cell.pending) && !row.legacy;
      return `<tr data-go="#/${esc(row.id)}" data-episode="${esc(row.id)}" class="${dim ? "dim" : ""}"><td class="ep"><a href="#/${esc(row.id)}">${esc(row.id)}</a></td><td class="ttl">${esc(row.title || (row.legacy ? "旧版格式" : "未命名"))}</td>
      ${cells.map(({ label, dest, status, key, present, warn, pending, shared }) => {
        const title = esc(label + "：" + status);
        if (shared) return `<td><div class="cell"><a class="muted" href="#/${esc(row.id)}/${dest}" aria-label="${title}" title="${title}">${studioIcon("stack-2")}</a></div></td>`;
        const pip = `<span class="pip ${warn ? "warn" : pending ? "soft" : present ? "on" : ""}" title="${title}" data-stage="${esc(key)}" data-on="${present ? 1 : 0}">${warn ? icon("alert") : pending ? icon("clock") : present ? icon("check") : ""}<span class="sr-only">${title}</span></span>`;
        return `<td><div class="cell">${dest ? `<a href="#/${esc(row.id)}/${dest}" aria-label="${title}">${pip}</a>` : pip}</div></td>`;
      }).join("")}
      <td>${dur ? `<div class="dur"><span class="mono">${fmt(dur)}</span>${perEpisode ? `<span class="bar"><i data-css="width:${Math.min(100, (dur / (perEpisode * 1.25)) * 100)}%"></i><span class="tgt" data-css="left:80%"></span></span>` : ""}</div>` : '<span class="muted">—</span>'}</td>
      <td class="nextcell">${dim ? '<span class="muted">未开始</span>' : next.kind === "fix" ? `<b>${esc(next.text)}</b>` : esc(next.text)}</td></tr>`; }).join("")}</tbody>
  </table></div>
  <div class="ep-cards">${batch.map(({number, row, cells}) => {
    if (!row) return `<div class="planned-mobile">第 ${number} 集 <span>待建立</span></div>`;
    const next = nextFor(row); const dur = row.cutSeconds || row.seconds;
    return `<a class="card ep-card" href="#/${esc(row.id)}" data-episode="${esc(row.id)}"><div class="r1"><span class="ep">${esc(row.id)}</span><span class="ttl">${esc(row.title || "未命名")}</span>${row.review.must ? `<span class="revdot">${icon("alert")}${row.review.must} 必须改</span>` : reviewNeedsAttention(row) ? `<span class="revdot">${icon("alert")}${esc(row.reviewLabel || "待复核")}</span>` : ""}</div>
    <div class="segs" aria-hidden="true">${cells.filter(cell => !cell.shared).map(cell => `<i class="${cell.warn ? "warn" : cell.pending ? "soft" : cell.present ? "on" : ""}"></i>`).join("")}</div>
    <div class="r3"><span>${cells.filter(cell => cell.present).length}/${cells.filter(cell => !cell.shared).length} 项完成 · ${dur ? fmt(dur) : "—"}</span><span>${esc(next.kind === "done" ? "可以导出" : next.text)}</span></div></a>`; }).join("")}</div>` : `<div class="empty"><h3>还没有分集</h3><p>分集建立在「剧集/EP001」这样的文件夹里。</p></div>`}`}

  <div class="twocol">
    <section aria-label="导演"><div class="section-t"><h3>${studioIcon("script")}导演</h3></div>
      ${directorPlans.join("") || '<div class="empty"><p>暂无导演方案。</p></div>'}</section>
    <div><div class="section-t"><h3>${studioIcon("users")}人物</h3><span class="n">${single ? "来自作品设定" : "来自各集视觉设定"}</span></div>
      ${series.cast.length ? `<div class="card cast">${series.cast.map((person) => `<a class="person" href="#/${esc(person.ep)}/settings/${encodeURIComponent(settingKey("人物", person.name))}"><span class="tile">${esc(person.name[0] || "?")}</span><div><div class="pn">${esc(person.name)}</div><div class="pd">${esc(person.desc)}</div><div class="pd">${person.shots == null ? "项目人物设定" : esc(person.ep) + " · " + person.shots + " 镜"}</div></div></a>`).join("")}</div>` : '<div class="empty"><p>视觉设定写好后，人物会列在这里。</p></div>'}</div>
  </div>

  <div class="section-t"><h3>${studioIcon("folder")}项目文件</h3><span class="n">${studioProject() ? `共 ${S.files.filter(visibleAssetFile).length} 份` : `${projectFiles.length} 份`}</span><a class="more" href="#/files">全部文件 →</a></div>
  ${projectFiles.length ? `<div class="card files-list">${projectFiles.slice(0, 8).map(fileRow).join("")}</div>` : '<p class="muted small">项目层面还没有其他文件。</p>'}
</div>`;
}

function fileRow(file, showPath = false) {
  const kind = file.type === "media" ? "media" : "doc";
  const section = CONTENT_META[creatorSection(file.path, S.status?.ownership)]?.label || "";
  return `<a class="file-row" href="#/file?${esc(query({ path: file.path }))}">${icon(kind)}<span><div class="fn">${esc(fileLabel(file.path))}</div><div class="fk">${esc((showPath === true ? [file.path] : [episodeName(file.path), section]).filter(Boolean).join(" · "))}</div></span><span class="muted small">${file.type === "media" ? esc(formatBytes(file.size)) : ""}</span></a>`;
}

/* ================================================================ episode home */

function episodeWorkflow(row, E) {
  const h = row.has;
  const step = (key, name, state, detail = "") => ({key, name, state, detail});
  const stateOf = (complete, started) => complete ? "已完成" : started ? "进行中" : "未开始";
  const scenes = E.script?.scenes.length || 0;
  if (row.flow) {
    const f = row.flow;
    const stage = studioStageStatus(row, E);
    const scoped = plannedEpisodes(S.series) > 1 ? context(E) : null;
    const assets = (E.settings?.items || []).filter(item => !scoped || presence(scoped, item).length);
    const approved = assets.filter(item => item.record?.status === "assets_approved").length;
    const {complete, waiting} = boardProgress(row);
    return [
      step("script", "剧本与导演", stateOf(E.script && f.director.trim(), stage.script),
        [scenes && `${scenes} 场剧本`, f.director.trim() && "已有导演方案"].filter(Boolean).join(" · ")),
      step("board", "分镜", waiting ? "待审阅" : stateOf(complete, stage.board || stage.prompts),
        [row.shots && `${row.shots} 镜`, waiting ? `${f.masters.length} 份母稿待审阅` : stage.prompts].filter(Boolean).join(" · ")),
      step("style", "视觉风格", stateOf(f.styleAdopted, stage.style), stage.style),
      step("settings", "资产设定", stateOf(assets.length && approved === assets.length, plannedEpisodes(S.series) > 1 ? assets.length : stage.settings || assets.length),
        assets.length ? `${approved} / ${assets.length} 项已确认` : ""),
      step("film", "剪辑与成片", stateOf(E.media.film || f.finals.length, stage.film), stage.film),
    ];
  }
  return [
    step("script", "剧本", stateOf(h.script, false), scenes ? `${scenes} 场` : ""),
    step("settings", "视觉设定", stateOf(h.settings, false)),
    step("board", "分镜", stateOf(h.board, false), row.shots ? `${row.shots} 镜` : ""),
    step("prompts", "提示词", stateOf(h.imgp && h.vidp, h.imgp || h.vidp || E.promptFiles?.length)),
    step("film", "剪辑与成片", stateOf(h.film, h.cut), h.cut && !h.film ? "已有剪辑单" : ""),
    step("review", "审查", h.review && !reviewPassed(row, E.review) ? "待复核" : stateOf(h.review, false), E.review?.verdict),
  ];
}

function workflowPanel(row, E) {
  const workflow = episodeWorkflow(row, E);
  return `<div class="section-t"><h3>制作流程</h3><span class="n">${workflow.filter(step => step.state === "已完成").length} / ${workflow.length} 项已完成</span></div>
      <ol class="pipeline">${workflow.map(({key, name, state, detail}) => {
        const mark = state === "已完成" ? icon("check") : state === "未开始" ? "" : icon("clock");
        const tone = state === "已完成" ? "on" : state === "未开始" ? "" : "soft";
        return `<li><a class="pl-row" href="#/${esc(row.id)}/${key}"><span class="pip ${tone}" aria-hidden="true">${mark}</span><span class="nm">${esc(name)}</span><span class="go">${icon("right")}</span><span class="fx"><b>${state}</b>${detail ? " · " + esc(detail) : ""}</span></a></li>`;
      }).join("")}</ol>`;
}

function viewEpisode(row, E) {
  const C = context(E);
  const others = (S.files || []).filter((file) => episodeName(file.path) === row.id && !isStageDocument(file.path));
  const still = E.media.film && C.shots.map(shot => C.frame(shot)).find(Boolean);
  const filmPreview = E.media.film
    ? `<div class="poster"><video src="${esc(mediaUrl(E.media.film))}#t=0.5" ${still ? `poster="${esc(mediaUrl(still))}"` : ""} preload="metadata" muted playsinline aria-label="成片画面"></video><a class="btn primary play" href="#/${esc(row.id)}/film">${fillIcon("play")}播放成片 ${fmt(C.cutTotal || 0)}</a></div>`
    : "";
  return `<div class="wrap" data-view="episode"><div class="ephome">
    ${filmPreview}
    <div>
      <div class="head"><div><div class="eyebrow">${esc(row.id)}</div><h2 class="serif">${esc(row.title || "未命名")}</h2><div class="sub">${[C.scenes.length ? `${C.scenes.length} 场` : "", C.shots.length ? `${C.shots.length} 镜` : "", C.shots.length ? `${num(C.total)} 秒${C.target != null ? `（目标 ${C.target} 秒）` : ""}` : ""].filter(Boolean).join(" · ") || "还没有正文"}</div></div></div>
      ${problemNotices(E)}
      ${workflowPanel(row,E)}
      ${others.length ? `<div class="section-t"><h3>本集其他文件</h3><span class="n">${others.length} 份</span></div><div class="card files-list">${others.map(fileRow).join("")}</div>` : ""}
    </div></div></div>`;
}

function isStageDocument(path) {
  const parts = pathSegments(path);
  return parts.length === 3 && ["剧本.md", "视觉设定.md", "分镜.md", "图片提示词.md", "视频提示词.md", "剪辑单.md"].includes(parts[2]) || /-审查\.md$/.test(parts.at(-1) || "");
}

function viewLegacyEpisode(row) {
  const files = (S.files || []).filter((file) => episodeName(file.path) === row.id && creatorSection(file.path));
  return `<div class="wrap" data-view="episode"><div class="head"><div><div class="eyebrow">${esc(row.id)}</div><h2 class="serif">${esc(row.title || row.id)}</h2><div class="sub">这一集是旧版格式，按原文阅读</div></div></div>
    <div class="card files-list">${files.map(fileRow).join("") || '<p class="muted small">没有可读的文件。</p>'}</div></div>`;
}

function gauge(check, C) {
  const share = Boolean(check.share);
  const value = share ? pct(check.value) : num(check.value);
  const goal = share ? pct(check.goal) : `${num(check.goal)} 秒`;
  let max, fill, zone, tick, foot;
  if (check.key === "seconds") {
    max = check.goal * 1.3; fill = check.value / max; zone = [check.goal * 0.9 / max, check.goal * 1.1 / max]; tick = check.goal / max;
    const diff = check.value - check.goal;
    foot = `${diff >= 0 ? "比目标多" : "比目标少"} ${num(Math.abs(diff))} 秒（绿区为 ±10% 参考带）`;
  } else if (check.key === "avg") {
    max = Math.max(check.goal * 2, check.value * 1.2); fill = check.value / max; zone = [(check.goal - 0.5) / max, (check.goal + 0.5) / max]; tick = check.goal / max;
    foot = `当前平均每镜 ${num(check.value)} 秒（绿区为 ±0.5 秒参考带）`;
  } else if (check.key === "close") {
    fill = check.value; zone = [check.goal, 1]; tick = check.goal;
    foot = `${C.E.metrics.closeCount || 0} / ${C.shots.length} 镜；${C.E.metrics.unsized} 镜没写景别`;
  } else {
    fill = check.value; zone = [0, check.goal]; tick = check.goal;
    foot = "按实际念出声的字数算；[OS] 画外对白不计入旁白";
  }
  const clamp = (x) => Math.max(0, Math.min(100, x * 100));
  return `<div class="card gauge" data-gauge="${check.key}" ${check.ok == null ? "" : ` data-ok="${check.ok ? 1 : 0}"`}><div class="k"><span>${check.label}</span>${check.ok == null ? gap(check.value, check.goal) : statusMark(check.ok)}</div>
    <div class="v">${value}<small>${share ? "" : "秒 · "}${check.rule} ${goal}</small></div>
    <div class="bullet" role="img" aria-label="${esc(`${check.label} ${value}，${check.rule} ${goal}`)}"><span class="zone" data-css="left:${clamp(zone[0])}%;width:${clamp(zone[1]) - clamp(zone[0])}%"></span><span class="fill" data-css="width:${clamp(fill)}%"></span><span class="tick" data-css="left:${clamp(tick)}%"></span></div>
    <div class="foot">${esc(foot)}</div></div>`;
}

/* ================================================================ script */

const scriptCueLabels = { dialogue: "对白", VO: "旁白 VO", OS: "画外对白 OS", SFX: "音效 SFX", screen: "画面文字" };

function scriptCueKind(block) {
  if (block.tag === "画面文字") return "screen";
  if (["VO", "OS", "SFX"].includes(block.tag)) return block.tag;
  if (block.k !== "line") return "";
  if (/^(字幕|画面文字|片名)$/.test(block.who)) return "screen";
  if (/^(音效|SFX)$/i.test(block.who)) return "SFX";
  if ([block.who, block.paren].some(value => /^(旁白|内心独白|V\.?O\.?)$/i.test(value))) return "VO";
  if ([block.who, block.paren].some(value => /^(画外|画外音|画外对白|O\.?S\.?)$/i.test(value))) return "OS";
  return "dialogue";
}

function cueLabel(kind) {
  return `<span class="cue-label">${scriptCueLabels[kind]}</span>`;
}

function scriptAction(text) {
  // Mark explicit cues in prose while keeping the surrounding action in place.
  const cues = /(?:字幕|片名)[：: ]*[“「《][^”」》\n]+[”」》]|(?:快门|铃|钟|喇叭|警报|汽笛)声|快门响(?:了)?|咔嚓/g;
  let offset = 0;
  let html = "";
  for (const match of text.matchAll(cues)) {
    const kind = /^(?:字幕|片名)/.test(match[0]) ? "screen" : "SFX";
    html += esc(text.slice(offset, match.index));
    html += `<span class="inline-cue" data-cue="${kind}">${cueLabel(kind)}${esc(match[0])}</span>`;
    offset = match.index + match[0].length;
  }
  return `<p class="blk action">${html}${esc(text.slice(offset))}</p>`;
}

function scriptBlock(b, sceneId, index, selectedLine = null, mark = () => "") {
    if (b.k === "action") return scriptAction(b.text);
    const kind = scriptCueKind(b);
    if (["dialogue", "VO", "OS"].includes(kind)) {
      const id = `dlg-${sceneId}-${index}`;
      return `<div class="dlg" data-cue="${kind}" id="${esc(id)}" ${selectedLine === id ? 'data-selected="true"' : ""} data-line="${esc(b.text)}"><div class="who">${cueLabel(kind)}${esc(b.who || "")}${mark(b.text)}</div>${b.paren ? `<div class="paren">（${esc(b.paren)}）</div>` : ""}<div class="said">${esc(b.text)}</div></div>`;
    }
    if (kind === "screen" || kind === "SFX") {
      return `<div class="script-note" data-cue="${kind}" data-line="${esc(b.text)}">${cueLabel(kind)} <span>${esc(b.text)}</span>${mark(b.text)}</div>`;
    }
    return `<div class="sfx" data-line="${esc(b.text)}"><span class="tag">${esc(b.tag)}</span><span>${esc(b.text)}</span></div>`;
  }

function viewScript(row, E, arg, q) {
  if (!row.has.script && row.studioDocs?.["导演方案.md"]) {
    return rawFallback(E, E.docs["导演方案.md"], "导演方案");
  }
  if (!row.has.script && row.studioDocs?.["剧本构思.md"]) return rawFallback(E, row.studioDocs["剧本构思.md"], "剧本构思");
  if (!row.has.script) {
    if (row.studioDocs && stageFiles(row, "script").length) return '<div class="wrap" data-view="script"><div class="head"><h2>剧本开发资料</h2></div></div>';
    return missingView(row, "script");
  }
  if (!E.script) return rawFallback(E, E.docs["剧本.md"], "剧本");
  const C = context(E);
  const speakers = new Map();
  const lineId = (sceneId, index) => `dlg-${sceneId}-${index}`;
  const dialogueByScene = C.scenes.map((scene) => {
    const lines = [];
    scene.blocks.forEach((b, index) => {
      const kind = scriptCueKind(b);
      if (!["dialogue", "VO", "OS"].includes(kind)) return;
      const id = lineId(scene.id, index);
      if (b.who) {
        if (!speakers.has(b.who)) speakers.set(b.who, { scene: scene.id, line: id, count: 0 });
        speakers.get(b.who).count++;
      }
      lines.push({ id, who: b.who, kind, text: b.text });
    });
    return lines;
  });
  const speaker = speakers.has(q.get("speaker")) ? q.get("speaker") : "";
  const selectedLine = q.get("line");
  const scriptHref = `#/${encodeURIComponent(row.id)}/script`;
  const shotsIn = (id) => C.shots.filter((shot) => shot.scene === id);
  const mark = (text) => {
    const shot = lineShot(C.lines, text);
    return shot ? `<a class="shotref" href="#/${esc(row.id)}/board/${esc(shot)}" title="在第 ${esc(sceneShort(shot))} 镜">${icon("film")}${esc(sceneShort(shot))}</a>` : "";
  };
  const sceneFindings = row.studioDocs ? [] : C.findings.filter((finding) => finding.targets.some((id) => /SC\d+$/.test(id)));
  return `<div class="wrap" data-view="script">${problemNotices(E)}<div class="script">
    <aside class="rail left">
      ${speakers.size ? `<nav class="script-speakers" aria-label="按角色筛选台词"><a href="${scriptHref}" ${!speaker ? 'aria-current="true"' : ""}>全部角色</a>${[...speakers].map(([who, first]) => `<a href="${scriptHref}/${encodeURIComponent(first.scene)}?${esc(query({ speaker: who, line: first.line }))}" ${speaker === who ? 'aria-current="true"' : ""}>${esc(who)} <small>${first.count}</small></a>`).join("")}</nav>` : ""}
      <nav class="script-index" aria-label="场次与台词"><h4>场次与台词</h4>
      ${C.scenes.map((scene, index) => {
        const shots = shotsIn(scene.id);
        const lines = dialogueByScene[index].filter((line) => !speaker || line.who === speaker);
        if (speaker && !lines.length) return "";
        const sceneHref = `${scriptHref}/${encodeURIComponent(scene.id)}`;
        return `<section class="index-scene"><a class="scene-link" href="${sceneHref}${speaker ? `?${esc(query({speaker}))}` : ""}" ${arg === scene.id ? 'aria-current="true"' : ""}><div class="id">${esc(sceneShort(scene.id))}</div><div class="pl">${esc(scene.place)}</div><div class="m">${esc(scene.space)} · ${esc(scene.time)}${shots.length ? ` · ${shots.length} 镜 · ${num(shots.reduce((sum, shot) => sum + shot.sec, 0))} 秒` : ""}</div></a>
          ${lines.length ? `<div class="scene-lines">${lines.map((line) => {
            const params = speaker ? { line: line.id, speaker } : { line: line.id };
            return `<a class="index-line" href="${sceneHref}?${esc(query(params))}" ${selectedLine === line.id ? 'aria-current="location"' : ""}><strong data-cue="${line.kind}">${esc(line.who || scriptCueLabels[line.kind])}${line.who && line.kind !== "dialogue" ? ` · ${scriptCueLabels[line.kind]}` : ""}</strong><span>${esc(line.text)}</span></a>`;
          }).join("")}</div>` : '<span class="silent-scene">本场无台词</span>'}</section>`;
      }).join("")}</nav>
    </aside>
    <article class="page" aria-label="剧本">
      <div class="page-bar"><span class="mono">剧本.md</span><span>· 按剧本格式排版</span><span class="actions">${editButton(E.docs["剧本.md"], "", "编辑原文", "btn sm")}</span></div>
      <h1>${esc(E.script.title || row.title || row.id)}</h1>
      ${C.scenes.map((scene) => `<div class="slug" id="${esc(scene.id)}"><span class="id">${esc(sceneShort(scene.id))}</span><span class="pl">${esc(scene.space)} · ${esc(scene.place)} · ${esc(scene.time)}</span>${row.studioDocs ? agentIcon("审阅剧本 · " + sceneShort(scene.id), `请用作品审查 Skill 审阅《${S.series.title}》${row.id} 剧本的${sceneShort(scene.id)}（${scene.place}），检查戏剧行动、台词和场次衔接，给出依据与建议，将报告保存到「审查/${row.id}/剧本/」。`) : ""}${shotsIn(scene.id).length ? `<a class="go btn sm ghost" href="#/${esc(row.id)}/board?scene=${esc(scene.id)}">${shotsIn(scene.id).length} 镜 ${icon("right")}</a>` : ""}</div>${scene.blocks.map((b, index) => scriptBlock(b, scene.id, index, selectedLine, mark)).join("")}`).join("")}
    </article>
    ${sceneFindings.length ? `<aside class="rail right"><div><h4>本剧本的审查意见</h4>${sceneFindings.map((finding) => `<a class="card rail-card" href="#/${esc(row.id)}/review/${esc(finding.id)}"><span class="tag ${finding.sev}">${SEVERITY_LABEL[finding.sev]}</span><div class="t">${esc(finding.title)}</div></a>`).join("")}</div></aside>` : ""}</div></div>`;
}

/* ================================================================ storyboard */

function stripHTML(C, selected, keep) {
  const bars = C.shots.map((shot) => {
    const rung = SCALE_RUNG[shot.scale];
    const on = !keep || keep(shot);
    const tip = `${shot.title} · ${num(shot.sec)}s · ${shot.scale || "未写景别"}`;
    return `<button class="sb ${rung ? `s${rung}` : "unsized"} ${selected === shot.id ? "sel" : ""} ${on ? "" : "dim"}" type="button" data-css="flex-grow:${Math.max(0.2, shot.sec)}" data-shot="${esc(shot.id)}" data-tip-b="${esc(shot.n)}" data-tip="${esc(tip)}" aria-label="${esc(`${shot.n} ${tip}`)}">${shot.close ? '<span class="cl"></span>' : ""}${esc(String(Number(shot.n) || shot.n))}</button>`;
  }).join("");
  const total = C.total || 1;
  const scenes = [];
  let acc = 0;
  let last = null;
  for (const shot of C.shots) { if (shot.scene !== last) { scenes.push([shot.scene, acc]); last = shot.scene; } acc += shot.sec; }
  const ticks = [];
  const step = total > 120 ? 20 : total > 35 ? 10 : 5;
  for (let x = 0; x < total - step / 3; x += step) ticks.push(`<span data-css="left:${(x / total) * 100}%">${x}s</span>`);
  ticks.push(`<span data-css="left:100%">${num(C.total)}s</span>`);
  const goal = C.target;
  return `<div class="strip"><div class="strip-scenes">${scenes.map(([id, x], i) => `<span data-css="left:${(x / total) * 100}%;width:${(((scenes[i + 1]?.[1] ?? total) - x) / total) * 100}%">${esc(sceneShort(id) || "未写场次")}<em> ${esc(placeOf(C, id))}</em></span>`).join("")}</div>
    <div class="strip-bars">${bars}</div>
    ${goal && goal <= total ? `<div class="strip-target" data-css="left:${(goal / total) * 100}%"><b>目标 ${goal}s</b></div>` : ""}
    <div class="strip-axis">${ticks.join("")}</div></div>
    <div class="legend">${[["远景/全景", 1], ["中景", 2], ["中近景", 3], ["近景", 4], ["特写/细节", 5], ["大特写", 6]].map(([label, rung]) => `<span><i class="s${rung}"></i>${label}</span>`).join("")}<span><i class="hatch"></i>未写景别</span><span><span class="cl-key"></span>顶部短线 = 近景类</span></div>`;
}

function soundFlags(C, shot) {
  const cut = C.cuts.find((item) => item.shot === shot.id || (Array.isArray(item.group_shots) && item.group_shots.includes(shot.id)));
  const flags = [];
  if (cut?.subs.length || /台词|对白|一句|VO|OS/.test(shot.sound)) flags.push(`<span class="flag" title="有台词">${icon("voice")}台词</span>`);
  if ((shot.screenText && !/^无/.test(shot.screenText)) || cut?.texts.length) flags.push(`<span class="flag" title="有画面文字">${icon("text")}画面文字</span>`);
  if (cut?.sfx.length) flags.push(`<span class="flag" title="有音效">${icon("sfx")}音效</span>`);
  return flags.join("");
}

/** 场景站位: the staging a scene's shots inherit, shown as written. */
function blockingRows(block) {
  return `<dl class="blocking-dl">${block.rows.map(([key, value]) => `<dt>${esc(key)}</dt><dd>${esc(value)}</dd>`).join("")}</dl>`;
}

function blockingHTML(blocks) {
  if (!blocks.length) return "";
  return `<div class="blocking" id="boardBlocking">${blocks.map((block) => `<section class="card blocking-card" data-scene="${esc(block.scene)}"><h3>场景站位 · ${esc(sceneShort(block.scene))}${block.place ? ` ${esc(block.place)}` : ""}</h3>${blockingRows(block)}</section>`).join("")}</div>`;
}

function readBoardGroups(text, base, paths, clipPaths) {
  let columns = null;
  const groups = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim().startsWith("|")) { columns = null; continue; }
    const cells = line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map(cell => cell.trim());
    const shotCol = cells.findIndex(cell => /^(原镜号|原镜与全片区间|覆盖镜号|镜号)$/.test(cell));
    if (shotCol >= 0) {
      columns = { shot: shotCol, item: cells.findIndex(cell => /^(条目|生成组与模型投送稿|生成组|分组)$/.test(cell)), mode: cells.indexOf("方式"), seconds: cells.indexOf("秒"), reason: cells.indexOf("分组理由"), scene: cells.indexOf("场") };
      continue;
    }
    if (!columns || columns.item < 0 || /^[\s:|-]+$/.test(line)) continue;
    const label = cells[columns.item]?.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
    const range = cells[columns.shot]?.split(/[·｜|]/)[0].trim();
    if (!label || !range) continue;
    const links = [...line.matchAll(/\[[^\]]*\]\(<?([^)>]+)>?\)/g)].map(m => base + "/" + m[1].replace(/^\.\//, ""));
    const files = [...new Set(links.filter(path => paths.has(path)))];
    const videos = [...new Set(links.filter(path => clipPaths.has(path)))];
    groups.push({label, range, files, videos, seconds: Number(cells[columns.seconds]) || 0, reason: cells[columns.reason] || "", sceneNumber: cells[columns.scene] || "", edit: cells[columns.mode] === "剪辑"});
  }
  return groups;
}

function groupShots(range, shots) {
  const normalize = n => shotKey(n) || String(n).trim().replace(/^第\s*|\s*镜$/g, "").replace(/^0+(?=\d)/, "");
  const numbers = shots.map(shot => normalize(shot.n));
  const members = new Set();
  for (const token of range.split(/[、，,；;]/)) {
    const value = normalize(token);
    const exact = numbers.indexOf(value);
    if (exact >= 0) { members.add(shots[exact].id); continue; }
    const pair = value.split(/\s*(?:至|到|[–—~～])\s*|(?<=^\d+)-(?=\d+$)/);
    if (pair.length !== 2) continue;
    const start = numbers.indexOf(normalize(pair[0])), end = numbers.indexOf(normalize(pair[1]));
    if (start >= 0 && end >= start) shots.slice(start, end + 1).forEach(shot => members.add(shot.id));
  }
  return shots.filter(shot => members.has(shot.id));
}

function scenePromptGroups(row, E, C) {
  const prompts = new Map((E.videoPrompts || []).map(prompt => [prompt.id, prompt]));
  const members = new Map((E.videoGroups || []).map(group => [group.id, group.members]));
  const groups = row.flow.groups.length
    ? row.flow.groups.map(group => ({...group, shots:groupShots(group.range, C.shots)}))
    : videoCopyUnits(row, E).map(unit => {
      const shots = (members.get(unit.id) || [unit.id]).map(id => C.shot[prompts.get(id)?.shot]).filter(Boolean);
      return {label: [unit.id, unit.title].filter(Boolean).join(" · "), range: shots.map(shot => shot.n).join("、"), shots, files: [], text: unit.text};
    });
  // Explicit group-table links take priority. Otherwise use the exact production unit ID.
  const unitId = name => name.trim().split(/[ ·_./]/)[0].toUpperCase();
  return groups.map(group => {
    if (group.videos?.length) return group;
    const id = unitId(group.label);
    const videos = row.flow.clips.filter(file =>
      pathSegments(file.path.slice(row.base.length + 1)).slice(2).some(part => unitId(part) === id)
    ).map(file => file.path);
    return {...group, videos};
  });
}

function boardVideoCard(group, href) {
  const [video] = group.videos;
  const status = video ? "视频已取回" : group.edit ? "后期剪辑" : "视频未取回";
  const frame = video ? `<video src="${esc(mediaUrl(video))}#t=0.1" muted playsinline preload="metadata" aria-hidden="true"></video><span class="preview-play">${icon("play")}</span>`
    : `${icon("film")}<span>${status}</span>`;
  return `<a class="card group-preview" href="${href}" aria-label="${esc(group.label)} · ${status} · 查看提示词">
    <span class="group-preview-frame">${frame}</span><span class="group-preview-caption"><b>${esc(group.label)}</b><small>第 ${esc(group.range)} 镜 · 查看提示词</small></span></a>`;
}

function boardGroupDrawer(row, E, groups, q, closeHref) {
  const selected = q.get("group");
  if (!selected) return "";
  let title, content;
  if (selected === "library") {
    title = "全片提示词";
    content = viewPrompts(row, E, q.get("tab"), q);
  } else {
    const group = groups.find(g => g.label === selected);
    if (!group) return "";
    title = group.label;
    const videoArea = group.videos.map((path, index) => `<figure class="group-player"><video src="${esc(mediaUrl(path))}" aria-label="${esc(title)} 视频 ${index + 1}" controls playsinline preload="metadata"></video>${group.videos.length > 1 ? `<figcaption>${esc(pathSegments(path).at(-1))}</figcaption>` : ""}</figure>`).join("");
    content = videoArea + `<p class="muted small">第 ${esc(group.range)} 镜 ${!group.edit ? agentIcon("整理视频提示词 · " + group.label, `请为《${S.series.title}》${row.id} 的 ${group.label} 核对分镜、已有母稿及参考素材，并整理本组的视频提示词。`) : ""}</p>` + group.files.map(path =>
      `<section><h4>${path.includes("/模型投送稿/") ? "模型投送稿" : "视频提示词母稿"}</h4><div data-kind="asset-prompt" data-raw="${esc(path)}">正在读取…</div></section>`).join("");
    if (group.text) content += `<div class="asset-prompt-box"><div class="asset-prompt-bar">视频提示词${copyButton(group.text)}</div><pre class="asset-prompt-text">${esc(group.text)}</pre></div>`;
    if (!group.files.length && !group.text) content += group.edit ? "本镜由剪辑制作。" : "分组已记录，尚无关联的提示词文件。";
  }
  return `<dialog class="asset-drawer board-drawer${selected === "library" ? "" : " group-drawer"}" aria-label="${esc(title)}"><header><h3>${esc(title)}</h3><a class="icon-btn" data-return autofocus href="${closeHref}" aria-label="关闭提示词">${icon("close")}</a></header><div class="asset-drawer-content">${content}</div></dialog>`;
}

function studioPreview(row, E) {
  const f = row.flow, base = "#/" + encodeURIComponent(row.id);
  const shots = E.board?.shots || [];
  const scenes = [...new Set(shots.map(s => s.scene).filter(Boolean))].map(id =>
    E.script?.scenes.find(s => s.id === id) || {id, place:""});
  const next = scenes.find(scene => !f.boards.some(file => shots.some(s =>
    s.scene === scene.id && sceneMatches(file.path, s)))) || scenes[0];
  const label = next ? [sceneShort(next.id), next.place].filter(Boolean).join(" · ") : "";
  const firstShot = E.board?.shots?.[0];
  const section = (title, files) => files.length ? `<div class="section-t"><h3>${title}</h3><span class="n">${files.length} 张</span></div>
    <div class="style-gallery">${files.map(file => `<a class="card style-example" href="#/file?${esc(query({path:file.path}))}"><img class="style-sample" loading="lazy" src="${esc(mediaUrl(file.path))}" alt="${esc(fileLabel(file.path))}"><span>${esc(pathSegments(file.path).slice(-2,-1)[0])} · ${esc(file.name.replace(/\.[^.]+$/, ""))}</span></a>`).join("")}</div>` : "";
  return `<div class="wrap" data-view="board"><div class="head"><h2>分镜画面预览</h2><div class="actions"><a class="btn" href="${base}/board">查看文字分镜</a></div></div>
    <div class="workflow-actions">${label ? askButton(`为《${S.series.title}》${row.id} 的${label}按文字分镜生成草图故事板。`, false, `按场预览 · ${label}`) : ""}
    ${firstShot ? askButton(`我想为《${S.series.title}》${row.id} 单独生成一镜，请先让我指定镜号。`, false, "指定单镜") : ""}
    ${scenes.length > 1 ? askButton(`为《${S.series.title}》${row.id} 全部 ${scenes.length} 场按场生成草图故事板。`, false, "全片故事板") : ""}
    <a class="btn primary" href="${base}/prompts/video">进入视频分组与提示词</a></div>
    ${section("按场故事板", f.boards)}${section("单镜参考图", f.singles)}
    ${!f.boards.length && !f.singles.length ? '<p class="muted">尚无预览图。可以按文字分镜规划制作方式。</p>' : ""}</div>`;
}

function studioPromptPhases(row) {
  const f = row.flow, docs = row.studioDocs, base = "#/" + encodeURIComponent(row.id);
  const fileList = paths => paths.length ? `<div class="card files-list">${paths.map(path => fileRow({path, type:"text"})).join("")}</div>` : "";
  const groupPath = docs["生成分组表.md"] || docs["视频提示词.md"];
  const phase = (title, status, paths, actions) => `<section class="workflow-phase"><h3>${title}</h3><p>${esc(status)}</p>${fileList(paths)}<div class="workflow-actions">${actions}</div></section>`;
  const groupAction = f.grouped ? askButton(`按《${S.series.title}》${row.id} 现有分组${f.adopted ? "" : "确认后"}编写视频母稿。`, false, "按分组写母稿")
    : askButton(`为《${S.series.title}》${row.id} 按动作、对白衔接、参考素材及模型时长规划视频分组，每组最多30秒，先交分组建议。`, false, "查看分组建议") + askButton(`为《${S.series.title}》${row.id} 按原镜序逐镜编写视频母稿。`, false, "逐镜写母稿");
  const draftStatus = f.masters.length ? [`${f.masters.length} 份母稿${f.pending ? "待审阅" : ""}`, f.groupCounts].filter(Boolean).join(" · ") : "尚无独立母稿文件";
  return phase("视频制作分组", f.adopted ? "分组已采用" : f.grouped ? "已有分组记录" : "可按连续动作合拍，也可单镜生成", groupPath ? [groupPath] : [], f.masters.length ? "" : groupAction)
    + phase("视频提示词母稿", draftStatus, f.masters,
      f.masters.length ? askButton(`请用刘Sir工作室的视频提示词 Skill 继续《${S.series.title}》的${row.base}，确认本次组号和目标模型后，将已有母稿适配为模型投送稿。`, false, "准备模型投送稿") : "")
    + phase("模型投送稿", f.deliveries.length ? `已保存 ${f.deliveries.length} 份投送稿` : f.modelPending ? "目标模型待定 · 待制作投送稿" : "尚无模型投送稿", f.deliveries,
      `<a class="btn sm" href="${base}/film?phase=production">进入视频生成与回看</a>`)
    + (docs["配乐提示词.md"] ? phase("配乐提示词", "按音乐区间编写", [docs["配乐提示词.md"]], "") : "");
}

function shotKey(value) {
  return /^(?:第\s*|镜头?\s*)?0*(\d+[a-z]?)\s*镜?$/i.exec(String(value).trim())?.[1].toUpperCase() || "";
}

function sceneMatches(path, shot) {
  return pathSegments(path).slice(0,-1).some(dir => {
    const id = dir.split("_")[0];
    const code = /^SC?0*(\d+)$/i.exec(id);
    return id === shot.scene || id === sceneShort(shot.scene) ||
      (code && "SC" + code[1].padStart(2, "0") === shot.sceneKey);
  });
}

function singleMatches(file, shot) {
  const parts = file.path.split("/制作成果/分镜参考图/").pop().split("/");
  const name = parts.pop().split(/[_.]/)[0];
  if (parts.some(d => /^SC?\d+($|_)|^第.+[场段]($|_)/i.test(d)) && !sceneMatches(file.path, shot)) return false;
  return [...parts, name].some(id => id === shot.id || (shotKey(id) && shotKey(id) === shotKey(shot.n)));
}

function boardPanelLayout(text) {
  const number = value => ({一:1, 二:2, 两:2, 三:3, 四:4, 五:5, 六:6, 七:7, 八:8, 九:9, 十:10})[value] || Number(value);
  const grid = /([一二两三四五六七八九十\d]+)\s*列\s*([一二两三四五六七八九十\d]+)\s*行/.exec(text);
  const across = grid || /(\d+)\s*[×xX]\s*(\d+)/.exec(text);
  const range = /第?\s*(\d+)\s*[-–—~～至]\s*(\d+)\s*格依次对应原镜\s*(\d+)\s*[-–—~～至]\s*(\d+)/.exec(text);
  if (!across) return null;
  if (!range) {
    const cells = {};
    const columns = number(across[1]), rows = number(across[2]);
    for (const m of text.matchAll(/^[#*\s-]*第\s*(\d+)\s*格[ ·：:　]*镜\s*(\d+[a-z]?)/gim)) {
      if (+m[1] > 0 && +m[1] <= columns * rows) cells[shotKey(m[2])] ??= Number(m[1])-1;
    }
    return Object.keys(cells).length ? {columns, rows, cells} : null;
  }
  const columns = number(across[1]), rows = number(across[2]);
  const [firstCell, lastCell, firstShot, lastShot] = range.slice(1).map(Number);
  if (!(columns > 0 && rows > 0 && firstCell > 0 && lastCell <= columns * rows && firstShot <= lastShot && lastShot - firstShot === lastCell - firstCell)) return null;
  return {columns, rows, firstCell, firstShot, lastShot};
}

function studioShotImage(row, C, shot) {
  const number = shotKey(shot.n);
  const chosen = shot.production;
  const singles = row.flow.singles.filter(file => singleMatches(file, shot));
  const pinned = chosen?.reference;
  const direct = singles[0]?.path || (pinned && S.fileIndex.has(pinned) ? pinned : null) || C.frame(shot);
  if (direct) {
    const hint = pinned === direct ? "制作计划用图" : pinned ? "最新预览 · 制作用图另见镜头详情" : "最新预览";
    return `<img src="${esc(mediaUrl(direct))}" alt="第 ${esc(number)} 镜参考图" title="${esc(hint)} · ${esc(direct)}" loading="lazy">`;
  }
  let panel = chosen?.panel;
  const pages = row.flow.boards.filter(file => sceneMatches(file.path, shot));
  {
    const matches = [];
    for (const file of pages) {
      const layout = file.panelLayout;
      if (!layout) continue;
      const index = layout.cells ? layout.cells[number] :
        /^\d+$/.test(number) && +number >= layout.firstShot && +number <= layout.lastShot
          ? layout.firstCell - 1 + Number(number) - layout.firstShot : undefined;
      if (index != null) matches.push({...layout, index, path:file.path});
    }
    // A manual cell mapping wins for its page. Newer mapped pages can be previewed.
    if (panel && !S.fileIndex.has(panel.path)) panel = null;
    if (matches.length && (!panel || newestFirst(S.fileIndex.get(matches[0].path), S.fileIndex.get(panel.path)) < 0)) {
      panel = matches[0];
    }
  }
  if (!panel) return `<span class="shot-empty">${pages.length ? "故事板未匹配格序" : "暂无分镜图"}</span>`;
  const {columns, rows, index:cell} = panel;
  // Crop the printed margins inside the documented cell; keep the image's natural proportions.
  const x = (cell % columns + .025) / columns, y = (Math.floor(cell / columns) + .10) / rows;
  const w = .95 / columns, h = .80 / rows;
  return `<span class="sheet-window"><img src="${esc(mediaUrl(panel.path))}" alt="第 ${esc(number)} 镜故事板草图" loading="lazy" data-panel-width="${w}" data-panel-height="${h}" data-css="width:${100/w}%;left:${-100*x/w}%;top:${-100*y/h}%"></span>`;
}

function sizeBoardPanels(root) {
  for (const image of root.querySelectorAll("img[data-panel-width]")) {
    const fit = () => {
      if (!image.naturalWidth) return;
      const ratio = image.naturalWidth * Number(image.dataset.panelWidth) / (image.naturalHeight * Number(image.dataset.panelHeight));
      image.parentElement.style.aspectRatio = String(ratio);
      image.parentElement.style.width = Math.min(100, ratio / (16/9) * 100) + "%";
    };
    if (image.complete) fit();
    else image.addEventListener("load", fit, {once:true});
  }
}

// Only attach director notes that explicitly name this scene in a heading, label or table row.
function sceneDirectorSections(markdown, scene) {
  const number = text => {
    const value = text.replace(/^第|场$/g, "").replace(/^(?:EP\d+-)?SC?/i, "");
    if (/^\d+$/.test(value)) return Number(value);
    if (!/^[一二三四五六七八九十]+$/.test(value)) return null;
    const digits = "零一二三四五六七八九";
    const [tens, ones] = value.split("十");
    return ones === undefined ? digits.indexOf(tens) : (tens ? digits.indexOf(tens) : 1) * 10 + (ones ? digits.indexOf(ones) : 0);
  };
  const ordinal = number(scene.id);
  const names = [scene.id, scene.place?.split(/[　\t]+/).at(-1)].filter(Boolean);
  const matches = (value, table = false) => {
    const label = value.trim().split(/[｜|·]/)[0].trim();
    if (names.includes(label)) return true;
    const marker = /^(第[零一二三四五六七八九十百\d]+场|(?:EP\d+-)?SC?\d+)(?=$|[\s：:·｜|])/i.exec(label);
    return ordinal !== null && number(marker?.[1] || (table ? label : "")) === ordinal;
  };
  const sections = [];
  const lines = markdown.split(/\r?\n/);
  let parent = "", headers = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const heading = /^(#{1,6})\s+(.+)/.exec(line);
    if (heading) {
      if (matches(heading[2])) {
        const body = [];
        while (i + 1 < lines.length && !new RegExp("^#{1," + heading[1].length + "}\\s").test(lines[i + 1])) body.push(lines[++i]);
        if (body.join("").trim()) sections.push([parent || heading[2], body.join("\n").trim()]);
      } else if (heading[1].length <= 2) parent = heading[2];
      continue;
    }
    if (line.trim().startsWith("|")) {
      const cells = line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map(cell => cell.trim());
      if (cells.some(cell => /^(场次|场号)$/.test(cell))) headers = cells;
      else {
        const column = headers.findIndex(cell => /^(场次|场号)$/.test(cell));
        if (column >= 0 && cells[column] && matches(cells[column], true))
          cells.forEach((cell, j) => { if (j !== column && cell && headers[j]) sections.push([headers[j], cell]); });
      }
      continue;
    }
    headers = [];
    const bold = /^\*\*([^*]+)\*\*\s*(.*)/.exec(line);
    if (bold && matches(bold[1])) {
      const body = [bold[2]];
      while (i+1 < lines.length && lines[i+1].trim() && !/^(\*\*|#|\|)/.test(lines[i+1])) body.push(lines[++i]);
      if (body.join("").trim()) sections.push([parent || bold[1], body.join("\n").trim()]);
    }
  }
  return sections;
}

function boardSceneReading(row, E, scene, mode) {
  if (!scene || !mode) return "";
  const isScript = mode === "script";
  const path = E.docs[isScript ? "剧本.md" : "导演方案.md"];
  const title = isScript ? "本场剧本" : "本场导演方案";
  const link = path ? `<a class="small" href="${isScript ? `#/${esc(row.id)}/script/${encodeURIComponent(scene.id)}` : `#/file?${esc(query({path}))}` }">${isScript ? "在剧本页查看" : "查看完整导演方案"}</a>` : "";
  const notes = isScript ? [] : sceneDirectorSections(row.flow.director, scene);
  const content = isScript ? scene.blocks.map((block,index) => scriptBlock(block, scene.id, index)).join("")
    : notes.map(([label,body]) => `<section><h4>${esc(label)}</h4>${body.split(/\n\s*\n/).map(p => `<p>${esc(p)}</p>`).join("")}</section>`).join("");
  return `<section class="scene-reading" aria-label="${title}"><header><h3>${esc(sceneShort(scene.id))} · ${title}</h3>${link}</header><div class="scene-reading-text" tabindex="0">${content || `<p class="muted">${isScript ? "暂无本场剧本。" : "导演方案中暂无明确归属本场的段落。"}</p>`}</div></section>`;
}
// Preserve each original time cell, including fractional timecodes and compound shot numbers.
function studioShotRows(markdown) {
  const rows = [];
  let inTable = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (!line.includes("|")) { inTable = false; continue; }
    const cells = line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map(cell => cell.trim().replaceAll("\\|", "|"));
    if (cells.map(cell => cell.replaceAll("／", "/")).join("|") === studioShotColumns.join("|")) {
      inTable = true;
    } else if (inTable && cells.length === 5 && !/^[:\s|-]+$/.test(line)) {
      cells[0] = cells[0].replace(/<br\s*\/?>/gi, " · ");
      rows.push(cells);
    }
  }
  return rows;
}

const studioShotColumns = ["时间", "景别/机位", "摄影机", "画面与动作", "台词/声音"];

function studioShotValues(row, shot, columns = studioShotColumns) {
  if (shot.previewColumns && columns !== studioShotColumns) {
    return shot.previewCells.map(cell => cell.replace(/<br\s*\/?>/gi, " · ").replaceAll("**", ""));
  }
  const sequence = /^shot-(\d+)$/.exec(shot.id);
  const source = sequence && row.flow.shotRows[Number(sequence[1]) - 1];
  const fields = [shot.framing, shot.move, shot.action, shot.sound];
  if (source && fields.every((field,i) => field === source[i + 1])) return source;
  return [`${shot.n} · ${num(shot.sec)} 秒`, ...fields];
}

function studioShotViews(row, C, shots, selected, groups, groupLink) {
  if (S.layout === "list") {
    const columns = shots[0]?.previewColumns && shots.every(s => s.previewColumns?.join("|") === shots[0].previewColumns.join("|"))
      ? shots[0].previewColumns : studioShotColumns;
    const rows = shots.map(shot => {
      const [time, ...fields] = studioShotValues(row, shot, columns);
      return `<tr data-shot="${esc(shot.id)}" class="${shot.id === selected ? "sel" : ""}"><td><div class="mini shot-landscape">${studioShotImage(row,C,shot)}</div></td><td><a href="${esc(shotHref(shot.id))}" aria-label="查看第 ${esc(shot.n)} 镜">${esc(time)}</a> ${shotImageAction(row,shot)}</td>${fields.map(value => `<td>${esc(value)}</td>`).join("")}</tr>`;
    });
    return `<div class="card table-card"><table class="shot-table"><thead><tr><th>分镜图</th>${columns.map(name => `<th>${name}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
  }
  const cards = shots.map(shot => {
    const related = groups.filter(group => group.shots.includes(shot));
    return `<article class="card shot studio-shot ${shot.id === selected ? "sel" : ""}" data-shot="${esc(shot.id)}" id="c-${esc(shot.id)}">
      <div class="thumb shot-landscape">${studioShotImage(row,C,shot)}</div><div><div class="hd"><a href="${esc(shotHref(shot.id))}">第 ${esc(shot.n)} 镜</a>${shotImageAction(row,shot)}<small>${num(shot.sec)} 秒</small></div>
      ${shot.production?.methods.length ? `<p class="muted small">${esc(shot.production.methods.join(" · "))}</p>` : ""}
      <p>${esc(shot.framing)}</p><p class="clamp2">${esc(shot.action)}</p>${related.length ? `<div class="pills">${related.map(groupLink).join("")}</div>` : ""}</div></article>`;
  });
  return `<div class="shots">${cards.join("")}</div>`;
}

function studioShotDrawer(row, C, shots, selected, groups, groupLink, closeHref) {
  const index = shots.findIndex(shot => shot.id === selected);
  if (index < 0) return "";
  const shot = shots[index], columns = shot.previewColumns || studioShotColumns;
  const values = studioShotValues(row, shot, columns);
  const related = groups.filter(group => group.shots.includes(shot));
  const linkedAssets = (shot.production?.assets || []).map(path => {
    const item = C.E.settings?.items.find(asset => asset.source === path);
    if (!item) return `<span class="muted">${esc(path)}（未找到）</span>`;
    return `<a class="pill" href="#/${esc(row.id)}/settings/${encodeURIComponent(settingKey(item.cat, item.name))}">${esc(item.name)}</a>`;
  });
  const navLink = (neighbor, label) => neighbor ? `<a class="btn sm" href="${esc(shotHref(neighbor.id))}">${label}</a>` : "";
  return `<dialog class="asset-drawer board-drawer studio-shot-detail" aria-label="第 ${esc(shot.n)} 镜详情">
    <header><h3>${esc(sceneShort(shot.scene))} · 第 ${esc(shot.n)} 镜</h3><nav aria-label="切换分镜">${shotImageAction(row,shot)}${navLink(shots[index-1],"上一镜")}${navLink(shots[index+1],"下一镜")}<a class="icon-btn" href="${closeHref}" data-return autofocus aria-label="关闭分镜详情">${icon("close")}</a></nav></header>
    <div class="asset-drawer-content"><div class="thumb shot-landscape">${studioShotImage(row,C,shot)}</div>
    <dl>${columns.map((name,i) => `<dt>${name}</dt><dd>${esc(values[i] || "—")}</dd>`).join("")}</dl>
    ${[shot.production?.reference, shot.production?.panel?.path].filter(Boolean).map(path => `<p class="small">制作计划用图 · <a href="#/file?${esc(query({path}))}">${esc(fileLabel(path))}</a></p>`).join("")}
    ${shot.production?.methods.length ? `<section><h4>制作方式</h4><p>${esc(shot.production.methods.join(" · "))}</p></section>` : ""}
    ${linkedAssets.length ? `<section><h4>使用资产</h4><div class="pills">${linkedAssets.join("")}</div></section>` : ""}
    ${related.length ? `<section><h4>关联视频提示词</h4><div class="pills">${related.map(groupLink).join("")}</div></section>` : ""}</div></dialog>`;
}

function viewBoard(row, E, arg, q) {
  if (row.studioDocs && !E.board && q.has("preview")) return studioPreview(row, E);
  if (!row.has.board) return missingView(row, "board");
  if (!E.board) return rawFallback(E, E.docs["分镜.md"], "分镜");
  const C = context(E);
  const studio = Boolean(row.studioDocs);
  const scenes = [...new Set([...C.shots.map(shot => shot.scene), ...C.scenes.map(sc => sc.id)].filter(Boolean))];
  const entityFilter = q.get("entity") || null;
  const selectedScene = C.shot[arg]?.scene || q.get("scene");
  const sceneFilter = studio
    ? scenes.includes(selectedScene) ? selectedScene : selectedScene === "all" || entityFilter ? null : scenes[0]
    : q.get("scene") || null;
  const parsedEntity = parseSettingKey(entityFilter);
  const matchedAssets = entityFilter ? (E.settings?.items || []).filter(item => item.name === parsedEntity.name && (!parsedEntity.cat || item.cat === parsedEntity.cat)) : [];
  const assetShots = new Set(matchedAssets.flatMap(item => presence(C, item)));
  const keep = shot => (!sceneFilter || shot.scene === sceneFilter) && (!entityFilter || assetShots.has(shot.id) || shot.basis.some(entry => entry.name === parsedEntity.name && (!parsedEntity.cat || entry.cat === parsedEntity.cat)));
  const list = C.shots.filter(keep);
  const base = `#/${esc(row.id)}/board`;
  const scene = C.scenes.find(sc => sc.id === sceneFilter);
  const reading = scene && ["script", "director"].includes(q.get("read")) ? q.get("read") : "";
  const readingParams = reading ? {read:reading} : {};
  const readActions = scene ? `<nav class="scene-read-actions" aria-label="本场创作资料">${[["script","剧本快览"],["director","导演方案"]].map(([key,label]) => {
    const active = key === reading;
    return `<a class="btn sm" href="${base}?${esc(query({scene:scene.id, ...(entityFilter ? {entity:entityFilter} : {}), ...(active ? {} : {read:key})}))}" aria-expanded="${active}">${label}</a>`;
  }).join("")}</nav>` : "";
  const boardHref = (params = {}) => base + "?" + esc(query({scene:sceneFilter || "all", ...readingParams, ...(entityFilter ? {entity:entityFilter} : {}), ...params}));
  const groups = studio ? scenePromptGroups(row, E, C) : [];
  const groupLink = group => `<a class="pill" href="${boardHref({group:group.label})}">${esc(group.label)} · ${esc(group.range)} 镜${group.edit ? " · 后期剪辑" : ""}</a>`;
  const sceneGroups = groups.filter(group => group.shots.some(keep));
  const title = sceneFilter ? [sceneShort(sceneFilter), placeOf(C, sceneFilter)].filter(Boolean).join(" · ") : "全部场次";
  const inScene = file => !sceneFilter || pathSegments(file.path).slice(0,-1).some(part => part === sceneFilter || part === sceneShort(sceneFilter) || part.startsWith(sceneFilter + "_"));
  const scopedShots = C.shots.filter(s => s.scene === sceneFilter);
  const images = studio ? row.flow.boards.filter(file => inScene(file) || scopedShots.some(s =>
    sceneMatches(file.path, s) || s.production?.panel?.path === file.path)) : [];
  const singles = studio ? row.flow.singles.filter(file => !sceneFilter || scopedShots.some(s => singleMatches(file,s) || s.production?.reference === file.path)) : [];
  const imageLinks = files => `<div class="board-thumbs">${files.map(file => `<button class="board-preview" type="button" aria-label="放大查看 ${esc(fileLabel(file.path))}"><img src="${esc(mediaUrl(file.path))}" alt="${esc(fileLabel(file.path))}" loading="lazy"></button>`).join("")}</div>`;
  const note = sceneFilter ? `场次 ${sceneShort(sceneFilter)}` : entityFilter ? `出现「${parsedEntity.cat ? `${parsedEntity.cat} · ${parsedEntity.name}` : parsedEntity.name}」` : "";
  const scoped = studio && Boolean(sceneFilter);
  const sceneShots = scoped ? C.shots.filter(shot => shot.scene === sceneFilter) : C.shots;
  const seconds = sceneShots.reduce((sum, shot) => sum + shot.sec, 0);
  const timeline = scoped ? {...C, shots:sceneShots, total:seconds, target:null} : C;
  const closeCount = sceneShots.filter(shot => shot.close).length;
  const M = scoped ? {
    avg: sceneShots.length ? seconds / sceneShots.length : null,
    close: sceneShots.length ? closeCount / sceneShots.length : null,
    unsized: sceneShots.filter(shot => !shot.scale).length,
  } : E.metrics;
  const metric = (label, value, rule, ok) => `<div class="card gauge"><div class="k"><span>${label}</span>${ok === null ? "" : statusMark(ok, ["符合", "留意"])}</div><div class="v">${value}</div><div class="rule">${esc(rule)}</div></div>`;
  const metrics = `<div class="metrics" id="boardMetrics">
    ${studio ? `<section class="card gauge scene-storyboards"><h4 class="k">故事板预览</h4>${images.length ? imageLinks(images) : '<p class="muted small">暂未生成</p>'}</section>` : ""}
    ${metric(scoped ? "本场时长" : "总时长", `${num(seconds)}<small> 秒</small>`, scoped ? `${sceneShots.length} 镜` : C.target != null ? `目标 ${C.target} 秒 · ${gapText(C.total, C.target)}` : "没有设每集目标", null)}
    ${metric("平均镜长", M.avg != null ? `${num(M.avg)}<small> 秒</small>` : "—", `${scoped ? "本场" : "共"} ${sceneShots.length} 镜`, null)}
    ${metric("近景类", M.close != null ? pct(M.close) : "—", `${sceneShots.length} 镜中有 ${closeCount} 镜`, null)}
    ${metric("没写景别", `${M.unsized}<small> 镜</small>`, "算不进近景类占比", M.unsized === 0)}
  </div>`;
  const qs = location.hash.includes("?") ? `?${location.hash.split("?")[1]}` : "";
  const cards = !studio && list.map((shot) => { const found = row.studioDocs ? [] : findingsFor(C, shot.id);
    return `<article class="card shot ${arg === shot.id ? "sel" : ""}" data-shot="${esc(shot.id)}" id="c-${esc(shot.id)}" tabindex="0" aria-label="${esc(`${shot.n} ${shot.title}`)}">
      ${thumb(C, shot)}
      <div><div class="hd"><span class="no">${esc(shot.n)}</span><span class="tt">${esc(shot.title)}</span></div>
        <div class="pills"><span class="pill">${esc(shot.scale || "未写景别")}</span>${shot.moveKind ? `<span class="pill">${esc(shot.moveKind)}</span>` : ""}<span class="pill">${esc(num(shot.sec))} 秒</span></div>
        <div class="chain"><div><b>起</b><span>${esc(shot.start)}</span></div><div><b>动</b><span>${esc(shot.action)}</span></div><div><b>终</b><span>${esc(shot.end)}</span></div></div>
        <div class="sndrow">${soundFlags(C, shot)}</div></div>
      ${found.length ? `<span class="rev"><span class="revdot ${found[0].sev === "must" ? "" : found[0].sev}">${icon("alert")}${found.length}</span></span>` : ""}
    </article>`; }).join("");
  const rows = !studio && list.map((shot) => `<tr data-shot="${esc(shot.id)}" class="${arg === shot.id ? "sel" : ""}"><td><div class="mini">${C.frame(shot) ? `<img src="${esc(mediaUrl(C.frame(shot)))}" alt="">` : placeholderSVG(shot)}</div></td><td class="mono">${esc(shot.n)}</td><td><b>${esc(shot.title)}</b></td><td class="mono">${esc(num(shot.sec))}s</td><td>${esc(shot.scale || "—")}</td><td class="hide-m">${esc(shot.moveKind)}</td><td class="hide-m"><div class="clamp2">${esc(shot.start)} → ${esc(shot.end)}</div></td><td class="hide-m">${soundFlags(C, shot)}</td></tr>`).join("");
  const content = list.length ? (studio ? studioShotViews(row, C, list, arg, groups, groupLink) : S.layout === "cards" ? `<div class="shots">${cards}</div>` : `<div class="card table-card"><table class="shot-table"><thead><tr><th></th><th>#</th><th>标题</th><th>时长</th><th>景别</th><th class="hide-m">运镜</th><th class="hide-m">起点 → 终点</th><th class="hide-m">声音</th></tr></thead><tbody>${rows}</tbody></table></div>`) : '<div class="empty"><p>没有符合筛选的镜头。</p></div>';
  return `<div class="wrap" data-view="board">
  <div class="head"><div><h2>分镜</h2><div class="sub">${C.shots.length} 镜 · ${num(C.total)} 秒${scenes.length ? ` · ${scenes.length} 场` : ""}</div></div>
    <div class="actions"><div class="seg" role="group" aria-label="布局"><button type="button" data-layout="cards" aria-pressed="${S.layout === "cards"}">${icon("grid")} 卡片</button><button type="button" data-layout="list" aria-pressed="${S.layout === "list"}">${icon("list")} 列表</button></div>
    ${studio && E.docs["制作计划.json"] ? `<a class="btn" href="#/file?${esc(query({path:E.docs["制作计划.json"]}))}">制作计划</a>` : ""}
    ${studio && !E.docs["制作计划.json"] ? askButton(`请为《${S.series.title}》${row.id} 的${title}逐镜规划实际制作方式、所用资产与预览，按工作室规范保存制作计划。只规划，不提交生成。`, false, "规划制作") : ""}
    ${studio ? `<a class="btn" href="${boardHref({group:"library"})}">全片提示词</a>` : ""}${editButton(E.docs["分镜.md"])}</div></div>
  ${problemNotices(E)}
  ${E.board.note ? `<p class="muted small" id="boardNote">${esc(E.board.note)}</p>` : ""}
  ${studio ? `<div class="board-workspace"><nav class="board-scenes" aria-label="场次"><h3>场次</h3>${[...scenes, "all"].map(id => `<a href="${base}?${esc(query({scene:id, ...(id === "all" ? {} : readingParams)}))}" ${(sceneFilter || "all") === id ? 'aria-current="page"' : ""}>${id === "all" ? "全部场次" : `<b>${esc(sceneShort(id))}</b>${esc(placeOf(C,id))}`}</a>`).join("")}</nav><div class="board-scene-body"><h3>${esc(title)}</h3>
    <div class="board-top"><div class="board-toolbar">${askButton(`为《${S.series.title}》${row.id} 的${title}按原镜序绘制草图故事板。`, false, "生成故事板")}
    ${singles.length ? `<details><summary>单镜参考图 · ${singles.length} 张</summary><div class="board-analysis-panel single-previews">${imageLinks(singles)}</div></details>` : ""}
    ${readActions}<details class="board-analysis"><summary>节奏与调度</summary><div class="board-analysis-panel">` : ""}
  ${blockingHTML((E.board.blocking || []).filter((block) => !sceneFilter || block.scene === sceneFilter))}
  ${studio ? "" : metrics}
  <section class="card strip-card"><div class="strip-head"><h3>${scoped ? "本场时间线" : "节奏条"}</h3><span class="muted small">宽度 = 时长，颜色 = 景别；点一格看这一镜</span></div>${stripHTML(timeline, arg, (!studio && sceneFilter) || entityFilter ? keep : null)}</section>
  ${studio ? `</div></details></div>${metrics}</div>${boardSceneReading(row,E,scene,reading)}<div class="section-t"><h3>视频预览</h3></div><div class="workflow-actions group-previews">${sceneGroups.map(group => boardVideoCard(group, boardHref({group:group.label}))).join("") || '<span class="muted">尚无关联分组</span>'}</div>
<div class="section-t"><h3>分镜</h3><span class="n">${list.length} 镜</span>${askButton(`请为《${S.series.title}》${row.id} 的${title}生成单镜参考图，先让我指定镜号。`, false, "指定单镜")}</div>` : `<div class="board-tools"><div class="pills">${[null, ...C.scenes.map((scene) => scene.id)].map((id) => `<a class="pill ${sceneFilter === id && !entityFilter ? "on" : ""}" href="#/${esc(row.id)}/board${id ? `?scene=${esc(id)}` : ""}">${id ? `${esc(sceneShort(id))} ${esc(placeOf(C, id))}` : "全部"}</a>`).join("")}</div>
    ${note ? `<span class="filter-note">筛选：${esc(note)} · ${list.length} 镜 <a class="pill" href="#/${esc(row.id)}/board">${icon("close")}清除</a></span>` : ""}</div>`}
  ${content}
  ${studio ? `</div></div>${q.has("group") ? boardGroupDrawer(row,E,groups,q,boardHref()) : studioShotDrawer(row,C,list,arg,groups,groupLink,boardHref())}` : ""}
  <span hidden data-query="${esc(qs)}"></span>
  </div>`;
}

function renderInspector(row, E, id) {
  const host = $("#inspector");
  const C = E ? context(E) : null;
  const shot = C?.shot[id];
  if (!shot) {
    host.hidden = true;
    host.innerHTML = "";
    $("#scrim").hidden = true;
    document.body.classList.remove("with-inspector");
    return;
  }
  const index = C.shots.indexOf(shot);
  const prompt = C.promptByShot[shot.id];
  const shotGroups = row.studioDocs ? scenePromptGroups(row, E, C).filter(group => group.shots.includes(shot)) : [];
  const found = row.studioDocs ? [] : findingsFor(C, shot.id);
  const clip = C.clipByShot[shot.id];
  const frame = C.frame(shot);
  const startAt = C.shots.slice(0, index).reduce((sum, item) => sum + item.sec, 0);
  const cut = C.cuts.find((item) => item.shot === shot.id || (Array.isArray(item.group_shots) && item.group_shots.includes(shot.id)));
  const startSlot = shot.refs.find((slot) => slot.kind === "REF" && slot.use === "起始帧");
  let refClass = shot.refState;
  let refLabel = shot.refLabel;
  if (startSlot && !frame) { refClass = "missing"; refLabel = "写了起始帧，但项目里找不到这张图"; }
  else if (frame) { refClass = "bound"; refLabel = "已绑定起始帧"; }
  host.hidden = false;
  document.body.classList.add("with-inspector");
  $("#scrim").hidden = !(typeof matchMedia === "function" && matchMedia("(max-width: 760px)").matches);
  host.innerHTML = `<div class="ins-head"><button class="icon-btn" type="button" data-act="close-ins" aria-label="关闭">${icon("close")}</button><div><div class="id">${esc(shot.id)}</div><div class="t">${esc(shot.title)}</div></div>
    <div class="nav"><button class="icon-btn" type="button" data-shot-nav="${esc(C.shots[index - 1]?.id || "")}" ${index ? "" : "disabled"} aria-label="上一镜">${icon("left")}</button><button class="icon-btn" type="button" data-shot-nav="${esc(C.shots[index + 1]?.id || "")}" ${index < C.shots.length - 1 ? "" : "disabled"} aria-label="下一镜">${icon("right")}</button></div></div>
  <div class="ins-body">
    ${found.map((finding) => `<a class="refstate ${finding.sev === "must" ? "must" : "pending"}" href="#/${esc(row.id)}/review/${esc(finding.id)}"><span class="tag ${finding.sev}">${SEVERITY_LABEL[finding.sev]}</span><span><b>${esc(finding.title)}</b><br><span class="muted">${esc(finding.fix)}</span></span></a>`).join("")}
    <div class="ins-media">
      <div>${clip?.cut.still ? `<div class="thumb"><img src="${esc(mediaUrl(clip.path))}" alt="${esc(shot.title)} 关键帧"></div>` : clip ? `<div class="thumb"><video src="${esc(mediaUrl(clip.path))}#t=${num(clip.cut.in)},${num(clip.cut.out)}" ${frame ? `poster="${esc(mediaUrl(frame))}"` : ""} controls playsinline preload="metadata"></video></div>` : thumb(C, shot, false)}
        <div class="muted small">${clip ? `${clip.cut.still ? `静帧 · ${esc(moveLabel(clip.cut))}` : "素材"} · 剪辑单 ${esc(clip.cut.id)}` : frame ? "起始帧 · 尚无素材" : "未绑定起始帧 · 尚无素材"}</div></div>
      <div class="facts">
        <div class="fact"><div class="k">时长</div><div class="v">${esc(num(shot.sec))} 秒 · 第 ${fmt(startAt)} 起</div></div>
        <div class="fact"><div class="k">场次</div><div class="v">${shot.scene ? `<a href="#/${esc(row.id)}/script/${esc(shot.scene)}">${esc(sceneShort(shot.scene))} ${esc(placeOf(C, shot.scene))}</a>` : "—"}</div></div>
        <div class="fact"><div class="k">景别 / 机位</div><div class="v">${esc(shot.framing || "—")}</div></div>
        <div class="fact"><div class="k">运镜</div><div class="v">${esc(shot.move || "—")}</div></div>
      </div>
    </div>
    ${shot.purpose ? `<div class="ins-sec"><h4>目的</h4><p class="purpose">${esc(shot.purpose)}</p></div>` : ""}
    ${(() => { const block = (E.board?.blocking || []).find((item) => item.scene === shot.scene); return block ? `<div class="ins-sec" id="insBlocking"><h4>场景站位</h4>${blockingRows(block)}</div>` : ""; })()}
    <div class="ins-sec"><h4>动作</h4><div class="timeline3"><div><b>起点</b>${esc(shot.start || "—")}</div><div class="mid"><b>本镜动作</b>${esc(shot.action || "—")}</div><div><b>终点</b>${esc(shot.end || "—")}</div></div></div>
    <div class="ins-sec"><h4>声音</h4><p>${esc(shot.sound || "—")}</p>${cut?.subs.length ? `<div>${cut.subs.map((sub) => `<span class="subline">「${esc(sub.text)}」</span>`).join("")}</div>` : ""}</div>
    ${shot.screenText || cut?.texts.length ? `<div class="ins-sec"><h4>画面文字</h4>${shot.screenText ? `<p>${esc(shot.screenText)}</p>` : ""}${(cut?.texts || []).map((text) => `<div><span class="stxt">${esc(text.style)}｜${esc(text.items.join("｜"))}</span></div>`).join("")}</div>` : ""}
    <div class="ins-sec"><h4>画面里有</h4><div class="pills">${shot.basis.map((entry) => `<a class="pill" href="#/${esc(row.id)}/settings/${encodeURIComponent(settingKey(entry.cat, entry.name))}" title="${esc(`控制：${entry.ctl}`)}">${icon(entry.cat === "人物" || entry.cat === "造型" ? "person" : entry.cat === "地点" ? "place" : "prop")}${esc(entry.name)}</a>`).join("") || '<span class="muted">无</span>'}</div></div>
    <div class="ins-sec"><h4>参考图</h4><div class="refstate ${refClass}">${icon(refClass === "bound" ? "check" : refClass === "pending" || refClass === "missing" ? "alert" : "text")}<div><b>${esc(refLabel)}</b>${shot.refs.map((slot) => `<div class="slot">${slot.order}. ${esc(slot.name)}${slot.use ? ` · ${esc(slot.use)}` : ""} · <span class="mono">${esc(slot.path || slot.target)}</span></div>`).join("")}</div></div>
      ${shot.imgs.length ? `<div class="pills">${shot.imgs.map((img) => `<a class="pill id" href="#/${esc(row.id)}/prompts/image?id=${esc(img.id)}" title="${esc(`${img.name} · 控制：${img.ctl}`)}">${esc(img.id)}</a>`).join("")}</div>` : ""}</div>
    ${shot.keyframe ? `<div class="ins-sec"><h4>首帧提示词<span class="act">${copyButton(shot.keyframe, `kf-${shot.id}`)}</span></h4><div class="prompt clamp" data-act="expand">${esc(shot.keyframe)}</div></div>` : ""}
    ${shot.closing_keyframe ? `<div class="ins-sec"><h4>尾帧提示词<span class="act">${copyButton(shot.closing_keyframe, `ckf-${shot.id}`)}</span></h4><div class="prompt clamp" data-act="expand">${esc(shot.closing_keyframe)}</div></div>` : ""}
    ${shotGroups.length ? `<div class="ins-sec"><h4>本镜关联提示词</h4>${shotGroups.map(group => `<a class="pill" href="#/${esc(row.id)}/board?${esc(query({scene:shot.scene || "all", group:group.label}))}">${esc(group.label)} · ${esc(group.range)} 镜</a>`).join("")}</div>` : ""}
    ${!shotGroups.length && prompt?.prompt ? `<div class="ins-sec"><h4>视频提示词${prompt.mode ? ` · ${esc(prompt.mode)}` : ""}<span class="act">${copyButton(prompt.prompt, prompt.id)}</span></h4><div class="prompt clamp" data-act="expand">${esc(prompt.prompt)}</div></div>` : ""}
    <div>${editButton(E.docs["分镜.md"], shot.id, "在分镜.md 里编辑这一镜")}</div>
  </div>`;
  host.dataset.back = returnTarget(parseRoute(location.hash));
}

/* ================================================================ settings */

function settingKey(cat, name) {
  return cat ? `${cat}·${name}` : String(name ?? "");
}

function parseSettingKey(raw) {
  if (!raw) return { cat: null, name: "" };
  const sep = raw.indexOf("·");
  if (sep > 0) {
    const cat = raw.slice(0, sep);
    return { cat, name: raw.slice(sep + 1) };
  }
  return { cat: null, name: raw };
}

function presence(C, item) {
  // Project-wide shot numbers are ambiguous across episodes. Use this episode's
  // explicit storyboard references unless the record identifies the episode.
  const localRange = plannedEpisodes(S.series) <= 1 || item.record?.episode === C.E.id;
  const usage = item.record?.shot_usage;
  const ranges = localRange ? usageRanges(usage) : [];
  const exact = localRange ? String(usage || "").split(/[、，,；;]/).map(shotKey).filter(Boolean) : [];
  return C.shots
    .filter(shot => (item.source && shot.production?.assets.includes(item.source)) || exact.includes(shotKey(shot.n)) || ranges.some(([start, end]) => {
      const n = /^第?\s*(\d+)\s*镜?$/.exec(shot.n)?.[1];
      return n != null && Number(n) >= start && Number(n) <= end;
    }) || shot.basis.some(entry => entry.cat === item.cat && entry.name === item.name))
    .map((shot) => shot.id);
}

function entryLocks(item) {
  if (Array.isArray(item?.locks)) return item.locks.filter(Boolean);
  return item?.lock ? [item.lock] : [];
}

const masterStyleTitle = /^(?:(?:全片|全剧|全局|项目)[的·\s]*)?(?:统一)?(?:视觉)?(?:风格)?母提示词$/;
const stylePlanTitle = /^(?:全片|项目)?(?:统一)?视觉风格(?:方案|设计)?$/;
const styleImage = /\.(?:png|jpe?g|webp|avif|gif)$/i;

function styleTitle(value) {
  return value.trim().replace(/^\d+[.、．]\s*|^[一二三四五六七八九十]+[、．]\s*/, "").replace(/[*：:]/g, "").trim();
}

// Use Markdown heading boundaries so rearranging the plan does not change the layout.
function splitStylePlan(content) {
  const headings = [];
  const lines = content.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n").split("\n");
  let fence = "";
  lines.forEach((line, index) => {
    if (fence) {
      if (line.trim().startsWith(fence) && /^(`+|~+)\s*$/.test(line.trim())) fence = "";
      return;
    }
    const start = /^\s*(`{3,}|~{3,})/.exec(line);
    if (start) { fence = start[1]; return; }
    const match = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (match) headings.push({index, level:match[1].length, title:styleTitle(match[2])});
  });
  const heading = headings.find(h => masterStyleTitle.test(h.title));
  if (!heading) return {prompt:"", notes:lines.join("\n")};
  const end = headings.find(h => h.index > heading.index && h.level <= heading.level)?.index ?? lines.length;
  return {prompt:lines.slice(heading.index + 1, end).join("\n"), notes:[...lines.slice(0, heading.index), ...lines.slice(end)].join("\n")};
}

function stylePromptText(source) {
  const lines = source.replace(/\r\n?/g, "\n").trim().split("\n");
  if (lines.every(line => !line.trim() || /^\s*>/.test(line))) return lines.map(line => line.replace(/^\s*> ?/, "")).join("\n").trim();
  const fence = /^(`{3,}|~{3,})[^`~]*$/.exec(lines[0]);
  if (fence && lines.length > 1 && lines.at(-1).trim() === fence[1]) return lines.slice(1, -1).join("\n");
  return lines.join("\n");
}

function showStyleNotes(host, markdown, path, samples, paths) {
  const doc = element("div", "doc style-notes");
  doc.append(renderMarkdown(markdown));
  // Keep project links local, and use the author's caption for linked reference images.
  const walker = document.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    if (node.parentElement?.closest("code,pre")) continue;
    const matches = [...node.data.matchAll(/!?\[([^\]]+)\]\((?:<([^>]+)>|([^()]+))\)/g)];
    if (!matches.length) continue;
    const fragment = document.createDocumentFragment();
    let offset = 0;
    for (const match of matches) {
      const [, label, wrapped, bare] = match;
      fragment.append(node.data.slice(offset, match.index));
      const target = wrapped || bare;
      const parts = path.split("/").slice(0, -1);
      for (const part of target.split("/")) {
        if (part === "..") parts.pop();
        else if (part && part !== ".") parts.push(part);
      }
      const resolved = parts.join("/");
      if (paths.has(resolved)) {
        const link = element("a", "", label);
        link.href = "#/file?" + query({path:resolved});
        fragment.append(link);
        if (styleImage.test(resolved) && !processFolder.test(resolved) && !processImage.test(resolved)) samples.set(resolved, label);
      } else fragment.append(label);
      offset = match.index + match[0].length;
    }
    fragment.append(node.data.slice(offset));
    node.replaceWith(fragment);
  }
  const groups = document.createDocumentFragment();
  let group = groups;
  for (const child of [...doc.children]) {
    if (child.tagName === "H2") {
      const details = element("details", "style-topic");
      const summary = element("summary", "", child.textContent);
      details.append(summary);
      groups.append(details);
      group = details;
    } else group.append(child);
  }
  doc.replaceChildren(groups);
  host.replaceChildren(doc);
}

function styleSamples(samples, files = S.fileIndex) {
  const gallery = element("div", "style-gallery");
  for (const [path, caption] of samples) {
    const item = element("div", "card style-example");
    const link = element("a");
    link.href = "#/file?" + query({path});
    const image = element("img", "style-sample");
    image.src = mediaUrl(path);
    image.alt = caption;
    image.loading = "lazy";
    link.append(image, element("span", "", caption));
    item.append(link);
    const stem = path.replace(/\.[^.]+$/, "");
    const original = ["_原词.md","_提示词.md"].map(suffix => stem + suffix).find(p => files.has(p));
    if (original) {
      const source = element("a", "small", "查看样张提示词");
      source.href = "#/file?" + query({path:original});
      item.append(source);
    }
    gallery.append(item);
  }
  return gallery;
}

function styleSources(row, E) {
  const files = stageFiles(row, "style");
  const plan = (E?.docs || row.studioDocs)?.["视觉设定.md"] || files.find(f => stylePlanTitle.test(fileLabel(f.path)))?.path;
  const master = files.find(f => masterStyleTitle.test(fileLabel(f.path)))?.path;
  return {files, plan, master};
}

function viewStyle(row, E) {
  const {plan, master} = styleSources(row, E);
  return `<div class="wrap style-page" data-view="style"><div class="head"><h2>视觉风格</h2><div class="actions">${editButton(plan || master)}</div></div>
    <div class="style-pair"><section class="style-master card" aria-labelledby="style-master-title"><div class="style-master-head"><h3 id="style-master-title">全片风格母提示词</h3></div>
      <div class="style-master-body"><p class="muted">${master || plan ? "正在读取…" : "暂未填写全片风格母提示词"}</p></div></section>
    <section class="style-support style-reference"><h3>风格参考图</h3><div class="style-samples-host"></div></section></div>
    <section class="style-support style-explanation" hidden><h3>风格说明</h3><div class="style-notes-host"></div></section></div>`;
}

async function fillStylePage(page, row, E, sequence) {
  const {files, plan, master} = styleSources(row, E);
  const paths = new Set(S.files.map(file => file.path));
  const candidates = new Map();
  for (const file of files.filter(f => f.type === "media" && styleImage.test(f.path) && previewable(f) &&
    !/\/(资产|参考)\//.test(f.path) && !/底图\.[a-z]+$/i.test(f.name)).sort(newestFirst)) {
    const name = file.name.replace(/\.[^.]+$/, "").replace(/[_ -]v(\d+)$/i, (_, n) => ` · 第 ${Number(n)} 版`);
    candidates.set(file.path, name.replaceAll("_", " "));
  }
  const read = path => path ? api(`/api/file?${query({project:S.project, path})}`).then(data => data.content) : "";
  const [planResult, masterResult] = await Promise.allSettled([read(plan), read(master)]);
  if (sequence !== S.renderSequence) return;
  const samples = new Map();
  const {notes, prompt} = splitStylePlan(planResult.value || "");
  let source = prompt;
  if (!source.trim() && masterResult.value) {
    const standalone = splitStylePlan(masterResult.value);
    source = standalone.prompt || masterResult.value.replace(/^# [^\n]+(?:\n|$)/, "");
  }
  const text = stylePromptText(source);
  const body = page.querySelector(".style-master-body");
  if (text) {
    const pre = element("pre", "style-master-text", text);
    const copy = button("复制", "btn sm", () => copyPrompt(copy, pre));
    copy.dataset.copyText = text;
    copy.setAttribute("aria-label", "复制全片风格母提示词");
    page.querySelector(".style-master-head").append(copy);
    body.replaceChildren(pre);
  } else body.replaceChildren(element("p", "muted", planResult.status === "rejected" || masterResult.status === "rejected" ? "风格资料读取失败" : "暂未填写全片风格母提示词"));
  if (notes.trim() || planResult.status === "rejected") {
    const host = page.querySelector(".style-notes-host");
    host.parentElement.hidden = false;
    if (notes.trim()) showStyleNotes(host, notes, plan, samples, paths);
    else host.textContent = "风格说明读取失败";
  }
  const host = page.querySelector(".style-samples-host");
  host.replaceChildren();
  const newest = previewVersion(candidates.keys().next().value || "");
  const latest = new Map([...candidates].filter(([path], i) => newest ? previewVersion(path) === newest : i === 0));
  if (latest.size) {
    host.append(element("h4", "small", newest ? "最新样张 · v" + newest : "最新样张"), styleSamples(latest));
    for (const path of latest.keys()) { samples.delete(path); candidates.delete(path); }
  }
  if (samples.size) host.append(element("h4", "small", "方案引用"), styleSamples(samples));
  for (const path of samples.keys()) candidates.delete(path);
  if (candidates.size) {
    const more = element("details", "style-history");
    more.open = !samples.size && !latest.size;
    more.append(element("summary", "", `其他样张与历史方案 · ${candidates.size} 张`), styleSamples(candidates));
    host.append(more);
  }
  if (!host.childElementCount) host.append(element("p", "muted", "暂无风格参考图"));
}

// Studio settings are read-only project files. Read the records for the asset
// gallery and for the same asset filter when a storyboard is opened directly.
async function readAssetRecords(E, project) {
  const pending = (E.settings?.items || []).filter(item => item.source && !item.record);
  await Promise.all(pending.map(async item => {
    try {
      const file = await api(`/api/file?${query({project, path: item.source})}`);
      item.record = JSON.parse(file.content);
      item.readError = "";
    } catch (error) {
      item.readError = friendlyFailure(error.message);
    }
  }));
}

function usageRanges(value) {
  const tokens = (Array.isArray(value) ? value.join("、") : String(value || "")).split(/[、,，;；\n]+/);
  return tokens.flatMap(token => {
    const m = /^\s*(?:第\s*)?(\d+)\s*(?:镜)?(?:\s*[-–—~～至到]\s*(?:第\s*)?(\d+)\s*(?:镜)?)?\s*$/.exec(token);
    return m ? [[Number(m[1]), Number(m[2] || m[1])]] : [];
  });
}

function assetMedia(item) {
  const folder = item.source.slice(0, item.source.lastIndexOf("/") + 1);
  const belongs = path => {
    if (!path.startsWith(folder)) return false;
    const parts = path.slice(folder.length).split("/");
    return parts.length === 1 || (parts.length === 2 && /^v\d+(?:\.\d+)*(?:$|[_ -])/i.test(parts[0]));
  };
  const linked = new Set([...(item.references || []), ...(item.selection?.reference_images || [])]);
  const candidates = S.files.filter(file => belongs(file.path) || linked.has(file.path)).sort(newestFirst);
  const images = candidates.filter(f => f.type === "media" && styleImage.test(f.path) && (linked.has(f.path) || previewable(f)));
  const prompts = candidates.filter(f => belongs(f.path) && /(?:提示词|原词|prompt).*\.(?:txt|md)$/i.test(f.name));
  return {images: images.map(f => f.path), prompts: prompts.map(f => f.path)};
}

function assetPreviewLabel(item, path) {
  if (!path) return [item.record?.version, item.adopted ? "已采用" : "未登记采用"].filter(Boolean).join(" · ");
  const version = previewVersion(path);
  const preview = version ? "最新 v" + version : "最新预览";
  if (item.selection?.reference_images?.includes(path)) return preview + " · 已采用";
  return preview + (item.adopted ? " · 已采用 " + item.selection.version : " · 未登记采用");
}

// Keep each source sentence intact. Explicit section headings take precedence
// over the conservative cues used for older, unstructured identity prompts.
const identitySections = [
  ["人物背景", /人物背景|角色背景|剧情身份|身份职业|人物身份|时代背景/],
  ["外貌与神态", /外貌|面貌|神态|发型|五官|脸型/],
  ["服装与随身物", /服装|服饰|道具|穿着|配饰/],
  ["身份版版式", /版式|四视图|四栏|视图|构图/],
  ["布光与质感", /光影|灯光|布光|材质|质感|摄影/],
  ["生成约束", /负向|负面|约束|避免事项/],
  ["其他原词", /其他原词/],
];

function readIdentityPrompt(text) {
  const parts = identitySections.map(() => []);
  let heading = null;
  let last = 6;
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line) continue;
    const header = /^(?:#{1,6}\s*|\*\*|【)?(?:[一二三四五六七八九十\d]+[、.．]\s*)?([^：:】*]{2,14})(?:】|[：:]|\*\*|$)(.*)$/.exec(line);
    if (header) {
      const index = identitySections.findIndex(([, pattern]) => pattern.test(header[1]));
      if (index >= 0 && (line.startsWith("#") || line.startsWith("【") || line.startsWith("**") || /[：:]/.test(line) || header[1] === identitySections[index][0])) {
        heading = index;
        line = header[2].replace(/^[\s*：:]+/, "");
      }
    }
    if (heading !== null) {
      if (line) parts[heading].push(line);
      continue;
    }
    for (const sentence of line.match(/[^。！？!?]+[。！？!?]*|[。！？!?]+/g) || []) {
      let group;
      if (/^(?:避免|禁止|不要|负向|排除)/.test(sentence)) group = 5;
      else if (/(?:服|衣|裤|裙|鞋|夹克|腰带|背带|相机)/.test(sentence) && !/栏|格|色块|底线|裁切|光源/.test(sentence) && !/岁|年代|职业/.test(sentence)) group = 2;
      else if (/四栏|四幅|三栏|三格|身份版|灰块|遮盖|胸像|脚底线|鞋底线|各栏|右栏|右格|全身像|平视|双眼对焦/.test(sentence)) group = 3;
      else if (/柔光|布光|光线|质感|颗粒|材质|光源|反光|胶片/.test(sentence)) group = 4;
      else if (/发型|头发|短发|眼神|嘴角|脸型|眉|眼睛|肤色/.test(sentence)) group = 1;
      else if (/岁|年代|职业|身份|摄影员|出身|出生|生活在|担任|从事|《/.test(sentence)) group = 0;
      else group = last;
      parts[group].push(sentence);
      last = group;
    }
  }
  return parts;
}

function assetPromptBox(text) {
  const box = element("div", "asset-prompt-box");
  const bar = element("div", "asset-prompt-bar");
  const original = element("pre", "asset-prompt-text", text);
  const copy = button("复制", "btn sm", () => copyPrompt(copy, original));
  copy.type = "button";
  copy.dataset.copyText = text;
  copy.setAttribute("aria-label", "复制完整提示词原文");
  bar.append(element("strong", "", "完整提示词原文"), copy);
  box.append(bar, original);
  return box;
}

function showIdentityPrompt(host, text) {
  const parts = readIdentityPrompt(text);
  if (host.dataset.kind === "identity-background") {
    host.textContent = parts[0].join("");
    host.hidden = !host.textContent;
    return;
  }
  const sections = parts.slice(0, 3).flatMap((lines, index) => {
    if (!lines.length) return [];
    const section = element("section", "identity-field");
    section.append(element("h5", "", identitySections[index][0]), element("p", "", lines.join("")));
    return [section];
  });
  host.replaceChildren(...sections, assetPromptBox(text));
}

function visibleAssetFile(file) {
  return !/(?:^|\/)资产设定\.json$/.test(file.path);
}

function assetVersions(images, prompts) {
  const versions = new Map();
  for (const [kind, paths] of [["images", images], ["prompts", prompts]]) {
    for (const path of paths) {
      const stem = pathSegments(path).at(-1).replace(/\.[^.]+$/, "");
      const group = kind === "prompts" ? stem.replace(/[_ .-](?:原词|生图提示词|提示词|prompt)$/i, "") : stem;
      const parent = pathSegments(path).at(-2) || "";
      const name = /^v\d+(?:\.\d+)*(?:$|[_ -])/i.test(parent) ? parent + "_" + group : group;
      if (!versions.has(name)) versions.set(name, {name, images: [], prompts: []});
      versions.get(name)[kind].push(path);
    }
  }
  return [...versions.values()];
}

function assetVersionLabel(name, category) {
  const types = {"人物":"人物参考图", "地点":"场景参考图", "造型":"造型参考图", "道具":"道具参考图"};
  let type = types[category] || "参考图";
  if (/身份[版板]|身份参考图/.test(name)) type = "身份参考图";
  else if (/场景主图/.test(name)) type = "场景主图";
  else if (/侧面/.test(name)) type = "侧面参考图";
  const version = previewVersion(name + ".png");
  if (!version) return type;
  return `${type} · 第 ${version.split(".").map(Number).join(".")} 版`;
}

function assetAppearanceTable(C, asset, episodeId) {
  const rows = [...asset.seen].map(id => {
    const shot = C.shot[id];
    const href = `#/${encodeURIComponent(episodeId)}/board/${encodeURIComponent(id)}`;
    return `<tr><td>${esc(sceneShort(shot.scene) || "—")}</td>
      <td><a href="${href}" aria-label="查看分镜 ${esc(shot.n)}">${esc(shot.n)}</a></td>
      <td><span class="clamp2">${esc(shot.action || shot.title || "—")}</span></td>
      <td>${shot.secDeclared === false || shot.sec == null ? "—" : esc(num(shot.sec)) + " 秒"}</td></tr>`;
  });
  const table = `<div class="asset-appearance-scroll" tabindex="0" role="region" aria-label="出场镜头">
    <table class="shot-table" aria-label="${esc(asset.item.name)}出场列表"><thead><tr>
    <th scope="col">场次</th><th scope="col">镜号</th><th scope="col">画面与动作</th><th scope="col">时长</th>
    </tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
  return rows.length ? table : `<p class="muted">${C.shots.length ? "尚无对应出场镜号" : "等待文字分镜"}</p>`;
}

function assetDetails(current, versionName, fileHref) {
  const versions = current.versions;
  const active = versions.find(v => v.name === versionName) || current.preferred;
  const name = esc(current.item.name);
  const labels = versions.map(v => assetVersionLabel(v.name, current.item.cat) +
    (v === current.preferred ? " · 最新" : "") +
    (v.images.some(path => current.item.selection?.reference_images?.includes(path)) ? " · 已采用" : ""));
  const label = labels[versions.indexOf(active)];
  const images = active?.images.map((path, i) => {
    const caption = `${name} · ${esc(label)}${current.item.selection?.reference_images?.includes(path) ? " · 已采用" : ""}${active.images.length > 1 ? `（图 ${i + 1}）` : ""}`;
    return `<button class="asset-full-image" type="button" aria-label="放大预览 ${caption}"><img src="${esc(mediaUrl(path))}" alt="${caption}"><span>放大预览</span></button>`;
  }).join("");
  let history = label ? esc(label) : "";
  if (versions.length > 1) {
    const options = versions.map((v, i) => {
      let caption = labels[i];
      if (labels.indexOf(caption) !== labels.lastIndexOf(caption)) {
        const n = labels.slice(0, i + 1).filter(value => value === caption).length;
        caption += `（${n}）`;
      }
      return `<option value="${esc(v.name)}" ${v === active ? "selected" : ""}>${esc(caption)}</option>`;
    });
    history = `<strong>版本历史</strong><select aria-label="版本历史" class="asset-version-select">${options.join("")}</select>`;
  }
  const sources = active?.prompts.map(path => {
    const identity = current.item.cat === "人物" && /身份版|身份板/.test(fileLabel(path));
    return `<section class="asset-source"><div data-raw="${esc(path)}" data-kind="${identity ? "identity-prompt" : "asset-prompt"}">读取原词…</div><a class="small" href="${fileHref(path)}">查看提示词原文件</a></section>`;
  }).join("");
  const files = assetFiles(current.item).sort((a,b) => newestFirst(S.fileIndex.get(a) || {path:a}, S.fileIndex.get(b) || {path:b}));
  const links = files.map(path => {
    const file = S.files.find(f => f.path === path);
    const selected = current.item.selection?.files?.includes(path) ? '<small>已采用</small>' : "";
    return file ? selected + fileRow(file) : `<p class="notice">未找到 ${esc(path)}</p>`;
  }).join("");
  return `${images || ""}${links}
    ${history ? `<div class="asset-versions">${history}</div>` : ""}
    ${sources || ""}<a class="small" href="${fileHref(current.item.source)}">查看资产设定</a>`;
}

function previewAssetImage(trigger) {
  const source = trigger.querySelector("img");
  const dialog = element("dialog", "asset-lightbox");
  dialog.setAttribute("aria-label", source.alt);
  const image = element("img");
  image.src = source.src;
  image.alt = source.alt;
  const close = button("关闭", "btn sm", () => dialog.close());
  dialog.append(image, close);
  (trigger.closest(".asset-drawer") || trigger.closest("#view")).after(dialog);
  dialog.addEventListener("close", () => { dialog.remove(); trigger.focus({preventScroll:true}); }, {once:true});
  dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      dialog.close();
    }
  });
  dialog.showModal();
}

function assetFiles(item) {
  return Array.isArray(item.record?.files) ? item.record.files.filter(path => typeof path === "string") : [];
}

function studioAssets(row, E, arg, q) {
  const C = context(E);
  const base = `#/${encodeURIComponent(row.id)}/settings`;
  const items = E.settings.items;
  const assets = items.map(item => {
    const {images, prompts} = assetMedia(item);
    const versions = assetVersions(images, prompts);
    const preferred = versions.find(v => v.images.includes(images[0])) || versions[0];
    return {item, images, prompts, versions, preferred, seen: new Set(presence(C, item)), key: settingKey(item.cat, item.name)};
  });
  const current = assets.find(a => a.key === arg) || assets.find(a => a.item.name === arg);
  const fileHref = path => `#/file?${esc(query({path}))}`;
  const multi = plannedEpisodes(S.series) > 1;
  const all = multi && q.get("scope") === "series";
  const visible = multi && !all ? assets.filter(asset => asset.seen.size) : assets;
  const href = (key, params = {}) => {
    const search = query({...params, ...(all ? {scope:"series"} : {})});
    return esc(base + "/" + encodeURIComponent(key) + (search ? "?" + search : ""));
  };
  const appearance = (item, key, seen) => {
    if (!C.shots.length || !seen.size) return `<span class="muted small">${C.shots.length ? "尚无对应出场镜号" : "等待文字分镜"}</span>`;
    return `<a class="asset-presence" href="#/${esc(row.id)}/board?${esc(query({entity:key}))}" aria-label="${esc(item.name)}，查看 ${seen.size} 个出场镜头"><span>出场 <b>${seen.size}</b> / ${C.shots.length} 镜</span><span class="pstrip" aria-hidden="true">${C.shots.map(s => `<i class="${seen.has(s.id) ? "on" : ""}" data-css="flex-grow:${Math.max(0.2, s.sec)}" title="第 ${esc(s.n)} 镜"></i>`).join("")}</span></a>`;
  };
  const assetAction = item => agentIcon("整理设定 · " + item.name, `请为《${S.series.title}》${row.id} 的${item.cat}「${item.name}」整理已采用的设定和参考素材，列出设定图需要保留的特征。`);
  const card = ({item, images, prompts, versions, preferred, key, seen}) => {
    const promptVersion = preferred?.prompts.length ? preferred : versions.find(v => v.prompts.length);
    const identity = item.cat === "人物" && (preferred?.prompts || []).find(path => /身份版|身份板/.test(fileLabel(path)));
    return `<article id="a-${esc(key)}" data-entry="${esc(item.name)}" class="card asset-record">
      ${images.length ? `<a class="asset-cover" href="${href(key)}"><img src="${esc(mediaUrl(images[0]))}" alt="${esc(item.name)}参考图" loading="lazy"></a>` : `<a class="asset-cover asset-placeholder" href="${href(key)}">${assetFiles(item).length ? assetFiles(item).length + " 份素材" : "文字设定"}</a>`}
      <div class="asset-record-body"><a class="asset-title" href="${href(key)}">${esc(item.name)} ${icon("right")}</a>${assetAction(item)}
      ${identity ? `<p data-kind="identity-background" data-raw="${esc(identity)}"></p>` : ""}
      <span class="muted small">${esc(assetPreviewLabel(item, images[0]))}</span>
      ${appearance(item, key, seen)}
      ${prompts.length ? `<a class="asset-prompt-link" href="${href(key,{panel:"prompts",version:promptVersion.name})}">预览生图提示词 ${icon("right")}</a>` : ""}</div></article>`;
  };
  let drawer = "";
  if (current || q.has("files")) {
    const title = current?.item.name || "资产文件";
    const panels = current ? `<div class="asset-tabs" role="tablist" aria-label="资产资料">
      <button type="button" role="tab" id="asset-detail-tab" aria-controls="asset-detail-panel" aria-selected="true">资产详情</button>
      <button type="button" role="tab" id="asset-appearance-tab" aria-controls="asset-appearance-panel" aria-selected="false" tabindex="-1">出场列表 <span>${current.seen.size} 镜</span></button></div>
      <div class="asset-drawer-content" role="tabpanel" id="asset-detail-panel" aria-labelledby="asset-detail-tab" tabindex="0">${assetDetails(current, q.get("version"), fileHref)}</div>
      <div class="asset-drawer-content asset-appearances" role="tabpanel" id="asset-appearance-panel" aria-labelledby="asset-appearance-tab" tabindex="0" hidden>${assetAppearanceTable(C, current, row.id)}</div>`
      : `<div class="asset-drawer-content">${studioFileGroups(stageFiles(row, "settings").filter(visibleAssetFile), f => f.path.slice(0, f.path.lastIndexOf("/")))}</div>`;
    drawer = `<dialog class="asset-drawer" aria-labelledby="asset-drawer-title"><header><h3 id="asset-drawer-title">${esc(title)}</h3>${current ? assetAction(current.item) : ""}<a class="icon-btn" autofocus data-return href="${esc(returnTarget(parseRoute(location.hash)))}" aria-label="关闭资产详情">${icon("close")}</a></header>${panels}</dialog>`;
  }
  return `<div class="wrap asset-library" data-view="settings"><div class="head"><div><h2>资产设定</h2><a class="btn sm" href="${base}?files=1">查看资产文件</a></div>${C.shots.length ? '<small class="asset-key"><i aria-hidden="true"></i>出场条每格一镜，亮格为出场，格宽按时长。</small>' : ""}</div>${problemNotices(E)}
    <div class="workflow-actions"><a class="btn primary" href="#/${esc(row.id)}/board?preview=1">预览故事板或单镜</a><a class="btn" href="#/${esc(row.id)}/prompts/video">视频生成分组与提示词</a></div>
    ${multi ? `<nav class="seg" aria-label="资产范围"><a href="${base}" ${!all ? 'aria-current="page"' : ""}>本集出场</a><a href="${base}?scope=series" ${all ? 'aria-current="page"' : ""}>全剧资产库</a></nav>` : ""}
    ${multi && !visible.length ? '<p class="empty">本集还没有关联出场资产。</p>' : ""}
    ${[...new Set(["人物","地点","造型","道具", ...visible.map(a => a.item.cat)])].map(cat => {
      const group = visible.filter(a => a.item.cat === cat);
      if (!group.length) return "";
      return `<section class="asset-category"><div class="section-t"><h3>${cat === "地点" ? "场景" : esc(cat)}</h3><span class="n">${group.length}</span></div><div class="asset-collection">${group.map(card).join("")}</div></section>`;
    }).join("")}${drawer}</div>`;
}

function viewSettings(row, E, arg, q) {
  if (row.studioDocs && !E.settings?.items.length) return missingView(row, "settings");
  if (row.studioDocs && E.settings?.items.length) return studioAssets(row, E, arg, q);
  if (!row.has.settings) return missingView(row, "settings");
  if (!E.settings) return rawFallback(E, E.docs["视觉设定.md"], "视觉设定");
  const C = context(E);
  const settings = E.settings;
  const card = (item) => {
    const seen = new Set(presence(C, item));
    const itemLocks = entryLocks(item);
    const locked = new Set(itemLocks.flatMap((lock) => lock.shots || []));
    const anchor = item.fields["外观特征"];
    const rest = Object.entries(item.fields).filter(([key]) => key !== "外观特征");
    const key = settingKey(item.cat, item.name);
    return `<article class="card asset" id="a-${esc(key)}" data-entry="${esc(item.name)}" data-cat="${esc(item.cat)}">
      <div class="asset-h"><span class="tile">${item.cat === "人物" ? esc(item.name[0]) : icon(item.cat === "地点" ? "place" : item.cat === "造型" ? "person" : "prop")}</span><div><div class="nm">${esc(item.name)}</div><div class="cat">${esc(item.cat)}${item.designators.length ? ` · 提示词名称 <span class="mono">${esc(item.designators.join("、"))}</span>` : ""}</div></div></div>
      ${item.overlay ? '<span class="overlay-note">只在后期叠加，不进生成画面</span>' : ""}
      ${item.source ? editButton(item.source) : ""}
      ${(item.references || []).map(path => `<a class="btn sm" href="#/file?${esc(query({path}))}">${esc(fileLabel(path))}</a>`).join("")}
      ${item.desc.map((line) => `<p class="desc">${esc(line)}</p>`).join("")}
      ${anchor ? `<div class="anchor"><b>外观特征</b>${esc(anchor)}</div>` : ""}
      ${rest.map(([k, value]) => `<div class="field"><span class="muted">${esc(k)}：</span>${esc(value)}</div>`).join("")}
      ${itemLocks.map((lock) => `<div class="lock"><div class="ln">${icon("lock")}连戏锁《${esc(lock.name)}》</div><span class="surface">${esc(lock.surface)}</span><div class="muted small">${lockReach(C, lock)} · 设定图、首帧及未靠参考图锁住外观的视频提示词需带上这段</div></div>`).join("")}
      ${C.shots.length && (!item.source || seen.size) ? `<div class="presence"><div class="pk"><span>出现在 ${seen.size} 镜</span>${seen.size ? `<a href="#/${esc(row.id)}/board?entity=${encodeURIComponent(key)}">在分镜里筛出 ${icon("right")}</a>` : ""}</div>
        <div class="pstrip" aria-hidden="true">${C.shots.map((shot) => `<i data-css="flex-grow:${Math.max(0.2, shot.sec)}" class="${seen.has(shot.id) ? (locked.has(shot.id) || locked.has("全集") ? "lk" : "on") : ""}" title="${esc(shot.n)}"></i>`).join("")}</div></div>` : ""}
    </article>`;
  };
  return `<div class="wrap" data-view="settings">
    <div class="head"><div><h2>${row.studioDocs ? "资产设定" : "视觉设定"}</h2><div class="sub">${esc(settings.form)}</div></div><div class="actions">${row.studioDocs ? "" : editButton(E.docs["视觉设定.md"])}</div></div>
    ${problemNotices(E)}
    ${settings.era.period || settings.era.facets.length ? `<section class="card era"><div class="era-l"><div class="eyebrow">时代背景</div><div class="p">${esc(settings.era.period)}</div><div class="f">全集服饰、陈设与照明的年代基准</div></div>
      <div class="era-r">${settings.era.facets.map((facet) => `<div><div class="k">${esc(facet.k)}</div><div class="v">${esc(facet.v)}</div></div>`).join("")}</div></section>` : ""}
    ${["人物", "造型", "地点", "道具"].map((category) => { const items = settings.items.filter((item) => item.cat === category); if (!items.length) return "";
      return `<div class="section-t"><h3>${category}</h3><span class="n">${items.length}</span>${category === "人物" && C.shots.length ? '<span class="more">出场条：每格一镜，宽度按时长；朱红 = 连戏锁生效</span>' : ""}</div><div class="assets">${items.map(card).join("")}</div>`; }).join("")}
  </div>`;
}

/** How far a continuity lock reaches, in the words its scope was written in. */
function lockReach(C, lock) {
  if (lock.shots.includes("全集")) return `锁定全集 ${C.shots.length} 镜`;
  if (lock.scope === "入画") return C.shots.length ? `入画 · 锁定 ${lock.shots.length} 镜` : "入画 · 分镜写完后在出场镜头生效";
  return `锁定 ${lock.shots.length} 镜`;
}

/* ================================================================ prompts */

/** One copy unit per generation: a delivery group stands in for its members, in sequence. */
function videoCopyUnits(row, E) {
  const groups = E.videoGroups || [];
  const groupOf = new Map(groups.flatMap((group) => group.members.map((member) => [member, group])));
  const shortId = (id) => id.replace(/^MOTION-(EP\d+-)?/, "");
  const units = [];
  const placed = new Set();
  for (const prompt of E.videoPrompts || []) {
    const group = groupOf.get(prompt.id);
    if (group && placed.has(group.id)) continue;
    if (group) {
      placed.add(group.id);
      units.push({ key: group.id, id: group.id, title: group.title, meta: [`${num(group.sec)} 秒 · 多镜 ${group.members.length} 镜`, `成员 ${group.members.map((member) => esc(shortId(member))).join("、")}`], text: group.prompt });
      continue;
    }
    units.push({ key: prompt.id, id: prompt.id, title: prompt.title, meta: [`${num(prompt.sec)} 秒${prompt.mode ? ` · ${esc(prompt.mode)}` : ""}`, prompt.shot ? `分镜 <a href="#/${esc(row.id)}/board/${esc(prompt.shot)}">${esc(sceneShort(prompt.shot))}</a>` : ""], text: prompt.prompt });
  }
  return units;
}

function keyframeCopyUnits(shots) {
  const units = [];
  for (const shot of shots || []) {
    if (shot.keyframe) {
      units.push({ key: `kf-${shot.id}`, id: shot.id, title: shot.title, meta: [`${esc(shot.scale || "未写景别")} · ${num(shot.sec)} 秒`, "首帧"], text: shot.keyframe });
    }
    if (shot.closing_keyframe) {
      units.push({ key: `ckf-${shot.id}`, id: `${shot.id}-closing`, title: shot.title, meta: [`${esc(shot.scale || "未写景别")} · ${num(shot.sec)} 秒`, "尾帧"], text: shot.closing_keyframe });
    }
  }
  return units;
}

function musicCopyUnits(E) {
  return (E.musicPrompts || []).map((music) => {
    const meta = [
      music.sec ? `${esc(num(music.sec))} 秒` : "",
      music.range ? `区间：${esc(music.range)}` : "",
      music.use ? `用途：${esc(music.use)}` : "",
      music.mood ? `${music.instruments ? "情绪" : "情绪与乐器"}：${esc(music.mood)}` : "",
      music.style ? `风格：${esc(music.style)}` : "",
      music.instruments ? `乐器：${esc(music.instruments)}` : "",
      music.tempo ? `节奏：${esc(music.tempo)}` : "",
      music.avoid ? `禁用：${esc(music.avoid)}` : "",
      music.notes ? `备注：${esc(music.notes)}` : "",
    ].filter(Boolean);
    return { key: music.id, id: music.id, title: music.title, meta, text: music.prompt };
  });
}

function renderPromptCard(item, open) {
  const hasText = Boolean(item.text);
  return `<article class="card pcard ${S.copied.has(item.key) ? "copied" : ""}" id="p-${esc(item.id)}" data-key="${esc(item.key)}" data-prompt-id="${esc(item.id)}">
    <div><div class="pid">${esc(item.id)}</div><div class="pt">${esc(item.title)}</div><div class="pm">${item.meta.filter(Boolean).map((line) => `<span>${line}</span>`).join("")}</div></div>
    ${hasText ? `<div class="ptext ${open === item.id ? "" : "clamp"}" data-act="expand">${esc(item.text)}</div>` : '<div class="ptext muted">尚未编写可复制提示词</div>'}
    <div class="pact">${hasText ? `${copyButton(item.text, item.key)}<span class="cc">${item.text.length} 字符</span>` : ""}</div></article>`;
}

function viewPrompts(row, E, arg, q) {
  const promptFiles = (E.promptFiles || []).concat(["生成分组表.md", "配乐提示词.md"].map(name => E.docs[name]).filter(Boolean));

  if (!row.studioDocs && !promptFiles.length && !row.has.imgp && !row.has.vidp && !row.has.board) return missingView(row, "prompts");
  const C = context(E);
  const sets = {
    video: E.promptFiles?.length ? [] : videoCopyUnits(row, E),
    keyframe: keyframeCopyUnits(C.shots),
    image: (E.imagePrompts || []).map((prompt) => ({ key: prompt.id, id: prompt.id, title: prompt.title, meta: [esc(prompt.use), `被 ${C.shots.filter((shot) => shot.imgs.some((img) => img.id === prompt.id)).length} 镜引用`], text: prompt.prompt })),
  };
  const musicAll = musicCopyUnits(E);
  const tab = ["video", "keyframe", "image"].includes(arg) ? arg : (row.studioDocs || sets.video.length || musicAll.length || promptFiles.length) ? "video" : sets.keyframe.length ? "keyframe" : "image";
  const files = tab === "video" ? promptFiles : tab === "image" ? E.imagePromptFiles || [] : [];
  const fileLinks = files.length ? `<div class="card files-list">${files.map(path => fileRow({path, type: "text"}, true)).join("")}</div>` : "";
  const list = sets[tab].filter((item) => item.text);
  const musicUnits = tab === "video" ? musicAll : [];
  const copyable = [...list, ...musicUnits.filter((item) => item.text)];
  const done = copyable.filter((item) => S.copied.has(item.key)).length;
  const nextItem = copyable.find((item) => !S.copied.has(item.key));
  const nextLabel = nextItem ? nextItem.id.replace(/^(MOTION|SHOT|IMG|GROUP)-(EP\d+-)?/, "").replace(/^MUSIC-(EP\d+-)?/, "配乐 ") : "";
  const open = q.get("id");
  const docFor = { video: E.docs["视频提示词.md"], keyframe: E.docs["分镜.md"], image: E.docs["图片提示词.md"] }[tab];
  const unreadable = { video: E.docs["视频提示词.md"] && !E.videoPrompts && !musicAll.length, image: E.docs["图片提示词.md"] && !E.imagePrompts, keyframe: row.has.board && !E.board }[tab];
  const videoTabLabel = row.studioDocs ? "分组与视频提示词" : musicAll.length ? `视频 ${sets.video.length} · 配乐 ${musicAll.length}` : promptFiles.length ? `视频文件 ${promptFiles.length}` : `视频 ${sets.video.length}`;
  const tabHref = key => q.get("group") === "library" && E.board
    ? `#/${esc(row.id)}/board?${esc(query({scene:q.get("scene") || context(E).shots[0]?.scene || "all", group:"library", tab:key}))}`
    : `#/${esc(row.id)}/prompts/${key}`;
  const hasItems = list.length > 0 || musicUnits.length > 0;
  return `<div class="wrap" data-view="prompts">
    <div class="head"><div><h2>提示词</h2><div class="sub">${row.studioDocs ? "" : "整段复制，粘进你的生成工具；一条就是一次生成"}</div></div>
      <div class="actions"><div class="seg" role="tablist">${[["video", videoTabLabel], ["keyframe", `关键帧 ${sets.keyframe.length}`], ["image", `图片 ${sets.image.length + (E.imagePromptFiles?.length || 0)}`]].map(([key, label]) => `<a role="tab" href="${tabHref(key)}" ${tab === key ? 'aria-current="page"' : ""}>${label}</a>`).join("")}</div>${editButton(docFor)}</div></div>
    ${row.studioDocs ? previewLinks(E, "prompts") + stageReviewHTML(row, E, tab) : ""}
    ${row.studioDocs && tab === "video" ? studioPromptPhases(row) : fileLinks}
    ${problemNotices(E)}
    ${unreadable ? `<div data-raw="${esc(docFor)}"><div class="loading">正在读取原文…</div></div>` : hasItems ? `${copyable.length ? `<div class="card copybar"><b>逐条复制</b><span class="bar"><i data-css="width:${(done / copyable.length) * 100}%"></i></span><span class="muted" id="copyProgress">${done} / ${copyable.length}</span>
      ${nextItem ? `<button class="btn sm primary" type="button" data-copy="${esc(nextItem.text)}" data-key="${esc(nextItem.key)}" data-next="1">${icon("copy")}复制下一条 · <span class="mono">${esc(nextLabel)}</span></button>` : `<span class="status ok">${icon("check")}全部复制过</span>`}
      <button class="btn sm ghost" type="button" data-act="clear-copied" data-tab="${tab}">清除标记</button><span class="muted lbl-long">标记只存在这台电脑的浏览器里</span></div>` : ""}
    ${list.length ? `<div class="plist">${list.map((item) => renderPromptCard(item, open)).join("")}</div>` : ""}
    ${musicUnits.length ? `<div class="section-t" id="musicPromptsSection"><h3>成片配乐</h3><span class="n">${musicUnits.length} 条</span></div><div class="plist" data-prompt-group="music">${musicUnits.map((item) => renderPromptCard(item, open)).join("")}</div>` : ""}`
      : fileLinks || (row.studioDocs && tab === "video") ? "" : `<div class="empty"><h3>这一类还没有提示词</h3><p>${tab === "keyframe" ? "分镜里写了「首帧提示词」或「尾帧提示词」的镜头会列在这里。" : "写好后这里会逐条列出。"}</p></div>`}
  </div>`;
}

/* ================================================================ film */

function highlight(text, keys) {
  const raw = String(text ?? "");
  const clean = [...new Set((keys || []).map((key) => String(key ?? "")).filter(Boolean))]
    .sort((a, b) => b.length - a.length);
  if (!clean.length) return esc(raw);
  const re = new RegExp(clean.map((key) => key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
  let out = "";
  let last = 0;
  for (const match of raw.matchAll(re)) {
    out += esc(raw.slice(last, match.index)) + `<mark>${esc(match[0])}</mark>`;
    last = match.index + match[0].length;
  }
  return out + esc(raw.slice(last));
}

function viewFilm(row, E, arg, q) {
  if (!row.has.cut && !row.has.film) {
    if (row.studioDocs && stageFiles(row, "film").length) return '<div class="wrap" data-view="film"><div class="head"><div><h2>剪辑与成片</h2><div class="sub">现有制作素材及交付文件</div></div></div></div>';
    return missingView(row, "film");
  }
  const C = context(E);
  const CL = E.cutlist;
  const clipsTab = arg === "clips";
  const header = `<div class="head"><div><h2>剪辑与成片</h2><div class="sub">${CL ? `${C.cuts.length} 段 · ${fmt(C.cutTotal)} · 按剪辑单排列` : "只有成片，剪辑单还没写"}</div></div>
      <div class="actions"><div class="seg"><a href="#/${esc(row.id)}/film" ${clipsTab ? "" : 'aria-current="page"'}>成片</a><a href="#/${esc(row.id)}/film/clips" ${clipsTab ? 'aria-current="page"' : ""}>逐镜素材</a></div>${editButton(E.docs["剪辑单.md"], "", "编辑剪辑单")}</div></div>`;
  if (row.has.cut && !CL) return `<div class="wrap" data-view="film">${header}${problemNotices(E)}<div data-raw="${esc(E.docs["剪辑单.md"])}"><div class="loading">正在读取原文…</div></div></div>`;
  if (clipsTab) return `<div class="wrap" data-view="film">${header}${problemNotices(E)}${clipsView(C, row)}</div>`;
  const total = C.cutTotal || 1;
  const X = (t) => `${(t / total) * 100}%`;
  const ticks = [];
  for (let t = 0; t <= total + 0.001; t += total > 90 ? 10 : 5) ticks.push(`<span data-css="left:${X(t)}">${t}</span>`);
  const kindOf = (text) => { for (const scene of C.scenes) for (const block of scene.blocks) if (block.k === "line" && squash(block.text) === squash(text)) return block.tag === "VO" ? "vo" : ""; return ""; };
  const timeline = CL ? `<div class="tl-inner" id="tl">
    <div class="tl-row"><span></span><div class="tl-ruler">${ticks.join("")}</div></div>
    <div class="tl-row"><span class="tl-lab">画面</span><div class="tl-track">${C.cuts.map((cut, i) => `<button class="tl-cut ${i % 2 ? "b" : ""}${cut.still ? " still" : ""}" type="button" data-cut="${esc(cut.id)}" data-css="left:${X(cut.at)};width:calc(${X(cut.sec)} - 2px)" data-tip-b="${esc(cut.n)}" data-tip="${esc(`${cut.title} · ${num(cut.sec)}s${cut.still ? ` · 静帧 ${moveLabel(cut)}` : ""}`)}">${esc(cut.n.slice(-2))}</button>`).join("")}</div></div>
    <div class="tl-row"><span class="tl-lab">字幕</span><div class="tl-track">${C.cuts.flatMap((cut) => cut.subs.map((sub) => { const s = sub.s ?? 0; const e = sub.e ?? cut.sec; return `<span class="tl-sub ${kindOf(sub.text)}" data-css="left:${X(cut.at + s)};width:${X(Math.max(0.1, e - s))}" data-tip="${esc(sub.text)}">${esc(sub.text)}</span>`; })).join("")}</div></div>
    <div class="tl-row"><span class="tl-lab">画面文字</span><div class="tl-track">${C.cuts.flatMap((cut) => cut.texts.map((text) => `<span class="tl-txt" data-css="left:${X(cut.at + text.s)};width:${X(Math.max(0.1, text.e - text.s))}" data-tip-b="${esc(text.style)}" data-tip="${esc(text.items.join(" ｜ "))}">${esc(text.style)}</span>`)).join("")}</div></div>
    <div class="tl-row"><span class="tl-lab">音效</span><div class="tl-track">${C.cuts.flatMap((cut) => cut.sfx.map((sfx) => { const name = sfx.path.split("/").at(-1); return `<span class="tl-sfx" data-css="left:${X(cut.at + sfx.s)}" data-tip="${esc(`${name} · ${num(sfx.gain)} dB`)}"></span><span class="sfx-l" data-css="left:calc(${X(cut.at + sfx.s)} + 10px)">${esc(name.replace(/\.\w+$/, ""))}</span>`; })).join("")}</div></div>
    ${C.cuts.some((cut) => cut.voices.length) ? `<div class="tl-row"><span class="tl-lab">配音</span><div class="tl-track">${C.cuts.flatMap((cut) => cut.voices.map((voice) => { const name = voice.path.split("/").at(-1); return `<span class="tl-sfx tl-voice" data-css="left:${X(cut.at + voice.s)}" data-tip="${esc(`${name}${voice.gain ? ` · ${num(voice.gain)} dB` : ""}`)}"></span><span class="sfx-l" data-css="left:calc(${X(cut.at + voice.s)} + 10px)">${esc(name.replace(/\.\w+$/, ""))}</span>`; })).join("")}</div></div>` : ""}
    <div class="tl-head" id="playhead" data-css="left:64px"></div><div class="tl-hit" id="tlhit" aria-label="点击跳转"></div></div>` : "";
  const rows = C.cuts.map((cut) => `<tr data-cut="${esc(cut.id)}" id="r-${esc(cut.id)}"><td class="mono">${esc(cut.n)}</td><td><b>${esc(cut.title)}</b><div class="muted small">${cut.still ? `<span class="pill">静帧 · ${esc(moveLabel(cut))}</span> ` : ""}${C.shot[cut.shot] ? `<a href="#/${esc(row.id)}/board/${esc(cut.shot)}">镜 ${esc(sceneShort(cut.shot))}</a> · ` : ""}<span class="mono">${fmt(cut.at)}</span></div></td>
    <td class="mono hide-m">${cut.in.toFixed(2)}–${cut.out.toFixed(2)}</td><td class="mono">${esc(num(cut.sec))}s</td>
    <td>${cut.subs.map((sub) => `<span class="subline">${highlight(sub.text, sub.keys)}</span>`).join("") || '<span class="muted">—</span>'}${cut.texts.map((text) => `<div><span class="stxt">${esc(text.style)}｜${esc(text.items.join("｜"))}</span></div>`).join("")}</td>
    <td class="hide-m">${cut.bed?.path ? `<span class="pill id">环境声 · ${esc(cut.bed.path.split("/").at(-1))}</span>` : ""}${cut.voices.map((voice) => `<span class="pill id">${icon("voice")}${esc(voice.path.split("/").at(-1))}</span>`).join("")}${cut.sfx.map((sfx) => `<span class="pill id">${icon("sfx")}${esc(sfx.path.split("/").at(-1))}</span>`).join("")}</td></tr>`).join("");
  const film = E.media.film;
  const ask = CL ? `请按 ${row.id} 的剪辑单.md 渲染成片。` : "";
  return `<div class="wrap" data-view="film">${header}${problemNotices(E)}<div class="film">
      <div class="player"><div class="frame">${film ? `<video id="film" src="${esc(mediaUrl(film))}" controls playsinline preload="metadata"></video>` : `<span class="ph-note">还没有渲染成片。渲染在对话里确认。</span>`}</div>
        ${CL ? `<div class="now"><span id="nowCut">${C.cuts[0] ? `CUT ${esc(C.cuts[0].n)} · ${esc(C.cuts[0].title)}` : ""}</span><span id="nowTime">0:00 / ${fmt(C.cutTotal)}</span></div>` : ""}
        <div class="muted small">浏览器只播放已有文件；重新渲染在对话里确认。</div>${film ? "" : askButton(ask, false, "复制渲染请求")}</div>
      <div>
        ${CL ? `<div class="deliv">${[CL.target != null ? `目标 ${num(CL.target)} 秒` : "", CL.frame ? `${S.series.format.aspect_ratio ? `${S.series.format.aspect_ratio} · ` : ""}${CL.frame.join("×")}${CL.fps ? ` · ${num(CL.fps)}fps` : ""}` : "", CL.lufs != null ? `响度 ${num(CL.lufs)} LUFS` : "", CL.burn ? "硬字幕" : "不烧字幕", CL.grain != null ? `颗粒 ${num(CL.grain)}` : "", CL.shot_match ? "接镜匹配" : ""].filter(Boolean).map((item) => `<span class="pill">${esc(item)}</span>`).join("")}</div>
        <section class="card tl">${timeline}</section>
        <div class="card table-card"><table class="cuts"><thead><tr><th>段</th><th>镜头</th><th class="hide-m">入–出</th><th>时长</th><th>字幕与画面文字</th><th class="hide-m">配音与音效</th></tr></thead><tbody>${rows}</tbody></table></div>
        ${CL.unused.length ? `<p class="muted small">未采用：${esc(CL.unused.join("；"))}</p>` : ""}` : '<div class="empty"><p>剪辑单写好后，这里会按段列出字幕、画面文字、配音与音效。</p></div>'}
      </div></div></div>`;
}

function clipsView(C, row) {
  if (!C.shots.length) return '<div class="empty"><p>分镜写好后，每镜一格。</p></div>';
  return `<p class="muted small">每镜素材只按剪辑单「来源」显示；没有来源的镜头保持空位，不按文件名猜。</p><div class="clips">${C.shots.map((shot) => { const clip = C.clipByShot[shot.id];
    return `<a class="cliptile" href="#/${esc(row.id)}/board/${esc(shot.id)}" data-shot-tile="${esc(shot.id)}" data-has-clip="${clip ? 1 : 0}">${clip ? `<div class="thumb">${clip.cut.still ? `<img src="${esc(mediaUrl(clip.path))}" alt="${esc(shot.title)} 关键帧" loading="lazy">` : `<video src="${esc(mediaUrl(clip.path))}#t=${num(clip.cut.in)}" preload="metadata" muted playsinline></video>`}<span class="sec">${esc(num(shot.sec))}s</span></div>` : `<div class="thumb">${placeholderSVG(shot)}<span class="sec">${esc(num(shot.sec))}s</span></div>`}<span class="m"><b>${esc(shot.n)}</b>${clip ? esc(shot.title) : "待生成"}</span></a>`; }).join("")}</div>`;
}

function bindFilm(C) {
  const video = $("#film");
  const tl = $("#tl");
  if (!tl) return;
  const hit = $("#tlhit");
  const head = $("#playhead");
  const total = C.cutTotal || 1;
  // The rendered film can differ from the declared total by a few frames; scale to what plays.
  const scale = () => (video && video.duration && Number.isFinite(video.duration) ? video.duration / total : 1);
  let last = null;
  const place = (t) => {
    head.style.left = `${64 + (Math.min(total, t) / total) * (tl.clientWidth - 64)}px`;
    const cut = C.cuts.find((item) => t >= item.at && t < item.at + item.sec) || C.cuts.at(-1);
    const now = $("#nowTime");
    if (now) now.textContent = `${fmt(t)} / ${fmt(total)}`;
    if (cut && cut.id !== last) {
      last = cut.id;
      const label = $("#nowCut");
      if (label) label.textContent = `CUT ${cut.n} · ${cut.title}`;
      $$(".cuts tr.on, .tl-cut.on").forEach((node) => node.classList.remove("on"));
      document.getElementById(`r-${cut.id}`)?.classList.add("on");
      $(`.tl-cut[data-cut="${CSS.escape(cut.id)}"]`)?.classList.add("on");
      if (video && !video.paused) document.getElementById(`r-${cut.id}`)?.scrollIntoView({ block: "nearest" });
    }
  };
  const sync = () => place(video ? video.currentTime / scale() : 0);
  const seek = (t) => { if (video) { video.currentTime = t * scale(); } place(t); };
  if (video) ["timeupdate", "seeked", "loadedmetadata"].forEach((name) => video.addEventListener(name, sync));
  hit.addEventListener("click", (event) => {
    const box = hit.getBoundingClientRect();
    if (!(box.width > 0)) return;
    const t = Math.max(0, Math.min(total, ((event.clientX - box.left) / box.width) * total));
    seek(t);
  });
  $$(".cuts tr[data-cut], .tl-cut").forEach((node) => node.addEventListener("click", (event) => {
    if (event.target.closest("a")) return;
    const cut = C.cuts.find((item) => item.id === node.dataset.cut);
    if (cut) seek(cut.at + 0.01);
  }));
  const focus = parseRoute(location.hash).q.get("cut");
  const wanted = C.cuts.find((item) => item.id === focus);
  if (wanted) { seek(wanted.at + 0.01); document.getElementById(`r-${wanted.id}`)?.scrollIntoView({ block: "center" }); }
  else sync();
}

/* ================================================================ review */

// The folder is the stage contract used by the review skill. Older flat reports
// remain readable by subject; an unclassified report stays in the file browser.
const reviewSubjects = {
  script: ["项目简报", "剧本构思", "剧本", "导演方案"],
  style: ["视觉风格"],
  settings: ["资产设定"],
  board: ["文字分镜", "故事板", "单镜参考图"],
  video: ["视频分组", "视频母稿", "模型投送稿", "配乐提示词"],
  keyframe: ["关键帧提示词"],
  image: ["图片提示词"],
  film: ["视频片段", "剪辑单"],
};

function reviewSubject(path) {
  const parts = pathSegments(path);
  if (parts[0] !== "审查") return "";
  const subjects = Object.values(reviewSubjects).flat();
  const folder = parts.slice(1, -1).find(part => subjects.includes(part));
  if (folder) return folder;
  const name = fileLabel(path);
  return subjects.find(subject => name.includes(subject)) || "";
}

function previewLinks(E, stage) {
  const docs = {script:["导演方案.md", "剧本.md", "剧本构思.md"], board:["分镜.md"], style:["视觉设定.md"],
    prompts:["视频提示词.md", "图片提示词.md", "配乐提示词.md", "生成分组表.md"], film:["剪辑单.md"]};
  const link = (path, title) => `<a href="#/file?${esc(query({path}))}">${esc(title)}</a>`;
  return (docs[stage] || []).map(name => {
    const preview = E.previews?.[name];
    if (!preview) return "";
    const label = name === "视觉设定.md" ? "视觉风格" : name.slice(0,-3);
    return `<div class="preview-version"><strong>${esc(label)} · 最新预览</strong>
      ${link(preview.path, fileLabel(preview.path))}
      ${preview.base ? link(preview.base, "正式稿 " + preview.baseVersion) : "尚无正式稿"}</div>`;
  }).join("");
}

function stageReviewHTML(row, E, section) {
  const subjects = reviewSubjects[section];
  if (!subjects) return "";
  const f = row.flow, docs = row.studioDocs;
  const files = stageFiles(row, "review").filter(file => subjects.includes(reviewSubject(file.path)));
  const available = {
    "项目简报": S.files.some(file => /^(输入|项目开发)\/.*(?:简报|访谈|项目卡).*\.md$/.test(file.path)),
    "剧本构思": docs["剧本构思.md"], "剧本": row.has.script, "导演方案": docs["导演方案.md"],
    "视觉风格": row.has.style || stageFiles(row, "style").length,
    "资产设定": stageFiles(row, "settings").length,
    "文字分镜": row.has.board, "故事板": f.boards.length, "单镜参考图": f.singles.length,
    "视频分组": f.grouped, "视频母稿": f.masters.length || row.has.vidp,
    "模型投送稿": f.deliveries.length, "配乐提示词": docs["配乐提示词.md"] || E.musicPrompts?.length,
    "关键帧提示词": keyframeCopyUnits(E.board?.shots || []).length,
    "图片提示词": row.has.imgp || E.imagePromptFiles?.length,
    "视频片段": f.clips.length, "剪辑单": row.has.cut,
  };
  const actions = subjects.filter(subject => available[subject]).map(subject => {
    const ask = subject === "视频母稿" && f.masters.length ? masterReviewRequest(row)
      : `请用刘Sir工作室的作品审查 Skill 审阅《${S.series.title}》${row.id} 的${subject}。核对本次交付要求、已采用的上游决定和本阶段专业规范，注明受审范围与版本、结论、依据及需要修正的位置。将本次报告保存到项目「审查/${row.id}/${subject}/」。`;
    return askButton(ask, false, `复制${subject}审查指令`);
  });
  if (!actions.length && !files.length) return "";
  const cards = files.map(file => `<article class="card review-report"><a href="#/file?${esc(query({path:file.path}))}">${esc(fileLabel(file.path))}</a>
    ${/\.md$/i.test(file.path) && !file.oversize ? `<div data-raw="${esc(file.path)}" data-kind="review-summary">正在读取审查结果…</div>` : ""}</article>`);
  return `<details class="stage-review"><summary>阶段审查 <span class="muted small">${files.length ? files.length + " 份结果" : "暂无结果"}</span></summary>
    <div class="workflow-actions">${actions.join("")}</div>${cards.join("")}</details>`;
}

function showReviewSummary(host, markdown) {
  const text = markdown.replace(/<!--[\s\S]*?-->/g, "");
  const header = text.split(/^##\s/m, 1)[0];
  const fields = new Map(Array.from(header.matchAll(/^[ \t]*[-*][ \t]+([^：:\n]+)[：:][ \t]*([^\n]*)/gm),
    m => [m[1].replace(/\*/g, "").trim(), m[2].replace(/^[*` ]+|[*` ]+$/g, "").trim()]));
  const result = fields.get("结论") || "";
  const labels = {APPROVE:"建议通过", PASS:"建议通过", APPROVE_WITH_NOTES:"建议通过，有改进意见",
    REVISE:"有问题，建议返修", REJECT:"有问题，建议重做", PROVISIONAL:"待补材料复核"};
  const label = Object.hasOwn(labels, result.toUpperCase()) ? labels[result.toUpperCase()] : result || "报告未注明结论";
  const code = result.toUpperCase();
  const tone = ["REVISE", "REJECT"].includes(code) ? "bad" : ["PASS", "APPROVE", "APPROVE_WITH_NOTES"].includes(code) ? "ok" : "warn";
  const outcome = element("strong", "review-outcome " + tone, label);
  host.replaceChildren(outcome);
  if (fields.get("范围")) host.append(element("p", "muted small", fields.get("范围")));
  const firstIssue = text.match(/^##\s+\S+ · REV-[\w-]+ · (.+)$/m)?.[1];
  const reason = fields.get("判断依据") || text.match(/^- 证据[：:]\s*(.+)$/m)?.[1];
  if (reason || firstIssue) host.append(element("p", "", reason || firstIssue));
}

function viewReview(row, E, arg) {
  if (!row.has.review) {
    if (row.studioDocs && stageFiles(row, "review").length) return '<div class="wrap" data-view="review"><div class="head"><div><h2>审查意见</h2><div class="sub">查看已有审查记录与创作者决策</div></div></div></div>';
    return missingView(row, "review");
  }
  const review = E.review;
  const hooks = review?.deleted_hooks || [];
  if (!review || (!review.findings.length && !hooks.length && !review.verdict)) {
    return `<div class="wrap" data-view="review"><div class="head"><div><h2>审查意见</h2><div class="sub">按原文显示；修改请交给助手</div></div><div class="actions">${editButton(E.docs.review)}</div></div>${problemNotices(E)}<div data-raw="${esc(E.docs.review)}"><div class="loading">正在读取原文…</div></div></div>`;
  }
  const C = context(E);
  const counts = { must: 0, should: 0, could: 0 };
  review.findings.forEach((finding) => counts[finding.sev]++);
  if (arg && S.reviewFilter !== "all" && review.findings.some((finding) => finding.id === arg && finding.sev !== S.reviewFilter)) {
    S.reviewFilter = "all";
  }
  const list = review.findings.filter((finding) => S.reviewFilter === "all" || finding.sev === S.reviewFilter);
  const where = (id) => {
    if (id.startsWith("SHOT-")) return `<a class="pill id" href="#/${esc(row.id)}/board/${esc(id)}">${icon("film")}镜 ${esc(sceneShort(id))} ${esc(C.shot[id]?.title || "")}</a>`;
    if (id.startsWith("CUT-")) return `<a class="pill id" href="#/${esc(row.id)}/film?cut=${esc(id)}">${icon("sfx")}剪辑 ${esc(sceneShort(id))}</a>`;
    return `<a class="pill id" href="#/${esc(row.id)}/script/${esc(id)}">${icon("text")}剧本 ${esc(sceneShort(id))}</a>`;
  };
  const tone = review.verdictTone || (/可以继续/.test(review.verdict) ? "ok" : /待补/.test(review.verdict) ? "warn" : "bad");
  const hooksHtml = hooks.length ? `<article class="card finding should" id="f-deleted-hooks"><span class="stripe"></span><div class="fb">
    <div class="fh"><span class="tag should">亮点保护</span><span class="t">被删的强钩子</span></div>
    <div>${hooks.map((hook) => `<p>${esc(hook)}</p>`).join("")}</div>
  </div></article>` : "";
  return `<div class="wrap" data-view="review">
    <div class="head"><div><h2>审查意见</h2><div class="sub">只读；修改请交给助手</div></div><div class="actions">${editButton(E.docs.review)}</div></div>
    ${problemNotices(E)}
    <section class="card verdict"><span class="vv ${esc(tone)}">${icon(tone === "ok" ? "check" : "alert")}${esc(review.verdict || "已审查")}</span><span class="vm">${review.independent ? "独立审查" : "自检"}${review.scope ? ` · 范围：${esc(review.scope)}` : ""}</span>
      ${review.findings.length ? `<div class="seg">${[["all", `全部 ${review.findings.length}`], ["must", `必须改 ${counts.must}`], ["should", `建议改 ${counts.should}`], ["could", `可以更好 ${counts.could}`]].map(([key, label]) => `<button type="button" data-rf="${key}" aria-pressed="${S.reviewFilter === key}">${label}</button>`).join("")}</div>` : ""}</section>
    ${list.map((finding) => { const shots = finding.targets.filter((id) => C.shot[id]);
      return `<article class="card finding ${finding.sev}" id="f-${esc(finding.id)}"><span class="stripe"></span><div class="fb">
      <div class="fh"><span class="tag ${finding.sev}">${SEVERITY_LABEL[finding.sev]}</span><span class="t">${esc(finding.title)}</span><span class="rid">${esc(finding.id)}</span></div>
      <div class="fgrid"><span class="k">在哪</span><div class="pills">${finding.targets.map(where).join("") || esc(finding.where || "—")}</div>
        <span class="k">看到了什么</span><div>${esc(finding.evidence || "—")}</div>
        <span class="k">为什么要改</span><div>${esc(finding.impact || "—")}</div>
        <span class="k">改成什么样</span><div class="fix">${esc(finding.fix || "—")}</div></div>
      <div class="ff"><button class="btn sm primary" type="button" data-agent-label="处理 ${esc(finding.id)} 的审查意见" data-copy="${esc(`请按 ${row.id} 审查意见 ${finding.id}（${finding.title}）修改：${finding.fix}`)}" data-copy-label="已复制，去对话里发送">${icon("copy")}复制修改请求</button>
        ${shots.length ? `<span class="mini-thumbs">${shots.map((id) => `<a href="#/${esc(row.id)}/board/${esc(id)}" title="${esc(id)}">${thumb(C, C.shot[id], false)}</a>`).join("")}</span>` : ""}</div>
    </div></article>`; }).join("")}
    ${hooksHtml}
  </div>`;
}

/* ================================================================ files and editor */

function studioFileGroups(files, folderOf) {
  const groups = new Map();
  for (const file of files) {
    const group = folderOf(file);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(file);
  }
  return [...groups].map(([folder, entries]) => `<details class="file-group" ${entries.length <= 8 ? "open" : ""}><summary>${esc(folder)} · ${entries.length} 份</summary><div class="card files-list">${entries.map(file => fileRow(file, true)).join("")}</div></details>`).join("");
}

// Show supporting files beside the native stage view. Only the current film and
// shared project folders participate; copies in 输入 stay with the source material.
const processFolder = /\/(工程|检查|调试|缓存|渲染缓存|渲染序列|模型|字组|底图|原尺寸|画面素材)\//;
const processImage = /\/(?:f|frame[_-]?)\d{3,}\.[^.]+$/i;

function stageFiles(row, stage) {
  return S.files.filter(file => {
    const [root] = pathSegments(file.path);
    if (root === "影片" && (!file.path.startsWith(row.base + "/") || episodeName(file.path) !== row.id)) return false;
    const styleFolder = file.path.slice(0, file.path.lastIndexOf("/"));
    if ([row.base, "设定集", "项目开发"].includes(styleFolder) && /\.md$/i.test(file.path)
      && (masterStyleTitle.test(fileLabel(file.path)) || stylePlanTitle.test(fileLabel(file.path)))) return stage === "style";
    if (root === "项目开发") return stage === "script";
    if (root === "设定集") {
      const style = /^设定集\/视觉风格(?:_.*)?\.md$/.test(file.path) || /^设定集\/(?:视觉)?风格样张\//.test(file.path);
      if (style && (processFolder.test(file.path) || processImage.test(file.path))) return false;
      return stage === (style ? "style" : "settings");
    }
    if (["审查", "创作者决策"].includes(root)) return stage === "review" && (!episodeName(file.path) || episodeName(file.path) === row.id);
    if (root === "交付") return stage === "film";
    if (root !== "影片") return false;
    const section = studioSection(file.path);
    return {story: "script", storyboard: "board", production: "film", prompts: "prompts"}[section] === stage;
  });
}

function addStageFiles(view, row, stage, arg) {
  if (stage === "style" || stage === "review" || view.querySelector(".asset-library, .board-workspace")) return;
  if (!stage || (stage === "prompts" && arg && arg !== "video")) return;
  const existing = new Set([...view.querySelectorAll('a[href^="#/file?"]')].map(a =>
    new URLSearchParams(a.hash.split("?")[1]).get("path")));
  const route = parseRoute(location.hash);
  const production = stage === "film" && Boolean(view.querySelector('a[aria-current="page"][href$="phase=production"]'));
  const files = stageFiles(row, stage).filter(file => {
    if (existing.has(file.path) || (stage === "script" && file.path === row.studioDocs?.["导演方案.md"] && !row.has.script)) return false;
    if (stage === "film" && !view.querySelector(".film-desk")) return production === ["视频片段", "视频素材"].some(dir => file.path.startsWith(row.base + "/制作成果/" + dir + "/"));
    if (stage === "board") {
      if (processFolder.test(file.path) || processImage.test(file.path)) return false;
      const preview = file.path.startsWith(row.base + "/制作成果/");
      if (route.q.has("preview") !== preview) return false;
    }
    return true;
  });
  if (!files.length) return;
  const wrap = view.querySelector(".wrap");
  const grouped = studioFileGroups(files, file => file.path.split("/").slice(0, -1).join("/"));
  wrap.insertAdjacentHTML("beforeend", `<div class="section-t"><h3>相关文件</h3><span class="n">${files.length} 份</span></div>${grouped}`);
}

function viewFiles() {
  if (studioProject()) {
    const files = S.files.filter(visibleAssetFile);
    const folders = studioFileGroups(files, file => file.path.split("/")[0]);
    return `<div class="wrap" data-view="files"><div class="head"><div><h2>全部文件</h2><div class="sub">${files.length} 份 · 按项目目录排列</div></div></div>${(S.tree.warnings || []).map(message => `<p class="notice">${esc(message)}</p>`).join("")}${folders}</div>`;
  }
  const visible = (S.files || []).filter((file) => creatorSection(file.path, S.status?.ownership));
  const groups = new Map();
  for (const file of visible) {
    const key = episodeName(file.path) || "全剧";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(file);
  }
  const order = [...groups.keys()].sort((a, b) => (a === "全剧" ? -1 : b === "全剧" ? 1 : a.localeCompare(b, "zh-CN", { numeric: true })));
  const rank = (file) => SECTION_ORDER.indexOf(creatorSection(file.path, S.status?.ownership));
  return `<div class="wrap" data-view="files"><div class="head"><div><h2>全部文件</h2><div class="sub">${visible.length} 份 · 系统内部文件不在这里显示</div></div></div>
    ${(S.tree?.warnings || []).length ? '<div class="notice">部分内容暂时无法读取，已列出其余文件。</div>' : ""}
    ${order.map((key) => `<div class="file-group"><h4>${esc(key)}</h4><div class="card files-list">${groups.get(key).sort((a, b) => rank(a) - rank(b) || fileLabel(a.path).localeCompare(fileLabel(b.path), "zh-Hans-CN")).map(fileRow).join("")}</div></div>`).join("") || '<div class="empty"><p>项目里还没有创作文件。</p></div>'}
  </div>`;
}

function viewFile(q) {
  const path = q.get("path") || "";
  const file = (S.files || []).find((item) => item.path === path);
  const attachmentUrl = `${S.apiBase}/api/attachment?${query({project: S.project, path})}`;
  const attachment = studioProject() && file ? `<a class="btn ghost" href="${esc(attachmentUrl)}" download>下载原文件</a>` : "";
  const back = returnTarget(parseRoute(location.hash));
  return `<div class="wrap" data-view="file"><div class="head"><div><div class="eyebrow">${esc([episodeName(path) || "全剧", CONTENT_META[creatorSection(path)]?.label].filter(Boolean).join(" · "))}</div><h2>${esc(fileLabel(path))}</h2><div class="sub mono">${esc(studioProject() ? path : pathSegments(path).at(-1) || "")}${file?.registered === true ? " · 已登记" : file?.registered === false ? " · 尚未登记" : ""}</div></div>
    <div class="actions"><a class="btn ghost" data-return href="${esc(back)}">${icon("left")}返回</a>${attachment}${file ? agentIcon("查看文件用途", `请结合《${S.series.title}》的制作流程，说明项目文件「${path}」用于哪个环节、与哪些交付物相关。`) : ""}${file && creatorEditable(file) ? editButton(path) : ""}</div></div>
    ${file?.type === "attachment" || (studioProject() && file?.oversize) ? `<div class="card profile"><p>原文件 · ${esc(formatBytes(file.size))} · 下载后可在本地打开。</p></div>` : `<div data-raw="${esc(path)}" data-kind="${file?.type === "media" ? "media" : "text"}"><div class="loading">正在读取…</div></div>`}</div>`;
}

async function fillRaw(sequence) {
  for (const host of $$("[data-raw]")) {
    const path = host.dataset.raw;
    if (!path) { host.innerHTML = '<p class="muted">找不到这份文件。</p>'; continue; }
    try {
      if (host.dataset.kind === "media") {
        const info = await api(`/api/media?${query({ project: S.project, path })}`);
        if (sequence !== S.renderSequence) return;
        const box = element("div", "media-view");
        const node = document.createElement(info.kind === "video" ? "video" : info.kind === "audio" ? "audio" : "img");
        node.src = info.contentUrl;
        if (info.kind === "image") node.alt = fileLabel(path);
        else { node.controls = true; node.preload = "metadata"; if (info.kind === "video") node.playsInline = true; }
        box.append(node, element("span", "muted small", formatBytes(info.size)));
        host.replaceChildren(box);
      } else {
        const data = await api(`/api/file?${query({ project: S.project, path })}`);
        if (sequence !== S.renderSequence) return;
        if (host.dataset.kind === "review-summary") {
          showReviewSummary(host, data.content);
          continue;
        }
        if (["identity-background", "identity-prompt"].includes(host.dataset.kind)) {
          showIdentityPrompt(host, data.content);
          continue;
        }
        if (host.dataset.kind === "asset-prompt") {
          host.replaceChildren(assetPromptBox(data.content));
          continue;
        }
        host.replaceChildren(renderDocument(path, data.content));
        if (S.projects.find(item => item.id === S.project)?.kind === "studio" && /\.(md|jsonl?)$/i.test(path)) {
          const raw = element("details", "");
          raw.append(element("summary", "", "查看文件原文"), element("pre", "raw", data.content));
          host.append(raw);
        }
      }
    } catch (error) {
      if (sequence !== S.renderSequence) return;
      host.innerHTML = `<div class="notice danger">${icon("alert")}<span>${esc(friendlyFailure(error.message))}</span></div>`;
    }
  }
}

function viewEdit(q) {
  const path = q.get("path") || "";
  return `<div class="wrap" data-view="edit"><div class="editbar" id="editbar">${icon("edit")}<span>正在编辑 <b class="mono">${esc(pathSegments(path).at(-1) || "")}</b>。保存只写回这一份 Markdown，不会触发任何生成。</span>
      <span class="actions"><span class="state" id="editState">正在读取…</span><a class="btn sm ghost" data-return href="${esc(returnTarget(parseRoute(location.hash)))}">返回</a><button class="btn sm primary" type="button" id="saveButton" data-act="save" disabled>保存 <kbd>⌘S</kbd></button></span></div>
    <div id="editNotice"></div>
    <label class="sr-only" for="editor">原文</label><textarea class="editor" id="editor" spellcheck="false" disabled></textarea></div>`;
}

function findHeadingOffset(content, at) {
  const target = String(at || "").trim();
  if (!target) return -1;
  const text = String(content || "");
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const headingRe = new RegExp(`^##[ \\t\\u3000]+${escaped}(?=[ \\t\\u3000·\\r\\n]|$)`);
  let fence = null;
  let inComment = false;
  let offset = 0;
  for (const rawLine of text.split("\n")) {
    const lineStart = offset;
    offset += rawLine.length + 1;
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (fence !== null) {
      if (fence.test(line)) fence = null;
      continue;
    }
    let scan = line;
    if (inComment) {
      const closeAt = scan.indexOf("-->");
      if (closeAt === -1) continue;
      inComment = false;
      scan = scan.slice(closeAt + 3);
    }
    const fenceOpen = /^\s*(`{3,}|~{3,})/.exec(scan);
    if (fenceOpen) {
      const ch = fenceOpen[1][0];
      fence = new RegExp(`^\\s*${ch}{${fenceOpen[1].length},}\\s*$`);
      continue;
    }
    let stripped = scan;
    for (let prev = null; prev !== stripped;) {
      prev = stripped;
      stripped = stripped.replace(/<!--[\s\S]*?-->/g, "");
    }
    const openAt = stripped.indexOf("<!--");
    if (openAt !== -1) {
      inComment = true;
      stripped = stripped.slice(0, openAt);
    }
    if (headingRe.test(stripped) && line.trimStart().startsWith("##")) {
      return lineStart + line.indexOf("##");
    }
  }
  return -1;
}

async function openEditor(q, sequence) {
  const path = q.get("path") || "";
  const at = q.get("at") || "";
  try {
    const data = await api(`/api/file?${query({ project: S.project, path })}`);
    if (sequence !== S.renderSequence) return;
    const editable = Boolean(data.writable);
    S.edit = { path, version: data.version, original: data.content, dirty: false, saving: false, writable: editable };
    const editor = $("#editor");
    editor.value = data.content;
    editor.disabled = !editable;
    editor.addEventListener("input", () => setDirty(editor.value !== S.edit.original));
    setDirty(false);
    $("#editState").textContent = editable ? "已载入" : "只读";
    if (at) {
      const fullText = editor.value;
      const index = findHeadingOffset(fullText, at);
      if (index >= 0) {
        // Measure the wrapped height of everything above the heading, so the
        // shot lands at the top however long its preceding lines wrap.
        editor.value = fullText.slice(0, index);
        const above = editor.scrollHeight;
        editor.value = fullText;
        editor.focus({ preventScroll: true });
        editor.setSelectionRange(index, index);
        editor.scrollTop = Math.max(0, above - 40);
      }
    } else if (editable) editor.focus({ preventScroll: true });
  } catch (error) {
    if (sequence !== S.renderSequence) return;
    $("#editState").textContent = "";
    $("#editNotice").innerHTML = `<div class="notice danger">${icon("alert")}<span>${esc(friendlyFailure(error.message))}</span></div>`;
  }
}

function setDirty(dirty) {
  if (!S.edit) return;
  S.edit.dirty = dirty;
  const save = $("#saveButton");
  if (save) save.disabled = !S.edit.writable || S.edit.saving || !dirty;
  const state = $("#editState");
  if (state && !S.edit.saving) state.textContent = dirty ? "有未保存的修改" : state.textContent === "有未保存的修改" ? "已保存" : state.textContent;
  document.title = `${dirty ? "● " : ""}${document.title.replace(/^● /, "")}`;
}

async function save() {
  const edit = S.edit;
  if (!edit || !edit.dirty || edit.saving || !edit.writable) return;
  const editor = $("#editor");
  const content = editor.value;
  edit.saving = true;
  setDirty(true);
  $("#editState").textContent = "正在保存…";
  try {
    const result = await api(`/api/file?${query({ project: S.project, path: edit.path })}`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, expectedVersion: edit.version }),
    });
    if (S.edit !== edit) return;
    // Structured views must never show the text from before this save.
    S.episodes = new Map();
    edit.version = result.version;
    edit.original = content;
    edit.saving = false;
    $("#editNotice").innerHTML = "";
    $("#editState").textContent = `已保存 · ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
    setDirty(!savedContentIsCurrent(content, editor.value));
    toast("已保存，页面内容已同步更新。");
    try { await refreshProject(); } catch (_error) { toast("内容已保存，但刷新失败，请稍后重试"); }
  } catch (error) {
    if (S.edit !== edit) return;
    edit.saving = false;
    setDirty(true);
    $("#editState").textContent = "没有保存";
    const conflict = error.status === 409 || /changed since it was opened/.test(error.message);
    $("#editNotice").innerHTML = `<div class="notice danger" id="saveError" data-conflict="${conflict ? 1 : 0}">${icon("alert")}<span>${esc(conflict ? "这份文件在别处改过了，你的修改没有保存。先复制你的修改，再载入最新版本合并。" : friendlyFailure(error.message))}</span>
      ${conflict ? `<span class="actions"><button class="btn sm" type="button" data-act="copy-draft">${icon("copy")}复制我的修改</button><button class="btn sm primary" type="button" data-act="reload-latest">载入最新版本</button></span>` : ""}</div>`;
  }
}

/* ================================================================ search */

function openPalette(initial = "") {
  const host = $("#palette");
  const route = parseRoute(location.hash);
  S.palette.scope = route.ep ? "ep" : "series";
  S.palette.ep = route.ep;
  host.hidden = false;
  host.innerHTML = `<div class="pal"><div class="pal-in">${icon("search")}<input id="palq" placeholder="搜索台词、镜头、设定、提示词、审查…" autocomplete="off" aria-label="搜索"><kbd>esc</kbd></div>
    <div class="pal-scope">${route.ep ? `<button class="pill ${S.palette.scope === "ep" ? "on" : ""}" type="button" data-scope="ep">本集 ${esc(route.ep)}</button>` : ""}<button class="pill ${S.palette.scope === "series" ? "on" : ""}" type="button" data-scope="series">全剧</button></div>
    <div class="pal-res" id="palres" role="listbox"></div>
    <div class="pal-foot"><span>↑↓ 选择</span><span>↵ 打开</span><span>搜索只读，不改任何文件</span></div></div>`;
  const input = $("#palq");
  input.value = initial;
  input.focus();
  input.addEventListener("input", () => { S.palette.sel = 0; scheduleSearch(); });
  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      S.palette.sel = Math.max(0, Math.min(S.palette.items.length - 1, S.palette.sel + (event.key === "ArrowDown" ? 1 : -1)));
      paintResults(input.value, true);
    }
    if (event.key === "Enter" && S.palette.items[S.palette.sel]) pick(S.palette.items[S.palette.sel]);
  });
  scheduleSearch(0);
}

function scheduleSearch(delay = 140) {
  clearTimeout(S.palette.timer);
  S.palette.timer = setTimeout(runSearch, delay);
}

async function runSearch() {
  const input = $("#palq");
  if (!input) return;
  const text = input.value.trim();
  const sequence = ++S.palette.sequence;
  if (!text) { S.palette.items = []; paintResults(""); return; }
  try {
    const params = { project: S.project, q: text, scope: S.palette.scope };
    if (S.palette.scope === "ep" && S.palette.ep) params.ep = S.palette.ep;
    const data = await api(`/api/search?${query(params)}`);
    if (sequence !== S.palette.sequence) return;
    S.palette.items = data.hits;
    paintResults(text);
  } catch (error) {
    if (sequence !== S.palette.sequence) return;
    $("#palres").innerHTML = `<div class="pal-empty">${esc(friendlyFailure(error.message))}</div>`;
  }
}

function snippet(hit) {
  const text = hit.snippet;
  const at = hit.at;
  if (at < 0) return esc(text);
  return `${hit.clipped ? "…" : ""}${esc(text.slice(0, at))}<mark>${esc(text.slice(at, at + hit.len))}</mark>${esc(text.slice(at + hit.len))}`;
}

function paintResults(text, keepScroll = false) {
  const host = $("#palres");
  if (!host) return;
  if (!text) {
    host.innerHTML = '<div class="pal-g">可以搜</div><div class="pal-hint">一句台词 · 镜号「014」· 人物名 · 道具 · 画面文字 · 审查意见</div>';
    return;
  }
  const hits = S.palette.items;
  if (!hits.length) { host.innerHTML = `<div class="pal-empty">没有找到「${esc(text)}」</div>`; return; }
  const groups = [...new Set(hits.map((hit) => hit.g))];
  host.innerHTML = groups.map((group) => `<div class="pal-g">${esc(group)}</div>${hits.map((hit, index) => ({ hit, index })).filter((item) => item.hit.g === group).map(({ hit, index }) => {
    const inTitle = hit.field !== "x";
    return `<div class="pal-item" role="option" data-i="${index}" aria-selected="${index === S.palette.sel}"><span class="w">${S.palette.scope === "series" ? `${esc(hit.ep)} · ` : ""}${hit.field === "w" ? snippet(hit) : esc(hit.w)}</span><span class="x">${hit.field === "t" ? snippet(hit) : esc(hit.t)}${inTitle ? "" : `<span class="sn">${snippet(hit)}</span>`}</span></div>`;
  }).join("")}`).join("");
  $$(".pal-item", host).forEach((node) => node.addEventListener("click", () => pick(S.palette.items[Number(node.dataset.i)])));
  const selected = $('.pal-item[aria-selected="true"]', host);
  if (keepScroll && selected) selected.scrollIntoView({ block: "nearest" });
}

function hitHref(hit) {
  const base = `#/${hit.ep}`;
  if (hit.view === "board") return `${base}/board/${hit.arg}`;
  if (hit.view === "script") return `${base}/script/${hit.arg}`;
  if (hit.view === "settings") return `${base}/settings/${encodeURIComponent(settingKey(hit.w, hit.arg))}`;
  if (hit.view === "prompts") return `${base}/prompts/${hit.arg}?id=${encodeURIComponent(hit.id)}`;
  if (hit.view === "review" && rowById(hit.ep)?.studioDocs) return `#/file?${query({path:"审查/" + hit.ep + "-审查.md"})}`;
  if (hit.view === "review") return `${base}/review/${hit.arg}`;
  if (hit.view === "film") return `${base}/film?cut=${encodeURIComponent(hit.cut || "")}`;
  return base;
}

function pick(hit) {
  closePalette();
  S.pendingLine = hit.line || null;
  go(hitHref(hit));
}
const closePalette = () => { const host = $("#palette"); host.hidden = true; host.innerHTML = ""; };

/* ================================================================ render */

function applyCss(root) {
  // Geometry goes through the CSSOM, which the page's CSP allows; inline style attributes it does not.
  for (const node of $$("[data-css]", root)) {
    node.style.cssText = node.dataset.css;
    node.removeAttribute("data-css");
  }
}

function returnTarget(route) {
  if (S.navigation?.back) return S.navigation.back;
  const path = route.q.get("path") || "";
  if (route.page === "edit") {
    const back = route.q.get("back");
    return back?.startsWith("#/") ? back : viewForPath(path);
  }
  if (route.page === "file") {
    const episodes = S.series?.episodes || [];
    const row = episodes.find(item => item.studioDocs && path.startsWith(item.base + "/"))
      || (episodes.length === 1 && episodes[0].studioDocs ? episodes[0] : null);
    if (row) {
      if (stageFiles(row, "prompts").some(file => file.path === path)) return `#/${row.id}/board?group=library`;
      const stage = Object.keys(STUDIO_VIEWS).find(key => stageFiles(row, key).some(file => file.path === path));
      if (stage) return `#/${row.id}/${stage}`;
    }
    if (studioProject() && path.startsWith("审查/")) {
      const ep = episodeName(path) || row?.id;
      const subject = reviewSubject(path);
      const section = Object.keys(reviewSubjects).find(key => reviewSubjects[key].includes(subject));
      if (!ep || !section) return "#/files";
      return ["video", "keyframe", "image"].includes(section) ? `#/${ep}/prompts/${section}` : `#/${ep}/${section}`;
    }
    return episodeName(path) ? viewForPath(path) : "#/files";
  }
  if (route.page === "episode" && route.view) {
    const base = `#/${route.ep}/${route.view}`;
    if (route.view === "board" && route.arg) return base + (route.q.size ? "?" + route.q : "");
    return route.arg || route.q.size ? base : `#/${route.ep}`;
  }
  return "#/";
}

function rememberView() {
  const entry = S.navigation;
  if (!entry || entry.hash !== location.hash || $("#view").dataset.route !== entry.hash) return;
  entry.view = {
    y: scrollY, rail: $(".script-index")?.scrollTop || 0, inspector: $("#inspector").scrollTop,
    folders: Object.fromEntries($$("details.file-group").map(node => [node.querySelector("summary").textContent, node.open])),
    drawerScroll: $(".asset-drawer-content:not([hidden])")?.scrollTop || 0,
    drawerTab: $(".asset-tabs [aria-selected=true]")?.id,
    reviewFilter: S.reviewFilter,
  };
  history.replaceState({desk: entry}, "");
}

function go(hash) {
  if (!hash?.startsWith("#/")) return;
  if (location.hash === hash) { render(); return; }
  if (S.edit?.dirty && !confirm("当前修改还没有保存，确认离开吗？")) return;
  rememberView();
  const from = parseRoute(location.hash);
  const to = parseRoute(hash);
  const siblingShot = from.view === "board" && from.arg && to.ep === from.ep && to.view === "board" && to.arg;
  const assetPanel = from.view === "settings" && from.arg && from.arg === to.arg && from.ep === to.ep && to.view === "settings";
  const libraryTab = from.view === "board" && from.q.get("group") === "library" && to.view === "board" && to.ep === from.ep && to.q.get("group") === "library";
  const replace = siblingShot || assetPanel || libraryTab;
  const back = replace ? S.navigation?.back : location.hash;
  const position = (S.navigation?.position || 0) + (replace ? 0 : 1);
  history[replace ? "replaceState" : "pushState"]({desk: {project: S.project, hash, back, position}}, "", hash);
  // Browsers encode non-ASCII fragment characters when reading location.hash.
  adoptEntry(history.state.desk);
  render();
}

function adoptEntry(entry) {
  S.lastHash = location.hash;
  S.navigation = {...entry, project: S.project, hash: location.hash};
  history.replaceState({desk: S.navigation}, "");
}

function goBack(fallback) {
  rememberView();
  if (S.navigation?.back) { history.back(); return; }
  if (S.edit?.dirty && !confirm("当前修改还没有保存，确认离开吗？")) return;
  history.replaceState(null, "", fallback);
  adoptEntry({position: 0});
  render();
}

function showError(message) {
  $("#view").innerHTML = `<div class="wrap"><div class="notice danger" id="notices">${icon("alert")}<span>${esc(message)}</span></div></div>`;
  $("#view").dataset.state = "error";
}

async function render(restored = null) {
  const sequence = ++S.renderSequence;
  if ($("#agentPanel")?.open) $("#agentPanel").close();
  const route = parseRoute(location.hash);
  closeMenus();
  if (!S.series) return;
  const view = $("#view");
  if (restored) S.reviewFilter = restored.reviewFilter;
  if (route.page !== "edit") S.edit = null;
  view.dataset.state = "loading";
  let E = null;
  const single = singleEpisode();
  if (single && route.page === "overview") Object.assign(route, {page:"episode", ep:single.id, view:"", arg:null});
  const row = route.ep ? rowById(route.ep) : null;
  if (row?.studioDocs && route.view === "review") {
    history.replaceState(null, "", "#/" + encodeURIComponent(row.id));
    adoptEntry({position: 0});
    route.view = "";
    route.arg = null;
    route.q = new URLSearchParams();
  }
  if (route.page === "episode" && row) {
    if (!S.episodes.has(row.id)) {
      renderTop(route);
      view.innerHTML = '<div class="loading">正在读取这一集…</div>';
    }
    try {
      E = await loadEpisode(row.id);
      if (sequence !== S.renderSequence) return;
      if (row.studioDocs && (!route.view || route.view === "settings" || (route.view === "board" && route.q.has("entity")))) {
        await readAssetRecords(E, S.project);
      }
    }
    catch (error) { if (sequence === S.renderSequence) showError(friendlyFailure(error.message)); return; }
    if (sequence !== S.renderSequence) return;
  }
  if (row?.studioDocs && E?.board && route.view === "prompts") {
    route.q.set("group", "library");
    if (route.arg) route.q.set("tab", route.arg);
    route.view = "board";
    route.arg = null;
  }
  renderTop(route);
  let html;
  if (route.page === "files") html = viewFiles();
  else if (route.page === "file") html = viewFile(route.q);
  else if (route.page === "edit") html = viewEdit(route.q);
  else if (route.page === "episode" && !row) html = `<div class="wrap"><div class="empty"><h3>没有 ${esc(route.ep)} 这一集</h3><p>它可能已被移动或改名。</p><a class="btn" href="#/">回到全剧</a></div></div>`;
  else if (route.page === "episode" && row.legacy) html = viewLegacyEpisode(row);
  else if (route.page === "episode") {
    const args = [row, E, route.arg, route.q];
    switch (route.view) {
      case "script": html = viewScript(...args); break;
      case "style": html = row.studioDocs ? viewStyle(...args) : viewEpisode(...args); break;
      case "settings": html = viewSettings(...args); break;
      case "board": html = viewBoard(...args); break;
      case "prompts": html = viewPrompts(...args); break;
      case "film": html = row.studioDocs ? studioFilmPage(...args) : viewFilm(...args); break;
      case "review": html = viewReview(...args); break;
      default: html = single ? viewOverview(E) : viewEpisode(...args);
    }
  } else html = viewOverview(null, route.q);
  view.innerHTML = html;
  if (row?.studioDocs && E && route.page === "episode" && !(single && !route.view)) {
    const pane = view.querySelector(".wrap");
    if (pane && route.view !== "prompts") {
      const head = pane.querySelector(":scope > .head");
      const review = previewLinks(E, route.view) + stageReviewHTML(row, E, route.view);
      if (head) head.insertAdjacentHTML("afterend", review);
      else pane.insertAdjacentHTML("afterbegin", review);
    }
    addStageFiles(view, row, route.view, route.arg);
  }
  const drawer = view.querySelector(".asset-drawer:not(.fd-drawer)");
  if (drawer) {
    const tabs = [...drawer.querySelectorAll("[role=tab][aria-controls]")];
    function selectTab(selected) {
      for (const tab of tabs) {
        const active = tab === selected;
        tab.setAttribute("aria-selected", String(active));
        tab.tabIndex = active ? 0 : -1;
        document.getElementById(tab.getAttribute("aria-controls")).hidden = !active;
      }
    }
    for (const [i, tab] of tabs.entries()) {
      tab.addEventListener("click", () => selectTab(tab));
      tab.addEventListener("keydown", event => {
        const target = {Home: tabs[0], End: tabs.at(-1), ArrowLeft: tabs[(i + tabs.length - 1) % tabs.length], ArrowRight: tabs[(i + 1) % tabs.length]}[event.key];
        if (!target) return;
        event.preventDefault();
        selectTab(target);
        target.focus();
      });
    }
    const savedTab = tabs.find(tab => tab.id === restored?.drawerTab);
    if (savedTab) selectTab(savedTab);
    drawer.showModal();
    drawer.querySelectorAll(".asset-full-image").forEach(trigger => {
      trigger.addEventListener("click", () => previewAssetImage(trigger));
    });
    drawer.querySelector(".asset-version-select")?.addEventListener("change", event => {
      const params = new URLSearchParams(route.q);
      params.set("version", event.target.value);
      go(location.hash.split("?")[0] + "?" + params.toString());
    });
    const close = () => goBack(drawer.querySelector("[data-return]")?.hash || returnTarget(route));
    drawer.addEventListener("cancel", event => { event.preventDefault(); close(); });
    drawer.addEventListener("click", event => {
      if (event.target === drawer && event.clientX < drawer.getBoundingClientRect().left) close();
    });
  }
  applyCss(view);
  applyCss($("#topbar"));
  const viewLabel = (row?.studioDocs && STUDIO_VIEWS[route.view]?.[0]) || VIEWS.find((item) => item.key === route.view)?.label || "";
  document.title = `${route.ep ? `${route.ep} ${viewLabel} · ` : ""}《${creatorTitle(S.series.title)}》· 短剧创作台`;
  renderInspector(row, E, !row?.studioDocs && route.page === "episode" && route.view === "board" ? route.arg : null);
  applyCss($("#inspector"));
  sizeBoardPanels(view);
  sizeBoardPanels($("#inspector"));
  if (route.page === "episode" && route.view === "film" && E) {
    if (row.studioDocs) bindStudioFilm(view, row, E);
    else bindFilm(context(E));
  }
  mountAgentPrompts(view, row);
  if (route.page === "edit") await openEditor(route.q, sequence);
  if (sequence !== S.renderSequence) return;
  view.dataset.route = location.hash || "#/";
  view.dataset.state = "ready";
  if (!restored) afterRender(route);
  const stylePage = view.querySelector(".style-page");
  if (stylePage) await fillStylePage(stylePage, row, E, sequence);
  else await fillRaw(sequence);
  if (sequence === S.renderSequence && !restored && drawer && route.q.get("panel") === "prompts") {
    drawer.querySelector(".asset-prompt-box")?.scrollIntoView({block:"start"});
  }
  if (sequence !== S.renderSequence || !restored) return;
  for (const group of $$("details.file-group")) {
    const label = group.querySelector("summary").textContent;
    if (Object.hasOwn(restored.folders, label)) group.open = restored.folders[label];
  }
  const rail = $(".script-index");
  if (rail) rail.scrollTop = restored.rail;
  if (drawer) drawer.querySelector(".asset-drawer-content:not([hidden])").scrollTop = restored.drawerScroll || 0;
  $("#inspector").scrollTop = restored.inspector;
  scrollTo(0, restored.y);
}

function afterRender(route) {
  if ($(".asset-drawer[open]")) return;
  let node = null;
  if (route.view === "script") {
    const line = document.getElementById(route.q.get("line") || "");
    const active = $(".index-line[aria-current]");
    const nav = active?.closest(".script-index");
    if (nav) nav.scrollTop += active.getBoundingClientRect().top - nav.getBoundingClientRect().top - nav.clientHeight / 3;
    node = line?.matches(".page .dlg") ? line : document.getElementById(route.arg || "");
  }
  if (route.view === "board" && route.arg) node = document.getElementById(`c-${route.arg}`);
  if (route.view === "settings" && route.arg) {
    node = document.getElementById(`a-${route.arg}`) || $(`.asset[data-entry="${CSS.escape(route.arg)}"]`);
  }
  if (route.view === "review" && route.arg) node = document.getElementById(`f-${route.arg}`);
  if (route.view === "prompts" && route.q.get("id")) node = document.getElementById(`p-${route.q.get("id")}`);
  if (S.pendingLine) {
    const line = $$("[data-line]").find((item) => item.dataset.line === S.pendingLine);
    if (line) { node = line; line.classList.add("hl"); }
    S.pendingLine = null;
  }
  if (node) {
    const target = node;
    requestAnimationFrame(() => {
      target.scrollIntoView({ block: route.view === "board" ? "nearest" : "start" });
      if (!target.classList.contains("hl")) { target.classList.add("flash"); setTimeout(() => target.classList.remove("flash"), 1300); }
    });
  } else if (!(route.view === "board" && route.arg) && route.page !== "edit") scrollTo(0, 0);
}

function toast(message) {
  const host = $("#toast");
  host.textContent = message;
  host.classList.add("show");
  clearTimeout(host.hideTimer);
  host.hideTimer = setTimeout(() => host.classList.remove("show"), 2400);
}

/* ================================================================ events */

async function onClick(event) {
  const node = event.target;
  if (!node.closest("#libtvEntry")) showLibTV(false);
  if (!node.closest("#epMenu") && !node.closest("#epMenuBtn")) closeMenus();
  if (node.closest("#epMenuBtn")) { episodeMenu(node.closest("#epMenuBtn")); return; }
  if (node.id === "palette") { closePalette(); return; }
  if (node.id === "scrim") { goBack($("#inspector").dataset.back); return; }
  const preview = node.closest(".board-preview");
  if (preview) { previewAssetImage(preview); return; }
  const currentLine = node.closest(".index-line");
  if (currentLine && currentLine.hash === location.hash && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    afterRender(parseRoute(location.hash));
    return;
  }
  const link = node.closest('a[href^="#/"]');
  if (link && !event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) {
    event.preventDefault();
    if (link.hasAttribute("data-return")) goBack(link.hash);
    else go(link.hash);
    return;
  }
  const scope = node.closest("[data-scope]");
  if (scope) { S.palette.scope = scope.dataset.scope; $$(".pal-scope .pill").forEach((pill) => pill.classList.toggle("on", pill === scope)); S.palette.sel = 0; scheduleSearch(0); return; }
  const copy = node.closest("[data-copy]");
  if (copy) {
    const copied = await writeClipboard(copy.dataset.copy);
    if (copy.dataset.key) {
      S.copied.add(copy.dataset.key);
      local.set(`copied.${S.project}`, [...S.copied]);
    }
    if (copy.closest("#agentPanel")) {
      $("#agentPanel .agent-status").textContent = copied ? "已复制 · " + copy.dataset.agentLabel : "请展开指令，选中文字复制。";
    } else if (copy.dataset.agentLabel && copied) {
      const svg = copy.querySelector("svg");
      if (svg) {svg.innerHTML = IC.check; setTimeout(() => { svg.innerHTML = IC.copy; }, 1600);}
    }
    toast(copied ? (copy.dataset.copyLabel || `已复制 · ${copy.dataset.copy.length} 字符`) : "浏览器拒绝了剪贴板，请手动选中复制");
    if (copy.dataset.key) {
      const route = parseRoute(location.hash);
      const next = copy.dataset.next ? copy.dataset.key : null;
      await render();
      if (next) {
        const domId = next.startsWith("ckf-") ? `${next.slice(4)}-closing` : next.replace(/^kf-/, "");
        document.getElementById(`p-${domId}`)?.scrollIntoView({ block: "center" });
      }
      if (route.view !== "prompts") $(`#inspector [data-key="${CSS.escape(copy.dataset.key)}"]`)?.focus();
    }
    return;
  }
  const jump = node.closest("[data-go]");
  if (jump && jump.dataset.go && !jump.disabled && !node.closest("a")) { go(jump.dataset.go); return; }
  const nav = node.closest("[data-shot-nav]");
  if (nav && nav.dataset.shotNav) { go(shotHref(nav.dataset.shotNav)); return; }
  const action = node.closest("[data-act]")?.dataset.act;
  if (action === "search") { openPalette(); return; }
  if (action === "theme") { S.theme = isDark() ? "light" : "dark"; local.set("theme", S.theme); applyTheme(); renderTop(parseRoute(location.hash)); return; }
  if (action === "save") { save(); return; }
  if (action === "close-ins") { goBack($("#inspector").dataset.back); return; }
  if (action === "copy-draft") { const ok = await writeClipboard($("#editor").value); toast(ok ? "已复制你的修改" : "浏览器拒绝了剪贴板，请手动选中复制"); return; }
  if (action === "reload-latest") {
    if (!confirm("载入最新版本会丢掉编辑框里还没保存的修改。确定吗？")) return;
    S.edit.dirty = false;
    render();
    return;
  }
  if (action === "clear-copied") {
    const tab = node.closest("[data-act]").dataset.tab;
    const keys = new Set($$(".pcard").map((card) => card.dataset.key));
    for (const key of [...S.copied]) if (keys.has(key)) S.copied.delete(key);
    local.set(`copied.${S.project}`, [...S.copied]);
    if (tab) render();
    return;
  }
  if (action === "expand") { node.closest("[data-act]").classList.toggle("clamp"); return; }
  const layout = node.closest("[data-layout]");
  if (layout) { S.layout = layout.dataset.layout; local.set("layout", S.layout); render(); return; }
  const filter = node.closest("[data-rf]");
  if (filter) {
    S.reviewFilter = filter.dataset.rf;
    const route = parseRoute(location.hash);
    if (route.view === "review" && route.arg && typeof history !== "undefined" && typeof history.replaceState === "function") {
      history.replaceState(null, "", `#/${route.ep}/review`);
      adoptEntry(S.navigation);
    }
    render();
    return;
  }
  const shot = node.closest("[data-shot]");
  if (shot && shot.dataset.shot && !node.closest("a") && !node.closest("video")) go(shotHref(shot.dataset.shot));
}

function shotHref(id) {
  const route = parseRoute(location.hash);
  const qs = location.hash.includes("?") ? `?${location.hash.split("?")[1]}` : "";
  return `#/${route.ep}/board/${id}${qs}`;
}

function onKey(event) {
  if ($("#agentPanel")?.open) return;
  if (event.key === "Escape" && $("#libtvPanel") && !$("#libtvPanel").hidden) {
    showLibTV(false);
    $("#libtvButton").focus();
    return;
  }
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || "");
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); openPalette(); return; }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") { if (S.edit) { event.preventDefault(); save(); } return; }
  const openDrawer = $(".asset-drawer[open]");
  if (openDrawer) {
    if (openDrawer.matches(".studio-shot-detail") && !typing && ["ArrowRight","ArrowLeft","j","k"].includes(event.key)) {
      const label = ["ArrowRight","j"].includes(event.key) ? "下一镜" : "上一镜";
      const link = [...openDrawer.querySelectorAll("nav a")].find(a => a.textContent === label);
      if (link) { event.preventDefault(); link.click(); }
    }
    return;
  }
  if (event.key === "Escape") {
    if (!$("#palette").hidden) { closePalette(); return; }
    if (!$("#inspector").hidden) { goBack($("#inspector").dataset.back); return; }
  }
  if (event.key === "/" && !typing && $("#palette").hidden) { event.preventDefault(); openPalette(); return; }
  const route = parseRoute(location.hash);
  if (route.view === "board" && route.arg && !typing && $("#palette").hidden && ["ArrowRight", "ArrowLeft", "j", "k"].includes(event.key)) {
    const E = S.episodes.get(route.ep);
    const shots = E?.board?.shots || [];
    const index = shots.findIndex((shot) => shot.id === route.arg);
    const next = shots[index + (event.key === "ArrowRight" || event.key === "j" ? 1 : -1)];
    if (next) go(shotHref(next.id));
  }
  if (event.key === "Enter" && event.target.classList?.contains("shot")) event.target.click();
}

function onHover(event) {
  const node = event.target.closest?.("[data-tip]");
  const tip = $("#tip");
  if (!node) { tip.hidden = true; return; }
  tip.replaceChildren();
  if (node.dataset.tipB) tip.append(element("b", "", node.dataset.tipB));
  tip.append(document.createTextNode(node.dataset.tip));
  tip.hidden = false;
  const box = node.getBoundingClientRect();
  tip.style.left = `${Math.min(innerWidth - tip.offsetWidth - 8, Math.max(8, box.left + box.width / 2 - tip.offsetWidth / 2))}px`;
  tip.style.top = `${Math.max(8, box.top - tip.offsetHeight - 8)}px`;
}

function onHashChange() {
  if (location.hash === S.lastHash) return;
  const entry = history.state?.desk;
  if (S.edit?.dirty && !confirm("当前修改还没有保存，确认离开吗？")) {
    const delta = S.navigation.position - (entry?.position ?? S.navigation.position + 1);
    if (delta) history.go(delta);
    return;
  }
  const restored = entry?.project === S.project && entry.hash === location.hash;
  adoptEntry(restored ? entry : {back: S.lastHash, position: (S.navigation?.position || 0) + 1});
  render(restored ? entry.view : null);
}

function selectProject(id) {
  if (S.edit?.dirty && !confirm("当前修改还没有保存，确认离开吗？")) { renderTop(parseRoute(location.hash)); return; }
  rememberView();
  S.edit = null;
  location.assign(location.pathname + "?" + query({project: id}) + "#/");
}

async function boot() {
  applyTheme();
  try {
    await establishSession();
    const data = await api("/api/projects");
    if (!data || !Array.isArray(data.projects)) throw new Error("invalid dashboard response");
    S.projects = data.projects;
    if (!S.projects.length) { $("#topbar").innerHTML = studioBrand; showError("这个目录中没有发现影片项目。"); return; }
    const requested = new URLSearchParams(location.search).get("project");
    const initial = requested || local.get("project", "");
    const id = S.projects.find(project => project.id === initial)?.id || S.projects[0].id;
    const loaded = await loadProject(id);
    if (!loaded) return;
    const url = new URL(location.href);
    url.searchParams.set("project", id);
    if (!url.hash) url.hash = "#/";
    history.replaceState(history.state, "", url);
    const previous = history.state?.desk;
    adoptEntry(previous?.project === id && previous.hash === location.hash ? previous : {position: 0});
    await render(S.navigation.view);
  } catch (error) {
    showError(friendlyFailure(error.message));
  }
}

let checkingRevision = false;
function previewBusy() {
  return document.hidden || S.edit?.dirty || S.libtvBusy || parseRoute(location.hash).page === "edit" ||
    document.querySelector("dialog.asset-lightbox[open], #agentPanel[open], input:focus, textarea:focus, select:focus") ||
    [...document.querySelectorAll("audio, video")].some(media => !media.paused && !media.ended);
}

async function refreshOnReturn(changesOnly = false) {
  if (checkingRevision || !S.project || previewBusy()) return;
  const project = S.project, hash = location.hash, sequence = S.projectSequence;
  checkingRevision = true;
  try {
    if (changesOnly) {
      if (!studioProject() || !S.tree?.revision) return;
      const {revision} = await api(`/api/preview-revision?${query({project})}`);
      if (project !== S.project || sequence !== S.projectSequence || hash !== location.hash ||
          !revision || revision === S.tree?.revision || previewBusy()) return;
    }
    if (!await refreshProject() || hash !== location.hash || previewBusy()) return;
    const expanded = [...document.querySelectorAll("#view details[open]")].map(d => d.querySelector("summary")?.textContent);
    rememberView();
    await render(S.navigation?.view);
    if (hash === location.hash && project === S.project) {
      for (const d of document.querySelectorAll("#view details")) {
        if (expanded.includes(d.querySelector("summary")?.textContent)) d.open = true;
      }
    }
  } catch (_error) {
    // Keep the last readable view while files are being replaced. Retry on the next tick.
  } finally {
    checkingRevision = false;
  }
}

function start() {
  document.addEventListener("click", (event) => { onClick(event); });
  document.addEventListener("keydown", onKey);
  document.addEventListener("mouseover", onHover);
  document.addEventListener("change", (event) => {
    const field = event.target;
    if (field.id === "episodeBatch") go("#/?page=" + encodeURIComponent(field.value));
    if (field.id === "projectSelect") selectProject(field.value);
  });
  addEventListener("hashchange", onHashChange);
  setInterval(() => refreshOnReturn(true), 3000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refreshOnReturn(); });
  addEventListener("beforeunload", (event) => { if (S.edit?.dirty) { event.preventDefault(); event.returnValue = ""; } });
  if (typeof matchMedia === "function") matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (S.theme === "auto") renderTop(parseRoute(location.hash)); });
  boot();
}

if (hasDocument && typeof window !== "undefined" && !window.__DESK_NO_START__) start();
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    S,
    aspectLabel,
    context,
    creatorEditable,
    creatorProjection,
    creatorSection,
    creatorStatus,
    creatorTitle,
    entryLocks,
    episodeName,
    fileLabel,
    findHeadingOffset,
    formatBytes,
    friendlyFailure,
    friendlyKey,
    highlight,
    hitHref,
    keyframeCopyUnits,
    lineShot,
    lineShots,
    loadEpisode,
    loadProject,
    mediaKind,
    musicCopyUnits,
    nextFor,
    parseRoute,
    parseSettingKey,
    pips,
    presence,
    readJsonLines,
    refreshProject,
    renderMarkdown,
    reviewNeedsAttention,
    reviewPassed,
    rhythmChecks,
    rhythmProfileRows,
    savedContentIsCurrent,
    seriesTodos,
    settingKey,
    stageMeta,
    stageState,
    viewEpisode,
    viewFilm,
    viewForPath,
    viewOverview,
    viewPrompts,
    viewReview,
    viewSettings,
    bindFilm,
    OWNER_SECTIONS,
    SECTION_ORDER,
  };
}
