// Gera os SVGs animados do perfil e atualiza o README.md
// Node 20+, sem dependências. Rode: PROFILE_TOKEN=xxx node scripts/generate.mjs
// Teste sem API: MOCK=1 node scripts/generate.mjs

import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';

const TOKEN = process.env.PROFILE_TOKEN || process.env.GITHUB_TOKEN;
const TZ = process.env.TIMEZONE || 'America/Cuiaba';
const MAX_COMMITS = Number(process.env.MAX_COMMITS || 800); // limite de commits analisados (API: 5000 req/h)
const MOCK = process.env.MOCK === '1';

const ROLES = [
  'Estudante de ADS',
  'Dev front-end em formação',
  'Apaixonada por React',
  'Sempre aprendendo algo novo',
];

const C = {
  bg: '#0d1117', card: '#161b22', border: '#30363d', text: '#e6edf3', muted: '#8b949e',
  p1: '#f0abfc', p2: '#d2a8ff', p3: '#a371f7', p4: '#8957e5', p5: '#6e40c9', deep: '#1a0b2e', track: '#21262d',
};
const SANS = "'Segoe UI', Ubuntu, 'Helvetica Neue', Arial, sans-serif";
const MONO = "ui-monospace, SFMono-Regular, Consolas, 'Liberation Mono', monospace";

// ---------- API ----------
async function gql(query, variables = {}) {
  const r = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const j = await r.json();
  if (j.errors) throw new Error(JSON.stringify(j.errors));
  return j.data;
}

async function rest(path) {
  const r = await fetch(`https://api.github.com${path}`, {
    headers: { Authorization: `bearer ${TOKEN}`, Accept: 'application/vnd.github+json' },
  });
  if (r.status === 409 || r.status === 404) return null; // repo vazio ou sem acesso
  if (!r.ok) throw new Error(`${r.status} ${path}`);
  return r.json();
}

// ---------- coleta ----------
async function collect() {
  const { viewer } = await gql(`{ viewer { login createdAt
    repositories(ownerAffiliations: OWNER, first: 100, isFork: false) { totalCount nodes { stargazerCount } } } }`);
  const login = viewer.login;
  const stars = viewer.repositories.nodes.reduce((a, r) => a + r.stargazerCount, 0);

  const startYear = new Date(viewer.createdAt).getUTCFullYear();
  const nowYear = new Date().getUTCFullYear();
  const days = [];
  const repos = new Map(); // nameWithOwner -> { commits, private }
  let prs = 0, yearTotal = 0;

  for (let y = startYear; y <= nowYear; y++) {
    const from = `${y}-01-01T00:00:00Z`;
    const to = y === nowYear ? new Date().toISOString() : `${y}-12-31T23:59:59Z`;
    const d = await gql(`query($from: DateTime!, $to: DateTime!) { viewer { contributionsCollection(from: $from, to: $to) {
      totalPullRequestContributions
      contributionCalendar { totalContributions weeks { contributionDays { date contributionCount } } }
      commitContributionsByRepository(maxRepositories: 100) { repository { nameWithOwner isPrivate } contributions { totalCount } }
    } } }`, { from, to });
    const cc = d.viewer.contributionsCollection;
    prs += cc.totalPullRequestContributions;
    if (y === nowYear) yearTotal = cc.contributionCalendar.totalContributions;
    for (const w of cc.contributionCalendar.weeks) for (const day of w.contributionDays) days.push(day);
    for (const c of cc.commitContributionsByRepository) {
      const k = c.repository.nameWithOwner;
      const cur = repos.get(k) || { commits: 0, private: c.repository.isPrivate };
      cur.commits += c.contributions.totalCount;
      repos.set(k, cur);
    }
  }

  // Linguagens pelos arquivos que VOCÊ alterou + horário dos commits
  const langs = {};
  const hours = [0, 0, 0, 0]; // madrugada, manhã, tarde, noite
  const totalCommits = [...repos.values()].reduce((a, r) => a + r.commits, 0) || 1;
  let budget = MAX_COMMITS;
  for (const [full, info] of [...repos.entries()].sort((a, b) => b[1].commits - a[1].commits)) {
    if (budget <= 0) break;
    const share = Math.max(5, Math.round((info.commits / totalCommits) * MAX_COMMITS));
    const want = Math.min(share, budget, info.commits);
    const shas = [];
    for (let page = 1; shas.length < want && page <= 10; page++) {
      const list = await rest(`/repos/${full}/commits?author=${login}&per_page=100&page=${page}`);
      if (!list || !list.length) break;
      shas.push(...list.map((c) => c.sha));
    }
    for (const sha of shas.slice(0, want)) {
      const c = await rest(`/repos/${full}/commits/${sha}`);
      budget--;
      if (!c) continue;
      if (c.parents && c.parents.length > 1) continue; // ignora merges
      const h = Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: TZ }).format(new Date(c.commit.author.date)));
      hours[h < 6 ? 0 : h < 12 ? 1 : h < 18 ? 2 : 3]++;
      for (const f of c.files || []) {
        const lang = languageOf(f.filename);
        if (lang) langs[lang] = (langs[lang] || 0) + f.additions + f.deletions;
      }
    }
  }

  // Atividade pública recente (repositórios privados nunca aparecem)
  const events = ((await rest(`/users/${login}/events?per_page=50`)) || []).filter((e) => e.public);

  return { login, stars, prs, yearTotal, repoCount: repos.size, days, langs, hours, events };
}

