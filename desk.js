const byId = (id) => document.getElementById(id);
const getLocal = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem("newsdesk-" + key)) ?? fallback; }
  catch { return fallback; }
};
const putLocal = (key, value) => localStorage.setItem("newsdesk-" + key, JSON.stringify(value));
const make = (tag, text, attrs = {}) => {
  const node = document.createElement(tag);
  node.textContent = text ?? "";
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
};
const getJSON = async (path) => {
  const response = await fetch(path, {cache: "no-cache"});
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
};
const fold = (text) => String(text ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("đ", "d");
const validURL = (value) => {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url : null;
  } catch { return null; }
};
const external = (text, url) => make("a", text, {href: url, target: "_blank", rel: "noopener"});
const clock = new Intl.DateTimeFormat("zh-TW", {timeZone: "Asia/Taipei", dateStyle: "short", timeStyle: "short"});
const articleID = (row) => row.track + ":" + fold(row.title).replace(/[^\p{L}\p{N}]+/gu, " ").trim();

let config = {};
let track = "lt";
let stories = [];
let visible = [];
let selected = [];
let lastIndex = null;
let marks = getLocal("marks", {});
let manual = getLocal("manual", []);
const supplements = getLocal("supplements", {});
let loading = false;

function setLinks() {
  const current = config[track];
  const region = byId("region").value;
  const sites = region ? current.sources[region] : Object.values(current.sources).flat();
  const compact = region || sites.length <= 14 ? sites : Object.values(current.sources).map(group => group[0]);
  const named = (values) => "(" + values.map(v => '"' + v + '"').join(" OR ") + ")";
  const terms = byId("keywords").value.trim();
  const topic = current.topics.length ? named(current.topics.slice(0, 5)) : "";
  const period = {12:"12h",24:"1d",72:"3d",720:"30d"}[byId("period").value];
  const scope = "(" + compact.map(v => "site:" + v).join(" OR ") + ")";
  const query = [named(current.words.slice(0, 4)), topic, terms ? named([terms.replaceAll('"', "")]) : "", scope, "when:" + period].filter(Boolean).join(" ");
  const url = new URL("https://news.google.com/search");
  url.search = new URLSearchParams({q:query, hl:current.locale, gl:current.edition, ceid:current.edition+":"+current.locale.split("-")[0]});
  byId("news-link").href = url;
  byId("coverage").textContent = compact.length < sites.length
    ? "跨區補搜涵蓋各地代表媒體。選擇地區可搜尋該地的完整清單。"
    : "補搜會以所選媒體網域與關鍵詞開啟 Google 新聞。";
  byId("terms").textContent = current.words.join(" · ");
  byId("domains").textContent = sites.join(" · ");
  const socialTopic = current.topics.length ? ' "' + current.topics[0] + '"' : "";
  const socialTerm = current.words[0] + socialTopic + (terms ? " " + terms : "");
  byId("social").replaceChildren(
    external("Bluesky", "https://bsky.app/search?q=" + encodeURIComponent(socialTerm + " lang:" + track)),
    external("Facebook", "https://www.facebook.com/search/posts/?q=" + encodeURIComponent(socialTerm)),
    external("X", "https://x.com/search?f=live&q=" + encodeURIComponent(socialTerm + " lang:" + track))
  );
}

function selectTrack(key) {
  track = key;
  selected = [];
  for (const button of byId("tracks").children) button.setAttribute("aria-pressed", String(button.dataset.track === track));
  byId("section-title").textContent = config[key].title;
  byId("description").textContent = config[key].description;
  const period = byId("period");
  period.querySelector('option[value="720"]')?.remove();
  if (key === "id" || key === "vi") {
    period.append(make("option", "最近 30 天", {value:"720"}));
    period.value = "720";
  } else {
    period.value = "24";
  }
  byId("region").replaceChildren(make("option", "全部地區", {value:""}),
    ...Object.keys(config[key].sources).map(region => make("option", region)));
  byId("keywords").value = supplements[key] ?? "";
  setLinks();
  render();
}

