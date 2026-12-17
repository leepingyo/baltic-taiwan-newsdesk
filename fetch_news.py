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
DATE_LIMIT = dt.timedelta(days=4)


def host(url):
    return (urllib.parse.urlsplit(url).hostname or "").lower().removeprefix("www.")


def on_domain(domain, expected):
    return domain == expected or domain.endswith("." + expected)


def unaccent(text):
    return "".join(c for c in unicodedata.normalize("NFKD", text.lower())
                   if not unicodedata.combining(c)).replace("đ", "d")


def alternates(words):
    return "(" + " OR ".join(f'"{word}"' for word in words) + ")"


def get(url):
    request = urllib.request.Request(url, headers={"User-Agent": "TaiwanNewsDesk/1.0"})
    with urllib.request.urlopen(request, timeout=18) as response:
        return response.read(2_000_000)


def news_job(job):
    key, config, region, sites, topics = job
    query = alternates(config["words"])
    if topics:
        query += " " + alternates(topics)
    query += " (" + " OR ".join("site:" + site for site in sites) + ") when:4d"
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
        if not any(on_domain(domain, site.split("/")[0]) for site in sites):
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
        if not title:
            continue
        try:
            date = email.utils.parsedate_to_datetime(entry.findtext("pubDate", ""))
        except (TypeError, ValueError):
            continue
        if date.tzinfo is None or dt.datetime.now(dt.UTC) - date > DATE_LIMIT:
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
                jobs.extend((key, config, region, sites[i:i + 7], t) for t in topic_groups)
    stories = {}
    status = {key: {"ok": 0, "failed": 0} for key in TRACKS}
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        pending = {pool.submit(news_job, job): job for job in jobs}
        for task in concurrent.futures.as_completed(pending):
            key, _, region, _, _ = pending[task]
            try:
                records = task.result()
                status[key]["ok"] += 1
            except (OSError, ValueError, ET.ParseError) as exc:
                status[key]["failed"] += 1
                print(key, region, exc, file=sys.stderr)
                continue
            for record in records:
                title = re.sub(r"[^\w]+", " ", unaccent(record["title"])).strip()
                bucket = stories.setdefault((key, title), {})
                bucket.setdefault(record["url"], record)
    news = []
    for bucket in stories.values():
        articles = sorted(bucket.values(), key=lambda row: (row["date"], row["url"]), reverse=True)
        first, *others = articles
        first["copies"] = [{field: row[field] for field in ("source", "url")} for row in others]
        news.append(first)
    return {"updatedAt": dt.datetime.now(dt.UTC).isoformat(), "status": status,
            "articles": sorted(news, key=lambda row: row["date"], reverse=True)}


if __name__ == "__main__":
    Path(sys.argv[1]).write_text(json.dumps(collect(), ensure_ascii=False), encoding="utf-8")
