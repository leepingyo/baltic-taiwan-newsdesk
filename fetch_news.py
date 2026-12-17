"""Build the public news index from publisher metadata and public search feeds."""
import concurrent.futures
import datetime as dt
import email.utils
import json
import re
import sys
import unicodedata
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent
TRACKS = json.loads((ROOT / "tracks.json").read_text(encoding="utf-8"))
BLOCKED = {"cna.com.tw", "focustaiwan.tw", "taiwantoday.tw", "taiwanreview.nat.gov.tw",
           "taiwannews.com.tw", "taiwanplus.com", "taipeitimes.com", "rti.org.tw",
           "taiwaninfo.nat.gov.tw", "noticias.nat.gov.tw", "ocac.gov.tw", "mofa.gov.tw"}
TAIWAN = {
    "lt": r"\b(?:taivan\w*|taibe\w*|tsmc)\b",
    "es": r"\b(?:taiwan\w*|taipei|taibei)\b",
    "id": r"\b(?:taiwan|taipei)\b",
    "vi": r"\b(?:dai loan|dai bac)\b",
}
TOPIC = {
    "es": r"\b(?:diploma\w*|relaci\w*|embaja\w*|represent\w*|reconoc\w*|delegaci\w*|"
          r"visita\w*|acuerdo\w*|alianza\w*|aliad\w*|cooperaci\w*|onu|oms|canciller\w*|"
          r"parlament\w*|president\w*|congreso|bilateral\w*|tratado\w*|soberan\w*|"
          r"reun\w*|estrecho|exterior\w*|armas|defensa|independen\w*|pacto\w*|cumbre\w*|"
          r"chin[ao]\w*|trump|pekin|asfura|lai|paraguay|guatemala|honduras)\b",
    "id": r"\b(?:pmi|tki|abk|kdei|migran|buruh|pekerja\w*|kerja|"
          r"nelayan|pengasuh|perekrutan|gaji|pembantu|penempatan|majikan)\b",
    "vi": r"\b(?:lao dong|viec lam|nguoi lam|nhan luc|khan ho cong|giup viec|"
          r"thuyen vien|luong|cong nhan|ngu dan|tuyen dung|moi gioi|cham soc)\b",
}


def host(url):
    return (urllib.parse.urlsplit(url).hostname or "").lower().removeprefix("www.")


def on_domain(domain, expected):
    return domain == expected or domain.endswith("." + expected)


def unaccent(text):
    return "".join(c for c in unicodedata.normalize("NFKD", text.lower())
                   if not unicodedata.combining(c)).replace("đ", "d")


def alternates(words):
    return "(" + " OR ".join(f'"{word}"' for word in words) + ")"


def relevant(key, title):
    clean = unaccent(title)
    return re.search(TAIWAN[key], clean) and (key not in TOPIC or re.search(TOPIC[key], clean))


def get(url):
    request = urllib.request.Request(url, headers={"User-Agent": "TaiwanNewsDesk/1.0"})
    with urllib.request.urlopen(request, timeout=18) as response:
        return response.read(2_000_000)


def news_job(job):
    key, config, region, sites, topics, days = job
    query = alternates(config["words"])
    if topics:
        query += " " + alternates(topics)
    if sites:
        query += " (" + " OR ".join("site:" + site for site in sites) + ")"
    query += f" when:{days}d"
    allowed = sites or [site for domains in config["sources"].values() for site in domains]
    locale, edition = config["locale"], config["edition"]
    params = urllib.parse.urlencode({"q": query, "hl": locale, "gl": edition,
                                    "ceid": edition + ":" + locale.split("-")[0]})
    xml = ET.fromstring(get("https://news.google.com/rss/search?" + params))
    records = []
    for entry in xml.findall("./channel/item"):
        source = entry.find("source")
        if source is None:
            continue
        domain = host(source.get("url", ""))
        if not any(on_domain(domain, site.split("/")[0]) for site in allowed):
            continue
        if any(on_domain(domain, site) for site in BLOCKED):
            continue
        link = entry.findtext("link", "")
        if not link.startswith("https://"):
            continue
        title = entry.findtext("title", "").strip()
        publisher = (source.text or domain).strip()
        if title.endswith(" - " + publisher):
            title = title[:-(len(publisher) + 3)]
        if not relevant(key, title):
            continue
        try:
            date = email.utils.parsedate_to_datetime(entry.findtext("pubDate", ""))
        except (TypeError, ValueError):
            continue
        if date.tzinfo is None or dt.datetime.now(dt.UTC) - date > dt.timedelta(days=days):
            continue
        records.append({"track": key, "region": region, "title": title, "source": publisher,
                        "url": link, "date": date.isoformat(),
                        "type": "官方機構" if domain.endswith((".gov.vn", ".go.id", "lrv.lt"))
                        or domain in {"urm.lt", "lrs.lt"} else "新聞媒體"})
    return records


def collect():
    jobs = []
    for key, config in TRACKS.items():
        topics = config["topics"]
        topic_groups = [topics[i:i + 11] for i in range(0, len(topics), 11)] or [[]]
        for region, sites in config["sources"].items():
            for i in range(0, len(sites), 7):
                jobs.extend((key, config, region, sites[i:i + 7], t, 4) for t in topic_groups)
        if key in {"id", "vi"}:
            region = next(iter(config["sources"]))
            jobs.extend((key, config, region, [], terms, 30) for terms in (topics[:4], topics[4:8]))
    stories = {}
    status = {key: {"ok": 0, "failed": 0} for key in TRACKS}
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        pending = {pool.submit(news_job, job): job for job in jobs}
        for task in concurrent.futures.as_completed(pending):
            key, _, region, _, _, _ = pending[task]
            try:
                records = task.result()
                status[key]["ok"] += 1
            except (OSError, ValueError, ET.ParseError) as exc:
                status[key]["failed"] += 1
                print(key, region, exc, file=sys.stderr)
                continue
            for record in records:
                title = title_key(record["title"])
                bucket = stories.setdefault((key, title), {})
                bucket.setdefault(record["url"], record)
    seeds = json.loads((ROOT / "seed.json").read_text(encoding="utf-8"))
    news = []
    for seed in seeds:
        days = 30 if seed["track"] in {"id", "vi"} else 4
        if dt.datetime.now(dt.UTC) - dt.datetime.fromisoformat(seed["date"]) > dt.timedelta(days=days):
            continue
        rows = stories.pop((seed["track"], title_key(seed["title"])), {})
        copies = {row["url"]: row["source"] for row in seed.get("copies", [])}
        copies.update({url: row["source"] for url, row in rows.items() if url != seed["url"]})
        seed["copies"] = [{"url": url, "source": source} for url, source in copies.items()]
        news.append(seed)
    for bucket in stories.values():
        articles = sorted(bucket.values(), key=lambda row: (row["date"], row["url"]), reverse=True)
        first, *others = articles
        first["copies"] = [{field: row[field] for field in ("source", "url")} for row in others]
        news.append(first)
    return {"updatedAt": dt.datetime.now(dt.UTC).isoformat(), "status": status,
            "articles": sorted(news, key=lambda row: dt.datetime.fromisoformat(row["date"]), reverse=True)}


def title_key(title):
    return re.sub(r"[^\w]+", " ", unaccent(title)).strip()


if __name__ == "__main__":
    Path(sys.argv[1]).write_text(json.dumps(collect(), ensure_ascii=False), encoding="utf-8")