function changeMark(row, field) {
  const id = articleID(row);
  marks[id] = {...marks[id], [field]: !marks[id]?.[field]};
  putLocal("marks", marks);
  render();
}

function compare(row) {
  const id = articleID(row);
  const picked = selected.findIndex(item => articleID(item) === id);
  if (picked >= 0) selected.splice(picked, 1);
  else if (selected.length < 2) selected.push(row);
  render();
}

function renderComparison() {
  const panel = byId("compare");
  byId("count").textContent = selected.length;
  panel.replaceChildren(make("h3", "逐筆比對"));
  if (!selected.length) {
    panel.append(make("p", "從報導清單選擇兩則新聞。"));
    return;
  }
  const table = make("table");
  const fields = {title:"原文標題",source:"來源",date:"發布時間",event:"人物與事件",summary:"摘要"};
  for (const [field, label] of Object.entries(fields)) {
    const row = table.insertRow();
    row.append(make("th", label, {scope:"row"}));
    for (const item of selected) {
      const cell = row.insertCell();
      if (field === "title") cell.append(external(item.title, item.url));
      else cell.textContent = field === "date" ? clock.format(new Date(item.date)) : item[field] || "—";
    }
  }
  panel.append(table);
}

function createStory(row) {
  const article = make("article");
  const heading = make("h3");
  heading.append(external(row.title, row.url));
  const meta = make("div", null, {class:"meta"});
  meta.append(make("span", row.type, {class:"tag"}), make("span", [row.source, row.region].filter(Boolean).join(" · ")),
    make("time", clock.format(new Date(row.date)), {datetime:row.date}));
  article.append(meta, heading);
  if (row.event) article.append(make("p", row.event));
  if (row.summary) article.append(make("p", row.summary));
  if (row.copies?.length) {
    const duplicates = make("details");
    duplicates.append(make("summary", "相關來源 " + row.copies.length + " 則"));
    const links = make("ul");
    for (const copy of row.copies) {
      if (!validURL(copy.url)) continue;
      const li = make("li");
      li.append(external(copy.source, copy.url));
      links.append(li);
    }
    duplicates.append(links);
    article.append(duplicates);
  }
  const actions = make("div", null, {class:"row-actions"});
  const mark = marks[articleID(row)] ?? {};
  const buttons = [
    [mark.read ? "已讀" : "標為已讀", mark.read, () => changeMark(row, "read")],
    [mark.star ? "已收藏" : "收藏", mark.star, () => changeMark(row, "star")],
    ["加入比對", selected.some(item => articleID(item) === articleID(row)), () => compare(row)]
  ];
  for (const [label, pressed, action] of buttons) {
    const button = make("button", label, {"aria-pressed":String(Boolean(pressed))});
    if (label === "加入比對" && !pressed && selected.length >= 2) button.disabled = true;
    button.addEventListener("click", action);
    actions.append(button);
  }
  article.append(actions);
  return article;
}

function render() {
  if (!config[track]) return;
  const type = byId("type").value;
  const region = byId("region").value;
  const view = byId("view").value;
  const query = fold(byId("query").value.trim());
  const start = Date.now() - Number(byId("period").value) * 3600000;
  const rows = new Map();
  for (const row of [...manual, ...stories]) {
    const id = articleID(row);
    if (!rows.has(id) || row.local) rows.set(id, row);
  }
  visible = [...rows.values()].filter(row => {
    const mark = marks[articleID(row)] ?? {};
    return row.track === track && Date.parse(row.date) >= start && validURL(row.url)
      && (!type || row.type === type) && (!region || row.region === region)
      && (view === "all" || (view === "unread" ? !mark.read : mark.star))
      && fold([row.title, row.source, row.summary, row.event].join(" ")).includes(query);
  }).sort((a,b) => Date.parse(b.date) - Date.parse(a.date));
  byId("list").replaceChildren(...visible.map(createStory));
  if (!visible.length) byId("list").append(make("div", "所選條件下暫無報導。可延長時段、清除篩選或開啟新聞補搜。", {class:"panel muted"}));
  const result = lastIndex?.status?.[track];
  const updated = lastIndex?.updatedAt ? " · 索引更新 " + clock.format(new Date(lastIndex.updatedAt)) : "";
  const connection = result ? " · " + result.ok + " 組查詢成功" + (result.failed ? "，" + result.failed + " 組暫時失敗" : "") : "";
  byId("status").textContent = loading ? "正在重新載入報導…" :
    visible.length + " 則" + updated + connection + (lastIndex ? "" : " · 目前無法載入自動索引，可使用新聞補搜。");
  byId("export").disabled = visible.length === 0;
  renderComparison();
}

