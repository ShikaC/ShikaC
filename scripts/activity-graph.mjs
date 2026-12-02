/**
 * 生成最近 30 天 GitHub 贡献平滑曲线 SVG（莫兰迪蓝主题）。
 *
 * 运行方式：
 * - 生产模式（GitHub Actions）：设置 GITHUB_TOKEN 后执行 `node scripts/activity-graph.mjs`
 * - 本地预览模式（无需联网）：执行 `node scripts/activity-graph.mjs --demo`
 *
 * 设计约束：
 * - 零外部依赖，仅使用 Node 20+ 原生 API。
 * - 输出透明背景 SVG，通过 `@media (prefers-color-scheme: dark)` 原生适配 GitHub 深浅色主题。
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const USERNAME = process.env.GITHUB_USERNAME || "ShikaC";
const OUTPUT_PATH = path.resolve(process.cwd(), "assets/activity-graph.svg");
const DAYS_COUNT = 30;
const IS_DEMO = process.argv.includes("--demo");

/**
 * 格式化 UTC 日期为 YYYY-MM-DD。
 */
function formatUtcDate(date) {
  return date.toISOString().slice(0, 10);
}

/**
 * 生成本地预览用的 30 天示例贡献数据。
 */
function createDemoDays() {
  const sampleCounts = [
    2, 5, 3, 0, 4, 8, 6, 1, 0, 3,
    7, 11, 9, 4, 2, 0, 6, 13, 10, 5,
    3, 8, 12, 7, 4, 2, 9, 14, 11, 6,
  ];
  const today = new Date();
  return sampleCounts.map((count, index) => {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
    d.setUTCDate(d.getUTCDate() - (DAYS_COUNT - 1 - index));
    return { date: formatUtcDate(d), contributionCount: count };
  });
}

/**
 * 调用 GitHub GraphQL API 拉取最近 30 天（含当天）贡献记录。
 */
async function fetchContributionDays(username, token) {
  const to = new Date();
  const from = new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate()));
  from.setUTCDate(from.getUTCDate() - (DAYS_COUNT - 1));

  const query = `
    query($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) {
        contributionsCollection(from: $from, to: $to) {
          contributionCalendar {
            weeks {
              contributionDays {
                date
                contributionCount
              }
            }
          }
        }
      }
    }
  `;

  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": `${username}-activity-graph`,
    },
    body: JSON.stringify({
      query,
      variables: {
        login: username,
        from: from.toISOString(),
        to: to.toISOString(),
      },
    }),
  });

  if (!response.ok) {
    throw new Error(`GitHub GraphQL 请求失败：HTTP ${response.status}`);
  }

  const payload = await response.json();
  if (payload.errors?.length) {
    throw new Error(`GitHub GraphQL 返回错误：${payload.errors.map((e) => e.message).join("; ")}`);
  }

  const weeks = payload.data?.user?.contributionsCollection?.contributionCalendar?.weeks;
  if (!Array.isArray(weeks)) {
    throw new Error(`未找到用户 ${username} 的贡献日历数据`);
  }

  const allDays = weeks.flatMap((week) => week.contributionDays);
  const sliced = allDays.slice(-DAYS_COUNT);
  if (sliced.length !== DAYS_COUNT) {
    throw new Error(`期望 ${DAYS_COUNT} 天数据，实际获取 ${sliced.length} 天`);
  }
  return sliced;
}

/**
 * 计算纵轴刻度上限，保证网格线取整且在全 0 提交时依然可正常绘制。
 */
function computeNiceMax(peak) {
  if (peak <= 0) return 4;
  if (peak <= 4) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(peak));
  const normalized = peak / magnitude;
  let niceFactor = 1;
  if (normalized <= 1.2) niceFactor = 1.2;
  else if (normalized <= 1.6) niceFactor = 1.6;
  else if (normalized <= 2) niceFactor = 2;
  else if (normalized <= 4) niceFactor = 4;
  else if (normalized <= 8) niceFactor = 8;
  else niceFactor = 10;
  return Math.ceil((niceFactor * magnitude) / 4) * 4;
}

/**
 * 使用三次贝塞尔曲线连接折线点，并限制控制点纵向范围避免下穿基线。
 */
function buildSmoothLinePath(points, baseY) {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;

  const tension = 0.38;
  let d = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;

  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const dx = (p1.x - p0.x) * tension;
    const cx1 = p0.x + dx;
    const cy1 = Math.min(p0.y, baseY);
    const cx2 = p1.x - dx;
    const cy2 = Math.min(p1.y, baseY);
    d += ` C ${cx1.toFixed(2)} ${cy1.toFixed(2)}, ${cx2.toFixed(2)} ${cy2.toFixed(2)}, ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`;
  }

  return d;
}

/**
 * 渲染莫兰迪蓝 30 天贡献曲线 SVG。
 */
