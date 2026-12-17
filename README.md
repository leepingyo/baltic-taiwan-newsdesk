# 涉台新聞追蹤｜波羅的海觀測站

收錄立陶宛語涉台新聞、西班牙語台灣外交新聞、印尼語與越南語台灣移工新聞。來源索引採媒體網域清單，西語新聞僅接受拉美西語新聞媒體與國際西語媒體的索引，並額外排除台灣媒體。

GitHub Actions 每三小時更新索引，Pages 顯示報導標題、來源、日期及連結。索引透過 Google 新聞 RSS 取得資料，部分連結會經 Google 新聞轉址。搜尋範圍受收錄來源、語系關鍵詞及搜尋索引影響。繁中摘要和人物事件可在手動加入報導時填寫。

本機預覽可執行 `python fetch_news.py news.json` 後以 `python -m http.server` 啟動。發布流程在 `.github/workflows/pages.yml`。