const EXT = {
  js: 'JavaScript', jsx: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', ts: 'TypeScript', tsx: 'TypeScript',
  py: 'Python', java: 'Java', kt: 'Kotlin', cs: 'C#', php: 'PHP', rb: 'Ruby', go: 'Go', rs: 'Rust',
  html: 'HTML', htm: 'HTML', css: 'CSS', scss: 'SCSS', sass: 'SCSS', less: 'Less', vue: 'Vue', svelte: 'Svelte',
  sql: 'SQL', dart: 'Dart', swift: 'Swift', sh: 'Shell', bash: 'Shell', c: 'C', h: 'C', cpp: 'C++', hpp: 'C++', cc: 'C++',
  blade: 'PHP', twig: 'Twig', ex: 'Elixir', exs: 'Elixir', lua: 'Lua', r: 'R',
};
const SKIP = /(^|\/)(node_modules|dist|build|vendor|coverage|\.next|out)\/|\.min\.|(package-lock|yarn|pnpm-lock|composer)\.(json|lock|yaml)$/i;
function languageOf(path) {
  if (SKIP.test(path)) return null;
  if (/(^|\/)Dockerfile$/.test(path)) return 'Dockerfile';
  const m = path.toLowerCase().match(/\.([a-z0-9]+)$/);
  if (!m) return null;
  if (path.toLowerCase().endsWith('.blade.php')) return 'PHP';
  return EXT[m[1]] || null;
}

function streaks(days) {
  const map = new Map(days.map((d) => [d.date, d.contributionCount]));
  const dates = [...map.keys()].sort();
  let longest = 0, run = 0, prev = null;
  for (const d of dates) {
    if (map.get(d) > 0) {
      run = prev && dayDiff(prev, d) === 1 && map.get(prev) > 0 ? run + 1 : 1;
      longest = Math.max(longest, run);
    }
    prev = d;
  }
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
  let i = dates.lastIndexOf(today);
  if (i < 0) i = dates.length - 1;
  if (i >= 0 && !(map.get(dates[i]) > 0)) i--; // hoje ainda sem commit não quebra a sequência
  let current = 0, since = null;
  while (i >= 0 && map.get(dates[i]) > 0) { current++; since = dates[i]; i--; }
  return { current, longest, since };
}
function dayDiff(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 864e5); }
function fmtDate(iso) { if (!iso) return '—'; const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}`; }
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const num = (n) => new Intl.NumberFormat('pt-BR').format(n);

// ---------- SVGs ----------
function headerSvg() {
  const W = 850, H = 300, cx = W / 2;
  const letters = [['L', -125], ['u', -52], ['m', 38], ['a', 125]];
  const fs = 20, cw = fs * 0.6, slot = 100 / ROLES.length;
  const typing = ROLES.map((r, i) => {
    const w = r.length * cw, x = cx - w / 2, s = i * slot;
    const k = (p) => (s + p * slot).toFixed(2) + '%';
    const css = `@keyframes t${i}{0%,${k(0)}{transform:scaleX(0);animation-timing-function:steps(${r.length})}${k(0.35)}{transform:scaleX(1)}${k(0.8)}{transform:scaleX(1);animation-timing-function:steps(${r.length})}${k(0.97)},100%{transform:scaleX(0)}}