function renderSvg(days) {
  const width = 1000;
  const height = 258;
  const padLeft = 44;
  const padRight = 22;
  const padTop = 44;
  const padBottom = 34;

  const plotWidth = width - padLeft - padRight;
  const plotHeight = height - padTop - padBottom;
  const baseY = padTop + plotHeight;

  const counts = days.map((d) => d.contributionCount);
  const total = counts.reduce((sum, n) => sum + n, 0);
  const activeDays = counts.filter((n) => n > 0).length;
  const peak = Math.max(...counts, 0);
  const yMax = computeNiceMax(peak);

  const points = days.map((day, index) => {
    const ratioX = index / (days.length - 1);
    const ratioY = day.contributionCount / yMax;
    return {
      x: padLeft + ratioX * plotWidth,
      y: baseY - ratioY * plotHeight,
      date: day.date,
      count: day.contributionCount,
    };
  });

  const linePath = buildSmoothLinePath(points, baseY);
  const first = points[0];
  const last = points[points.length - 1];
  const areaPath = `${linePath} L ${last.x.toFixed(2)} ${baseY.toFixed(2)} L ${first.x.toFixed(2)} ${baseY.toFixed(2)} Z`;

  // 4 条水平网格线与纵轴数字
  const gridSteps = 4;
  const gridLines = [];
  for (let i = 0; i <= gridSteps; i += 1) {
    const y = padTop + (plotHeight * i) / gridSteps;
    const labelValue = Math.round(yMax * (1 - i / gridSteps));
    gridLines.push(
      `  <line class="grid-line" x1="${padLeft}" y1="${y.toFixed(2)}" x2="${width - padRight}" y2="${y.toFixed(2)}" />`,
      `  <text class="axis-label" x="${padLeft - 10}" y="${(y + 3.5).toFixed(2)}" text-anchor="end">${labelValue}</text>`
    );
  }

  // 每隔 5 天以及最后一天标注 MM/DD
  const xTickIndices = [0, 5, 10, 15, 20, 25, days.length - 1];
  const xLabels = xTickIndices.map((idx) => {
    const pt = points[idx];
    const mmdd = pt.date.slice(5).replace("-", "/");
    const anchor = idx === 0 ? "start" : idx === days.length - 1 ? "end" : "middle";
    return `  <text class="axis-label" x="${pt.x.toFixed(2)}" y="${height - 10}" text-anchor="${anchor}">${mmdd}</text>`;
  });

  const summaryText = `${total} contributions · ${activeDays} active days · peak ${peak}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="${USERNAME} 30-day GitHub activity graph: ${summaryText}">
  <defs>
    <style>
      .meta {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
        font-size: 11.5px;
        fill: #59636e;
      }
      .axis-label {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
        font-size: 10.5px;
        fill: #6e7781;
      }
      .grid-line {
        stroke: #d0d7de;
        stroke-opacity: 0.72;
        stroke-width: 1;
        stroke-dasharray: 2 4;
      }
      .endpoint-ring {
        fill: #ffffff;
        stroke: #6E8EAE;
        stroke-width: 2.5;
      }
      @media (prefers-color-scheme: dark) {
        .meta { fill: #8c959f; }
        .axis-label { fill: #8b949e; }
        .grid-line { stroke: #30363d; stroke-opacity: 0.9; }
        .endpoint-ring { fill: #0d1117; stroke: #8FAAC4; }
      }
    </style>
    <linearGradient id="activity-stroke" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#5B7B9A" />
      <stop offset="52%" stop-color="#7A99B8" />
      <stop offset="100%" stop-color="#A8C0D6" />
    </linearGradient>
    <linearGradient id="activity-fill" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#6E8EAE" stop-opacity="0.26" />
      <stop offset="68%" stop-color="#8FAAC4" stop-opacity="0.07" />
      <stop offset="100%" stop-color="#B4C8DC" stop-opacity="0" />
    </linearGradient>
  </defs>

  <text class="meta" x="${padLeft}" y="22">${summaryText}</text>

${gridLines.join("\n")}

  <path d="${areaPath}" fill="url(#activity-fill)" />
  <path d="${linePath}" fill="none" stroke="#7A99B8" stroke-opacity="0.18" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" />
  <path id="activity-line" d="${linePath}" fill="none" stroke="url(#activity-stroke)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />

  <circle class="endpoint-ring" cx="${last.x.toFixed(2)}" cy="${last.y.toFixed(2)}" r="5.5" />
  <circle cx="${last.x.toFixed(2)}" cy="${last.y.toFixed(2)}" r="2.6" fill="#B8CFE3" />

${xLabels.join("\n")}
</svg>
`;
}

/**
 * 校验生成结果满足核心约束（无实心背景 rect、包含深色模式适配与主曲线）。
 */
function validateSvg(svg) {
  const checks = [
    ['id="activity-line"', "缺少主曲线路径"],
    ['id="activity-stroke"', "缺少莫兰迪蓝渐变定义"],
    ["prefers-color-scheme: dark", "缺少深色模式适配规则"],
  ];
  for (const [needle, message] of checks) {
    if (!svg.includes(needle)) {
      throw new Error(`SVG 校验失败：${message}`);
    }
  }
  if (svg.includes("<rect")) {
    throw new Error("SVG 校验失败：检测到背景 rect，透明画布约束被破坏");
  }
}

async function main() {
  let days;
  if (IS_DEMO) {
    days = createDemoDays();
  } else {
    const token = process.env.GITHUB_TOKEN;
    if (!token) {
      throw new Error("缺少 GITHUB_TOKEN 环境变量。本地预览请使用：node scripts/activity-graph.mjs --demo");
    }
    days = await fetchContributionDays(USERNAME, token);
  }

  const svg = renderSvg(days);
  validateSvg(svg);

  await mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  await writeFile(OUTPUT_PATH, svg, "utf8");
  console.log(`已生成 ${OUTPUT_PATH}（模式：${IS_DEMO ? "demo" : "live"}，用户：${USERNAME}）`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
