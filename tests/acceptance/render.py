"""Standalone, filterable acceptance report for desktop and mobile browsers."""
import json
from collections import Counter
from html import escape as e

LABELS = {"PASS": "合格", "FAIL": "要調査", "BLOCKED": "未実行", "MANUAL": "実機確認待ち", "GAP": "未実装"}
GROUPS = {"01": "ホーム", "02": "アドレスバー", "03": "横タブ", "04": "セクション",
          "05": "拡張導線", "06": "対照試験", "07": "独自版", "08": "実機", "09": "配布"}


def render(data):
    cases, suites = data["cases"], data["suites"]
    status = lambda case: suites[case["suite"]]["status"]
    counts = Counter(map(status, cases))
    native = data["target"] == "native"
    ui_id = suites.get("frame" if native else "bar", {}).get("ui_id")
    ui_label = "　｜　UI ID " + e(ui_id) if ui_id else ""
    overall = "要調査" if counts["FAIL"] else "総合判定は保留"
    title = "独自版の自動試験" if native else "Linux の自動試験"
    if native:
        title = "差分更新と AC07" if data.get("update") else "独自版の自動試験 AC07"
        selected = [case for case in cases if case["id"].startswith("AC07-")
                    and (not data.get("worker_only") or case["suite"] == "native-worker")]
        passed = sum(status(case) == "PASS" for case in selected)
        overall = f"対象 {len(selected)} 件中 {passed} 件合格"
        if passed != len(selected):
            overall += "（要確認）"
    buttons = "".join(f'<button value="{k}">{label} <b>{counts[k]}</b></button>' for k, label in LABELS.items())
    rows = []
    for case in cases:
        key = case["suite"]
        s = suites[key]
        code = s["status"]
        info = s.get("test", s["note"])
        rows.append(f'''<tr data-state="{code}"><td><b>{e(case["id"])}</b><br>
            {GROUPS[case["id"][2:4]]} · {case["priority"]}</td>
            <td><b>{e(case["label"])}</b><br>{e(case["action"])}</td>
            <td>{e(case["expect"])}</td><td><strong class="{code}">{LABELS[code]}</strong>
            <small>{e(key)} · {e(info)}</small></td></tr>''')
    detail = []
    for key, s in suites.items():
        if "test" not in s:
            continue
        seconds = f"{s['seconds']} 秒" if "total_seconds" not in s else f"一括実行全体 {s['total_seconds']} 秒"
        checks = "".join(f'<li>{e(line)}</li>' for line in s.get("checks", []))
        checks += "".join(f'<li>未確認　{e(line)}</li>' for line in s.get("missing", []))
        detail.append(f'''<details><summary>{e(key)} ｜ {LABELS[s["status"]]} ｜ {seconds}</summary>
           <p>{e(s["test"])} · {e(s["note"])}</p><ul>{checks}</ul></details>''')
    performance = ""
    metrics = suites.get("bar", {}).get("metrics", {})
    if metrics:
        samples = []
        for key, label in (("24 tab switches", "横タブ切替"), ("24 session switches", "セッション切替"),
                           ("24 tab moves", "並べ替え通知の反映"), ("24 tab cycles", "タブの開閉1往復")):
            sample = metrics.get(key, {})
            if "medianMs" in sample and "p95Ms" in sample:
                samples.append(f'<li><b>{label}</b>　中央値 {sample["medianMs"]} ms　｜　'
                               f'95 パーセンタイル {sample["p95Ms"]} ms</li>')
        cycles = metrics.get("24 tab cycles")
        if cycles:
            samples.append(f'<li>開閉24往復の合計　全タブ照会 {cycles["queries"]} 回　｜　'
                           f'個別照会 {cycles["lookups"]} 回　｜　サイドバー再構築 {cycles["rebuilds"]} 回</li>')
        performance = f'''<h2>タブとセッションの応答時間</h2><ul>{"".join(samples)}</ul>
        <p>Linux の Chrome for Testing でセッション ID を模擬し、各 24 回計測しました。
        切替はクリック、並べ替えは移動要求から表示要素の更新までを計測します。
        開閉は新規タブの作成要求から、閉じた後に件数と選択が元に戻るまでです。ページの描画完了は待ちません。</p>'''
    startup = suites.get("frame", {}).get("startup_ms", {})
    if native and startup:
        times = "".join(f'<li>{label}まで　<b>{startup[key]:,} ms</b></li>'
                        for key, label in (("cookies-ready", "Cookie 分離確認の完了"),
                                           ("step-layout", "保存済みセッション 2 行の検出")) if key in startup)
        performance = f'''<h2>起動時の計測</h2><ul>{times}</ul>
        <p>一時プロファイルでブラウザの起動を要求してから、各通知を受け取るまでの時間です。
        試験の待機時間を含みます。通常利用時の描画完了時間は計測していません。</p>'''
    scope = ("独自ビルドの AC07 を対象にしました。他環境で実施する試験はこの結果に含めません。" if native else
             "共通 UI 24件と標準 Chrome の対照試験6件を自動で確認します。"
             "独自ブラウザでの分離と実際の1Password認証は別に確認します。")
    if data.get("update"):
        mode = suites.get("frame", {}).get("engine")
        scope = {"reused": "前回と同じ Chromium 本体を再利用しました。",
                 "rebuilt": "Chromium の差分ビルドを実行しました。"}.get(mode, "") + scope
    if data.get("worker_only"):
        title = "AC07-07　公式拡張の再試験"
        scope = "再試験はAC07-07の1件だけです。AC07-01〜06は初回のレポートを参照してください。"
    return f'''<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Porta 受け入れ試験</title>
<style>
*{{box-sizing:border-box}}body{{margin:0;background:#f4f5fb;color:#1c2343;font:15px/1.7 system-ui,"Yu Gothic UI",sans-serif}}
header{{background:#20233c;color:white;border-top:5px solid #7767ff}}header div,main{{max-width:1200px;padding:24px;margin:auto}}
h1{{margin:8px 0;font-size:clamp(24px,4vw,36px)}}h2{{font-size:19px}}header span{{color:#d2d4f3}}
small{{display:block;color:#626980;overflow-wrap:anywhere;margin-top:6px;font-size:12px}}nav{{display:flex;gap:7px;flex-wrap:wrap;align-items:center}}
button,input{{font:inherit;color:inherit;padding:7px 13px;border-radius:8px;background:white;border:1px solid #dadaed}}
button{{cursor:pointer}}button[aria-pressed=true]{{background:#5143cb;color:white}}input{{width:230px;max-width:100%}}
section{{overflow:auto;margin:12px 0 28px}}table{{width:100%;border-spacing:0;background:white;border-radius:10px}}
th,td{{text-align:left;padding:13px;vertical-align:top;border-bottom:1px solid #e5e7f3}}th{{background:#e8eaf6}}
td:first-child{{white-space:nowrap;color:#454a74;font-size:13px}}td:nth-child(2){{width:34%}}td:last-child{{width:20%}}
strong{{font-size:13px;padding:3px 9px;border-radius:6px;white-space:nowrap;background:#ebedf5}}
.PASS{{background:#d8f5ed;color:#115643}}.FAIL,.GAP{{background:#ffe9eb;color:#992b37}}.MANUAL{{background:#fff0cc;color:#774b00}}
details{{padding:12px;background:white;border-bottom:1px solid #ececf4;overflow-wrap:anywhere}}summary{{cursor:pointer}}
@media(max-width:700px){{thead{{display:none}}tr:not([hidden]),td,td:nth-child(2),td:last-child{{display:block;width:100%}}
td{{border:0;padding:5px 14px}}tr{{border-bottom:2px solid #e5e7f3;padding:10px 0}}td:first-child br{{display:none}}td:first-child b{{margin-right:12px}}
td:nth-child(3):before{{content:"合格条件　";font-weight:bold}}}}@media print{{nav{{display:none}}tr{{break-inside:avoid}}}}
</style>
<header><div><b>Porta　 /　受け入れ試験</b><h1>{title}　 · 　{overall}</h1>
<span>{e(data["host"])}　｜　Chromium {e(data["version"])}{ui_label}　｜　{data["started"][:16].replace("T"," ")} UTC 開始</span></div></header>
<main><p>{scope}</p><p>各行はシナリオです。同じ試験キーの行は一括実行し、すべての判定を通過したときに合格とします。P0 は継続利用の前提、P1 は日常操作・配布の要件です。</p>
{performance}<nav><button value="" aria-pressed="true">すべて <b>{len(cases)}</b></button>{buttons}
<input type="search" placeholder="ID・機能・条件で検索" aria-label="シナリオ検索"></nav>
<section><table><thead><tr><th>ID・優先度</th><th>受け入れ基準と手順</th><th>合格条件</th><th>結果と試験キー</th></tr></thead>
<tbody>{"".join(rows)}</tbody></table><div id="empty" hidden>該当するシナリオはありません。</div></section>
<h2>スイート別の実行記録</h2>{"".join(detail)}
<p>実機確認は検証専用アカウントを使用してください。ブラウザのログや認証情報はこのファイルに含めていません。</p></main>
<script>
const input=document.querySelector('input'),buttons=[...document.querySelectorAll('button')];
let state='';
function filter(){{
  let visible=0;
  for(const tr of document.querySelectorAll('tbody tr')){{
    tr.hidden=Boolean((state && state!==tr.dataset.state)||!tr.textContent.toLowerCase().includes(input.value.trim().toLowerCase()));
    if(!tr.hidden) visible++;
  }}
  document.querySelector('#empty').hidden=visible>0;
  buttons.forEach(b=>b.setAttribute('aria-pressed',String(b.value===state)));
}}
buttons.forEach(b=>b.onclick=()=>{{state=b.value;filter()}});input.oninput=filter;
</script></html>'''


def write_report(folder, data):
    folder.mkdir(exist_ok=True, parents=True)
    cases = [dict(case, status=data["suites"][case["suite"]]["status"]) for case in data["cases"]]
    snapshot = dict(data, cases=cases, counts=dict(Counter(c["status"] for c in cases)))
    (folder / "results.json").write_text(json.dumps(snapshot, indent=2, ensure_ascii=False) + "\n", encoding="utf8")
    (folder / "index.html").write_text(render(snapshot), encoding="utf8")
