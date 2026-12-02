# -*- coding: utf-8 -*-
"""Chart drill-down detail: pure-frame regression, no files or network."""
import sys, pathlib
APP = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(APP))
import pandas as pd
import engine
import analytics as a

raw = engine.default_config()


def frame(records):
    data = pd.DataFrame(records)
    data["_date"] = pd.to_datetime(data["_date"])
    return data, data.copy()


records = [
    dict(_date="2026-01-01", _qty=2.0, _emp="张三", _proc="装管", _item="划伤",
         _code="A1", _prod="MPO", _shift="白班", 来源文件="d1.xlsx"),
    dict(_date="2026-01-01", _qty=3.0, _emp="李四", _proc="切纤", _item="断纤",
         _code="B2", _prod="MPO", _shift="夜班", 来源文件="d1.xlsx"),
    dict(_date="2026-01-02", _qty=4.0, _emp="张三", _proc="装管", _item="划伤",
         _code="A1", _prod="MPO", _shift="白班", 来源文件="d2.xlsx"),
]
A0, A = frame(records)
query = dict(period="day", dimension="process", top=8, start="2026-01-01", end="2026-01-02")

# 1) clicking a point on the single-series trend shows all rows of that period
r = a.detail_frame(A0, A, raw, query, dict(type="period", index=0), 1)
assert r["ok"] and r["total"] == 2 and r["totalQuantity"] == 5.0, r
assert {x["file"] for x in r["rows"]} == {"d1.xlsx"}, r["rows"]
assert "2026-01-01" in r["title"], r["title"]

# 2) clicking a point on a comparison line restricts to that dimension value
base = a.compute(A0, A, raw, query)
series_index = next(i for i, line in enumerate(base["series"]) if line["key"] == "装管")
r = a.detail_frame(A0, A, raw, query, dict(type="series", index=1, series=series_index), 1)
assert r["total"] == 1 and r["rows"][0]["process"] == "装管" and r["rows"][0]["file"] == "d2.xlsx", r

# 3) clicking a ranking quantity restricts to that object over the whole range
r = a.detail_frame(A0, A, raw, query, dict(type="rank", key="切纤"), 1)
assert r["total"] == 1 and r["rows"][0]["quantity"] == 3.0, r

# 4) pagination is bounded and stable
many, _ = frame(records[:1] * 30)
r1 = a.detail_frame(many, many, raw, query, dict(type="period", index=0), 1)
r2 = a.detail_frame(many, many, raw, query, dict(type="period", index=0), 2)
r99 = a.detail_frame(many, many, raw, query, dict(type="period", index=0), 99)
assert (r1["total"], r1["pages"], len(r1["rows"])) == (30, 2, 25), (r1["total"], r1["pages"])
assert len(r2["rows"]) == 5 and r99["page"] == 2, (len(r2["rows"]), r99["page"])

# 5) the UI never supplies dates/values: stale or forged focus is rejected
for bad in (
    dict(type="period", index=999),
    dict(type="series", index=0, series=999),
    dict(type="rank", key="不存在的对象"),
    dict(type="raw", start="2000-01-01", end="2099-12-31"),
):
    try:
        a.detail_frame(A0, A, raw, query, bad, 1)
    except ValueError:
        pass
    else:
        raise AssertionError("forged focus was accepted: %r" % bad)

# 6) empty source stays an explicit empty result
empty = A.iloc[0:0].copy()
r = a.compute(empty, empty, raw, query)
assert r["empty"] is True
r = a.detail_frame(empty, empty, raw, query, dict(type="period", index=0), 1)
assert r["empty"] and r["rows"] == [] and r["total"] == 0

print("PASS：图表明细（周期点/对比线/排行数量）、分页、越界与伪造范围防护、空数据。")