@keyframes c${i}{0%,${k(0)}{transform:translateX(0);opacity:${i === 0 ? 1 : 0};animation-timing-function:steps(${r.length})}${k(0.001)}{opacity:1}${k(0.35)}{transform:translateX(${w}px)}${k(0.8)}{transform:translateX(${w}px);animation-timing-function:steps(${r.length})}${k(0.97)}{transform:translateX(0);opacity:1}${k(0.98)},100%{opacity:0}}
.t${i}{animation:t${i} 16s infinite;transform-origin:${x}px 0}.c${i}{animation:c${i} 16s infinite}`;
    const svg = `<clipPath id="cp${i}"><rect class="t${i}" x="${x}" y="200" width="${w}" height="30"/></clipPath>
<text x="${x}" y="222" font-family="${MONO}" font-size="${fs}" fill="${C.text}" clip-path="url(#cp${i})">${esc(r)}</text>
<g class="c${i}"><rect class="blink" x="${x + 2}" y="203" width="10" height="24" fill="${C.p1}"/></g>`;
    return { css, svg };
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Luma: ${esc(ROLES.join(', '))}">
<style>
@keyframes wave{to{transform:translateX(-850px)}}
@keyframes hop{0%,60%,100%{transform:translateY(0) rotate(0)}30%{transform:translateY(-16px) rotate(-6deg)}}
@keyframes float{0%,100%{transform:translateY(0)}50%{transform:translateY(-14px)}}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes blink{50%{opacity:0}}
.l{transform-box:fill-box;transform-origin:center bottom;animation:hop 2.8s ease-in-out infinite}
.w1{animation:wave 9s linear infinite}.w2{animation:wave 6s linear infinite reverse}
.f1{animation:float 6s ease-in-out infinite}.f2{animation:float 8s ease-in-out infinite reverse}
.sp{transform-box:fill-box;transform-origin:center;animation:spin 18s linear infinite}
.blink{animation:blink 1s step-end infinite}
${typing.map((t) => t.css).join('\n')}
</style>
<defs>
<clipPath id="r"><rect width="${W}" height="${H}" rx="16"/></clipPath>
<filter id="blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="40"/></filter>
<linearGradient id="g2" gradientUnits="userSpaceOnUse" x1="${cx - 480}" x2="${cx - 160}" y1="0" y2="0" spreadMethod="repeat">
<stop offset="0" stop-color="${C.p1}"/><stop offset=".5" stop-color="${C.p3}"/><stop offset="1" stop-color="${C.p1}"/>
<animateTransform attributeName="gradientTransform" type="translate" values="0 0;320 0" dur="3s" repeatCount="indefinite"/>
</linearGradient>
</defs>
<g clip-path="url(#r)">
<rect width="${W}" height="${H}" fill="${C.deep}"/>
<circle class="f1" cx="160" cy="110" r="70" fill="${C.p5}" opacity=".45" filter="url(#blur)"/>
<circle class="f2" cx="690" cy="110" r="90" fill="#c026d3" opacity=".3" filter="url(#blur)"/>
<g class="sp" fill="none" stroke="${C.p2}" stroke-width="1.5" opacity=".8"><circle cx="760" cy="70" r="30" stroke-dasharray="4 8"/><circle cx="760" cy="70" r="18"/></g>
<path class="f1" d="M58 222l-12 12 12 12M82 222l12 12-12 12" fill="none" stroke="${C.p3}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
<text x="${cx}" y="62" text-anchor="middle" font-family="${MONO}" font-size="15" fill="${C.p2}">&gt; Olá, mundo! Eu sou a</text>
${letters.map(([ch, dx], i) => `<text class="l" style="animation-delay:${(i * 0.15).toFixed(2)}s" x="${cx + dx}" y="170" text-anchor="middle" font-family="${SANS}" font-size="104" font-weight="800" fill="url(#g2)">${ch}</text>`).join('\n')}
${typing.map((t) => t.svg).join('\n')}
<g class="w1"><path d="M0 255 C106 285 212 225 318 255 S530 285 636 255 S848 225 954 255 S1166 285 1272 255 S1484 225 1700 255 V300 H0Z" fill="${C.p5}" opacity=".45"/></g>
<g class="w2"><path d="M0 272 C106 250 212 295 318 272 S530 250 636 272 S848 295 954 272 S1166 250 1272 272 S1484 295 1700 272 V300 H0Z" fill="${C.bg}"/></g>
</g>
</svg>`;
}