async function refresh() {
  if (loading) return;
  loading = true;
  byId("refresh").disabled = true;
  render();
  try {
    lastIndex = await getJSON("./news.json");
    stories = lastIndex.articles;
  } catch (error) {
    console.warn("News index unavailable", error);
  } finally {
    loading = false;
    byId("refresh").disabled = false;
    render();
  }
}

function csvCell(value) {
  const clean = String(value ?? "");
  const neutral = /^[\s]*[=+@-]|^[\t\r\n]/u.test(clean) ? "'" + clean : clean;
  return '"' + neutral.replaceAll('"', '""') + '"';
}

async function init() {
  config = await getJSON("./tracks.json");
  for (const [key, item] of Object.entries(config)) {
    const button = make("button", item.label, {"data-track":key});
    button.addEventListener("click", () => selectTrack(key));
    byId("tracks").append(button);
  }
  byId("refresh").addEventListener("click", refresh);
  for (const id of ["period","type","view","region","query"]) {
    byId(id).addEventListener(id === "query" ? "input" : "change", () => {
      if (id === "region" || id === "period") setLinks();
      render();
    });
  }
  byId("keywords").addEventListener("input", () => {
    supplements[track] = byId("keywords").value;
    putLocal("supplements", supplements);
    setLinks();
  });
  byId("open-compare").addEventListener("click", () => {
    const panel = byId("compare");
    panel.hidden = !panel.hidden;
    byId("open-compare").setAttribute("aria-expanded", String(!panel.hidden));
  });
  byId("export").addEventListener("click", () => {
    const data = [["語系","地區","標題","發布時間（台北）","來源","分類","網址","人物與事件","摘要","同標題連結"],
      ...visible.map(row => [row.track,row.region,row.title,clock.format(new Date(row.date)),row.source,row.type,
        row.url,row.event,row.summary,row.copies?.map(copy => copy.url).join(" ")])];
    const csv = "\uFEFF" + data.map(row => row.map(csvCell).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
    make("a","",{href:url,download:"taiwan-newsdesk-"+track+".csv"}).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  byId("manual").addEventListener("submit", event => {
    event.preventDefault();
    const form = event.currentTarget;
    const item = Object.fromEntries(new FormData(form));
    const url = validURL(item.url);
    const date = new Date(item.date + "+08:00");
    if (!url || !item.title.trim() || !item.source.trim() || Number.isNaN(date.getTime())) {
      byId("manual-status").textContent = "請確認標題、來源、網址與時間。";
      return;
    }
    if ([...manual, ...stories].some(row => row.track === track && row.url === url.href)) {
      byId("manual-status").textContent = "這個連結已在清單內。";
      return;
    }
    manual.push({...item, date:date.toISOString(), url:url.href, track, region:byId("region").value, local:true});
    putLocal("manual", manual);
    form.reset();
    byId("manual-status").textContent = "已加入目前語系的清單。";
    render();
  });
  byId("auto").checked = getLocal("auto", true);
  byId("auto").addEventListener("change", () => putLocal("auto", byId("auto").checked));
  setInterval(() => {
    if (!document.hidden && byId("auto").checked) refresh();
  }, 900000);
  selectTrack(track);
  refresh();
}

init().catch(error => {
  console.error(error);
  byId("status").textContent = "無法載入語系設定。請稍後重新整理。";
});