function statsSvg(d, st) {
  const W = 850, H = 312;
  const tiles = [
    [num(d.yearTotal), `contribuições em ${new Date().getFullYear()}`],
    [num(d.repoCount), 'repositórios em que contribuí'],
    [num(d.prs), 'pull requests'],
    [num(d.stars), 'estrelas recebidas'],
  ];
  const tw = (W - 37) / 4;
  const sum = d.hours.reduce((a, b) => a + b, 0) || 1;
  const pct = d.hours.map((h) => Math.round((h / sum) * 100));
  const order = [1, 2, 3, 0];
  const names = ['Madrugada', 'Manhã', 'Tarde', 'Noite'];
  const top = pct.indexOf(Math.max(...pct));
  const persona = ['Coruja da madrugada', 'Madrugadora', 'Dev da tarde', 'Coruja noturna'][top];
  const R = 46, circ = 2 * Math.PI * R;
  const ratio = st.longest ? Math.min(1, st.current / st.longest) : 0;
  const pw = (W - 13) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Estatísticas do GitHub">
<style>
@keyframes rise{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
@keyframes grow{from{transform:scaleX(0)}to{transform:scaleX(1)}}
@keyframes ring{from{stroke-dashoffset:${circ}}}
.r{opacity:0;animation:rise .7s ease-out forwards}
.b{transform-box:fill-box;transform-origin:left;transform:scaleX(0);animation:grow 1.4s cubic-bezier(.2,.8,.2,1) forwards}
.ring{animation:ring 1.6s ease-out}
text{font-family:${SANS}}
</style>
${tiles.map(([v, l], i) => `<g class="r" style="animation-delay:${i * 0.1}s"><rect x="${i * (tw + 12) + 0.5}" y="0.5" width="${tw}" height="100" rx="12" fill="${C.card}" stroke="${C.border}"/>
<text x="${i * (tw + 12) + 18}" y="50" font-size="32" font-weight="700" fill="${C.p2}">${v}</text>
<text x="${i * (tw + 12) + 18}" y="78" font-size="13" fill="${C.muted}">${esc(l)}</text></g>`).join('\n')}
<g class="r" style="animation-delay:.4s"><rect x="0.5" y="112.5" width="${pw}" height="198" rx="12" fill="${C.card}" stroke="${C.border}"/>
<g transform="translate(78 211) rotate(-90)"><circle r="${R}" fill="none" stroke="${C.track}" stroke-width="9"/>
<circle class="ring" r="${R}" fill="none" stroke="${C.p3}" stroke-width="9" stroke-linecap="round" stroke-dasharray="${circ}" stroke-dashoffset="${circ * (1 - ratio)}"/></g>
<text x="78" y="219" text-anchor="middle" font-size="24" font-weight="700" fill="${C.text}">${st.current}</text>
<text x="150" y="180" font-size="16" font-weight="600" fill="${C.text}">Dias seguidos codando</text>
<text x="150" y="208" font-size="14" fill="${C.muted}">Recorde: ${st.longest} dias</text>
<text x="150" y="232" font-size="14" fill="${C.muted}">Desde ${fmtDate(st.since)}</text></g>
<g class="r" style="animation-delay:.5s"><rect x="${pw + 12.5}" y="112.5" width="${pw}" height="198" rx="12" fill="${C.card}" stroke="${C.border}"/>
<text x="${pw + 32}" y="148" font-size="15" font-weight="600" fill="${C.text}">Quando eu programo: <tspan fill="${C.p1}">${persona}</tspan></text>
${order.map((h, j) => {
    const y = 180 + j * 30, bx = pw + 130, bw = pw - 180;
    return `<text x="${pw + 32}" y="${y + 9}" font-size="13" fill="${C.muted}">${names[h]}</text>
<rect x="${bx}" y="${y}" width="${bw}" height="9" rx="4.5" fill="${C.track}"/>
<rect class="b" style="animation-delay:${0.6 + j * 0.15}s" x="${bx}" y="${y}" width="${Math.max(4, (bw * pct[h]) / 100)}" height="9" rx="4.5" fill="${C.p3}"/>
<text x="${pw + pw - 4}" y="${y + 9}" text-anchor="end" font-size="13" fill="${C.text}">${pct[h]}%</text>`;
  }).join('\n')}</g>
</svg>`;
}

function languagesSvg(langs) {
  const W = 850, H = 80;
  const total = Object.values(langs).reduce((a, b) => a + b, 0) || 1;
  const sorted = Object.entries(langs).sort((a, b) => b[1] - a[1]);
  const top = sorted.slice(0, 5);
  const rest = sorted.slice(5).reduce((a, [, v]) => a + v, 0);
  if (rest) top.push(['Outras', rest]);
  const palette = [C.p1, C.p2, C.p3, C.p4, C.p5, C.muted];
  let x = 0, lx = 0;
  const bars = [], legend = [];
  top.forEach(([name, v], i) => {
    const w = (v / total) * W, p = ((v / total) * 100).toFixed(1).replace('.', ',');
    bars.push(`<rect class="b" style="animation-delay:${i * 0.15}s" x="${x}" y="0" width="${Math.max(0, w - 3)}" height="14" fill="${palette[i]}"/>`);
    x += w;
    legend.push(`<g class="r" style="animation-delay:${0.3 + i * 0.1}s"><circle cx="${lx + 6}" cy="46" r="6" fill="${palette[i]}"/><text x="${lx + 18}" y="51" font-size="14" fill="${C.text}">${esc(name)} <tspan fill="${C.muted}">${p}%</tspan></text></g>`);
    lx += 30 + (name.length + p.length + 2) * 8.2;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Linguagens: ${esc(top.map(([n, v]) => `${n} ${Math.round((v / total) * 100)}%`).join(', '))}">
<style>
@keyframes grow{from{transform:scaleX(0)}to{transform:scaleX(1)}}
@keyframes rise{from{opacity:0}to{opacity:1}}
.b{transform-box:fill-box;transform-origin:left;transform:scaleX(0);animation:grow 1.2s cubic-bezier(.2,.8,.2,1) forwards}
.r{opacity:0;animation:rise .6s ease-out forwards}
text{font-family:${SANS}}
</style>
<clipPath id="bar"><rect width="${W}" height="14" rx="7"/></clipPath>
<rect width="${W}" height="14" rx="7" fill="${C.card}"/>
<g clip-path="url(#bar)">${bars.join('')}</g>
${legend.join('\n')}
</svg>`;
}

// ---------- README ----------
function describe(e) {
  const repo = e.repo.name;
  const link = `[${repo}](https://github.com/${repo})`;
  switch (e.type) {
    case 'PushEvent': return `Fez push em ${link}`;
    case 'CreateEvent': return e.payload.ref_type === 'repository' ? `Criou o repositório ${link}` : `Criou ${e.payload.ref_type === 'tag' ? 'a tag' : 'a branch'} \`${e.payload.ref}\` em ${link}`;
    case 'PullRequestEvent': return e.payload.action === 'opened' ? `Abriu um pull request em ${link}` : e.payload.pull_request?.merged ? `Teve um pull request aceito em ${link}` : null;
    case 'PullRequestReviewEvent': return `Revisou um pull request em ${link}`;
    case 'IssuesEvent': return e.payload.action === 'opened' ? `Abriu uma issue em ${link}` : null;
    case 'WatchEvent': return `Deu estrela em ${link}`;
    case 'ReleaseEvent': return `Publicou uma release em ${link}`;
    case 'ForkEvent': return `Fez fork de ${link}`;
    default: return null;
  }
}

function replaceBlock(md, tag, content) {
  const re = new RegExp(`(<!--${tag}:START-->)[\\s\\S]*?(<!--${tag}:END-->)`);
  return md.replace(re, `$1${content}$2`);
}

function updateReadme(d) {
  let md = readFileSync('README.md', 'utf8');
  const seen = new Set(), lines = [];
  for (const e of d.events) {
    const t = describe(e);
    if (!t) continue;
    const key = t;
    if (seen.has(key)) continue;
    seen.add(key);
    const date = fmtDate(new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(e.created_at)));
    lines.push(`- ${t} · <sub>${date}</sub>`);
    if (lines.length === 5) break;
  }
  md = replaceBlock(md, 'ACTIVITY', `\n${lines.join('\n') || '- Nada público por aqui ainda'}\n`);
  const push = d.events.find((e) => e.type === 'PushEvent');
  const repoName = push ? push.repo.name.split('/')[1] : '...';
  const badge = encodeURIComponent(repoName.replace(/-/g, '--').replace(/_/g, '__'));
  md = replaceBlock(md, 'NOW', `<img src="https://img.shields.io/badge/codando_agora_em-${badge}-6e40c9?style=flat-square&labelColor=1a0b2e" alt="Codando agora em ${esc(repoName)}">`);
  const now = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' }).format(new Date());
  md = replaceBlock(md, 'UPDATED', now);
  writeFileSync('README.md', md);
}

// ---------- main ----------
function mockData() {
  const days = [];
  const start = Date.parse('2025-12-16');
  for (let i = 0; i <= 365; i++) days.push({ date: new Date(start + i * 864e5).toISOString().slice(0, 10), contributionCount: i > 340 || Math.sin(i) > -0.2 ? 3 : 0 });
  return {
    login: 'lumamantelli', stars: 12, prs: 87, yearTotal: 1240, repoCount: 23, days,
    langs: { TypeScript: 5200, JavaScript: 3100, PHP: 1800, CSS: 900, SQL: 400, HTML: 300, Shell: 50 },
    hours: [12, 40, 90, 140],
    events: [
      { type: 'PushEvent', public: true, repo: { name: 'lumamantelli/formulario-de-cadastro' }, created_at: new Date().toISOString(), payload: {} },
      { type: 'WatchEvent', public: true, repo: { name: 'Platane/snk' }, created_at: new Date().toISOString(), payload: {} },
    ],
  };
}

const data = MOCK ? mockData() : await collect();
const st = streaks(data.days);
mkdirSync('assets', { recursive: true });
writeFileSync('assets/header.svg', headerSvg());
writeFileSync('assets/stats.svg', statsSvg(data, st));
writeFileSync('assets/languages.svg', languagesSvg(data.langs));
updateReadme(data);
console.log(`ok: ${data.repoCount} repositórios, ${Object.keys(data.langs).length} linguagens, sequência ${st.current}/${st.longest}`);
