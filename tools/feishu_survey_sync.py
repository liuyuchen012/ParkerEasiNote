#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""飞书问卷 → 飞书多维表格 同步（v0.1）

范围：只做「问卷表增量 → 目标表」；不涉及 GitHub Issue、审批、拆批、反向同步。

未确认项（按需求 v0.1 第 15 节，配置项集中在本文件顶部/环境变量，不擅自假设）：
  1. 幂等键格式未定      → IDEMPOTENCY_PREFIX 为空 = 不写幂等键
  2. 附件是否纳入首版    → ATTACHMENTS_ENABLED=0 = 不转存附件
  3. 游标缺失/损坏行为    → CURSOR_MISSING=error（报错停止，不重建）
  4. 目标表空记录        → SKIP_EMPTY_DESCRIPTION=1（跳过并推进游标）
  5. 初始游标值          → 由目标表游标行人工维护，本程序只读写不重建
  6. 分页/服务端过滤     → 全量分页拉取，本地按游标过滤

运行：
  python3 tools/feishu_survey_sync.py            # 正式
  DRY_RUN=1 python3 tools/feishu_survey_sync.py  # 只读演练

所有飞书请求串行，每次请求（含重试）后 sleep 0.2s；401 刷新 token 重试一次；
429/5xx/网络错误最多重试 3 次，退避 1/2/4s（429 优先 Retry-After）。
"""

from __future__ import annotations

import json
import os
import re
import sys
import time
from typing import Any, Dict, Iterable, List, Optional, Tuple

import requests

BASE = "https://open.feishu.cn/open-apis"
SLEEP_AFTER_REQUEST = 0.2
MAX_RETRIES = 3
DRY_RUN = os.environ.get("DRY_RUN", "0") == "1"

# ---- 未确认项 / 可配置项 -------------------------------------------------
IDEMPOTENCY_PREFIX = os.environ.get("IDEMPOTENCY_PREFIX", "").strip()  # 空 = 关闭
ATTACHMENTS_ENABLED = os.environ.get("ATTACHMENTS_ENABLED", "0") == "1"
CURSOR_MISSING = os.environ.get("CURSOR_MISSING", "error")  # error | skip
# 仅 dry-run 使用：临时把游标提前，用于验证映射（绝不写目标表）
CURSOR_OVERRIDE = os.environ.get("CURSOR_OVERRIDE", "").strip()
SKIP_EMPTY_DESCRIPTION = os.environ.get("SKIP_EMPTY_DESCRIPTION", "1") == "1"

# ---- 字段 ID（问卷，读取用） --------------------------------------------
SURVEY_SUBMIT_TIME = "fldtRaRSXL"
SURVEY_PRODUCT = "fldY6tPQVc"
SURVEY_VERSION = {
    "Android": "fldY7QHKbM",
    "Windows": "fldLJkSKDV",
    "iOS": "fldBisRVaB",
    "macOS": "fld6z5rlmN",
    "html": "fld3ZLHjeo",
}
SURVEY_DESC_SUGGEST = "fldKQNkXTH"
SURVEY_DESC_BUG = "fldEFWEIOM"
SURVEY_DESC_COPYRIGHT = "fldcquphbB"
SURVEY_EXTRA_BUG = "fldT6WyLEu"
SURVEY_EXTRA_SUGGEST = "fldZ8ykrMk"
SURVEY_GENUINE = "fldJ5N37jD"
SURVEY_FEEDBACK_TYPE = "fldLjkCDWS"
SURVEY_SUGGEST_OPTION = "fldwWNhMTG"
SURVEY_BUG_OPTION = "fldCmd15gh"
SURVEY_GITHUB = "fldEVq5jRk"
SURVEY_EMAIL = "fld7qibMjX"
SURVEY_BILIBILI = "fld46h6SWU"
SURVEY_PHONE = "fldcYuupuV"
SURVEY_CALLBACK = "fld1PGvVTj"
SURVEY_QQ = "fldbbq1NHF"
SURVEY_WEIXIN = "fld7BYT6yX"
SURVEY_SUBMITTER = "fldzgtgYyG"
SURVEY_OTHER = "fld7MaLME5"

SURVEY_ATTACH = {"suggestion": "fldo7T8AUw", "bug": "flddTMTHBh", "copyright": "fld0s7Fq55"}

# ---- 目标字段名（写入必须用字段名） -------------------------------------
T_DESC = "问题描述"
T_SEQ = "问题序号"
T_TYPE = "问题类型"
T_SOURCE = "问题来源"
T_PROPOSER = "提出者"
T_TIME = "提出时间"
T_STATUS = "当前状态"
T_PRIORITY = "优先级"
T_ATTACH = "附件"
T_SYNC_TIME = "同步时间"
T_CURSOR = "游标"
T_IDEM = "幂等键"

CURSOR_DESC = "__SYNC_CURSOR__"
CURSOR_IDEM = "cursor"
CURSOR_TYPE = "配置行"

SUGGEST_MAP = {
    "是，且功能正常": "建议-改进",
    "有入口但逻辑缺失": "建议-注入逻辑",
    "否，但是曾经反馈过": "建议-催进度",
    "否，第一次提出": "建议-新增",
    "其他": "建议-其他",
}
BUG_MAP = {
    "与旧设备不兼容": "反馈-兼容",
    "代码功能异常": "反馈-代码逻辑",
    "显示错误": "反馈-显示",
    "签名错误": "反馈-签名",
    "其他": "反馈-其他",
}
FEEDBACK_SUGGEST = "新增与改进功能意见"
FEEDBACK_BUG = "问题与bug反馈"
VISITOR_RE = re.compile(r"^访客\d+$")


class SyncError(Exception):
    pass


def log(msg: str) -> None:
    print(msg, flush=True)


# ---- 值归一化 ------------------------------------------------------------
def as_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, dict):
        return as_text(value.get("text") or value.get("name") or value.get("link") or "")
    if isinstance(value, list):
        return "".join(as_text(v) for v in value)
    return str(value)


def as_number(value: Any) -> Optional[int]:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return int(value)
    try:
        return int(float(str(value).strip()))
    except ValueError:
        return None


def as_select(value: Any) -> str:
    return as_text(value).strip()


def as_multi(value: Any) -> List[str]:
    if value is None:
        return []
    if isinstance(value, str):
        return [value.strip()] if value.strip() else []
    if isinstance(value, dict):
        name = value.get("name") or value.get("text")
        return [name.strip()] if name else []
    if isinstance(value, list):
        out = []
        for item in value:
            name = as_text(item).strip()
            if name:
                out.append(name)
        return out
    return [str(value).strip()]


def as_person_name(value: Any) -> str:
    if not value:
        return ""
    if isinstance(value, dict):
        return as_text(value.get("name"))
    if isinstance(value, list):
        for item in value:
            name = as_text(item.get("name")) if isinstance(item, dict) else as_text(item)
            if name:
                return name
    return as_text(value)


def norm_line(value: Any) -> str:
    return re.sub(r"\r?\n", "  ", as_text(value)).strip()


# ---- 业务构造 ------------------------------------------------------------
def description_kind(rec: Dict[str, Any], names: Dict[str, str]) -> str:
    genuine = as_select(rec.get(names[SURVEY_GENUINE]))
    if genuine == "否":
        return "copyright"
    fb = as_select(rec.get(names[SURVEY_FEEDBACK_TYPE]))
    if fb == FEEDBACK_SUGGEST:
        return "suggestion"
    if fb == FEEDBACK_BUG:
        return "bug"
    raise SyncError("未知反馈类型：%r" % fb)


def build_description(rec: Dict[str, Any], names: Dict[str, str]) -> Tuple[str, str]:
    kind = description_kind(rec, names)
    if kind == "copyright":
        return "copyright", as_text(rec.get(names[SURVEY_DESC_COPYRIGHT])).strip()

    product = as_select(rec.get(names[SURVEY_PRODUCT]))
    desc_field = SURVEY_DESC_SUGGEST if kind == "suggestion" else SURVEY_DESC_BUG
    extra_field = SURVEY_EXTRA_SUGGEST if kind == "suggestion" else SURVEY_EXTRA_BUG
    option_field = SURVEY_SUGGEST_OPTION if kind == "suggestion" else SURVEY_BUG_OPTION

    desc = as_text(rec.get(names[desc_field]))
    option = as_select(rec.get(names[option_field]))
    extra = as_text(rec.get(names[extra_field])).strip() if option == "其他" else ""

    parts = [product]
    online = product == "在线端"
    version = ""
    if not online:
        vid = SURVEY_VERSION.get(product)
        if vid:
            version = as_text(rec.get(names[vid])).strip()
        if version:
            parts.append(version)
    parts.append(desc)
    if extra:
        parts.append(extra)

    # 段之间 \n；空段省略；第 1、2 段不加标签
    cleaned = []
    for part in parts:
        if part is None:
            continue
        text = str(part)
        if text.strip() == "":
            continue
        cleaned.append(text)
    return kind, "\n".join(cleaned)


def map_issue_type(rec: Dict[str, Any], names: Dict[str, str]) -> Tuple[str, str]:
    kind = description_kind(rec, names)
    if kind == "copyright":
        return kind, "版权"
    genuine = as_select(rec.get(names[SURVEY_GENUINE]))
    if genuine != "是":
        raise SyncError("正版字段既不是是也不是否：%r" % genuine)
    option_field = SURVEY_SUGGEST_OPTION if kind == "suggestion" else SURVEY_BUG_OPTION
    option = as_select(rec.get(names[option_field]))
    table = SUGGEST_MAP if kind == "suggestion" else BUG_MAP
    if option not in table:
        raise SyncError("未知的%s选项：%r" % ("建议" if kind == "suggestion" else "Bug", option))
    return kind, table[option]


def build_proposer(rec: Dict[str, Any], names: Dict[str, str]) -> str:
    def val(fid: str) -> str:
        return norm_line(rec.get(names[fid]))

    lines: List[str] = []

    def add(prefix: str, text: str) -> None:
        if not text:
            return
        line = "%s:%s" % (prefix, text)
        if line not in lines:
            lines.append(line)

    add("Github", val(SURVEY_GITHUB))
    add("Email", val(SURVEY_EMAIL))
    add("Bilibili", val(SURVEY_BILIBILI))

    phone = val(SURVEY_PHONE)
    if phone:
        callback = as_select(rec.get(names[SURVEY_CALLBACK]))
        suffix = "[接受回访]" if callback == "接受回访" else "[不接受回访]"
        add("Phone", phone + suffix)

    add("QQ", val(SURVEY_QQ))
    add("WeiXin", val(SURVEY_WEIXIN))

    submitter = as_person_name(rec.get(names[SURVEY_SUBMITTER]))
    submitter = re.sub(r"\s+", "", submitter)  # 飞书行去空格
    if submitter:
        add("飞书", submitter)

    add("Other", val(SURVEY_OTHER))

    return "\n".join(line for line in lines if line.strip())


def build_priority(kind: str) -> str:
    return "低" if kind == "suggestion" else "中"


def target_fields(
    rec: Dict[str, Any],
    names: Dict[str, str],
    submit_time: int,
    idem_key: str,
) -> Dict[str, Any]:
    kind, desc = build_description(rec, names)
    _, issue_type = map_issue_type(rec, names)
    fields: Dict[str, Any] = {
        T_DESC: desc,
        T_TYPE: [issue_type],
        T_SOURCE: "问卷记录",
        T_PROPOSER: build_proposer(rec, names),
        T_TIME: submit_time,
        T_PRIORITY: build_priority(kind),
        T_SYNC_TIME: int(time.time() * 1000),
    }
    if idem_key:
        fields[T_IDEM] = idem_key
    if ATTACHMENTS_ENABLED and SURVEY_ATTACH.get(kind):
        raise SyncError("附件转存未实现（待确认是否纳入首版），请保持 ATTACHMENTS_ENABLED=0")
    return fields


def is_cursor_row(fields: Dict[str, Any]) -> bool:
    desc = as_text(fields.get(T_DESC)).strip()
    seq = as_number(fields.get(T_SEQ))
    idem = as_text(fields.get(T_IDEM)).strip()
    types = as_multi(fields.get(T_TYPE))
    return (
        desc == CURSOR_DESC
        and seq == 0
        and idem == CURSOR_IDEM
        and any(CURSOR_TYPE in t for t in types)
    )


def parse_cursor(fields: Dict[str, Any]) -> Dict[str, Any]:
    raw = as_text(fields.get(T_CURSOR)).strip()
    if not raw:
        raise SyncError("游标为空")
    try:
        data = json.loads(raw)
    except ValueError as exc:
        raise SyncError("游标 JSON 解析失败：%s" % exc)
    ts = as_number(data.get("last_submit_time"))
    rid = str(data.get("last_record_id") or "")
    if ts is None or not rid:
        raise SyncError("游标缺少 last_submit_time / last_record_id")
    return {"last_submit_time": ts, "last_record_id": rid}


def dumps_cursor(cursor: Dict[str, Any]) -> str:
    return json.dumps(
        {
            "last_submit_time": int(cursor["last_submit_time"]),
            "last_record_id": cursor["last_record_id"],
        },
        ensure_ascii=False,
        separators=(",", ":"),
    )


def should_include(submit_ms: int, record_id: str, cursor: Dict[str, Any]) -> bool:
    if submit_ms > cursor["last_submit_time"]:
        return True
    if submit_ms == cursor["last_submit_time"] and record_id > cursor["last_record_id"]:
        return True
    return False


# ---- 飞书客户端 ----------------------------------------------------------
class Feishu:
    def __init__(self) -> None:
        self.app_id = os.environ.get("FEISHU_APP_ID", "").strip()
        self.app_secret = os.environ.get("FEISHU_APP_SECRET", "").strip()
        if not self.app_id or not self.app_secret:
            raise SyncError("缺少 FEISHU_APP_ID / FEISHU_APP_SECRET")
        self.session = requests.Session()
        self.token = ""
        self._auth()

    def _auth(self) -> None:
        resp = self.session.post(
            BASE + "/auth/v3/tenant_access_token/internal",
            json={"app_id": self.app_id, "app_secret": self.app_secret},
            timeout=30,
        )
        self._sleep()
        body = self._json(resp)
        if body.get("code") != 0:
            raise SyncError("获取 tenant_access_token 失败：code=%s msg=%s" % (body.get("code"), body.get("msg")))
        self.token = body.get("tenant_access_token") or ""
        if not self.token:
            raise SyncError("tenant_access_token 为空")

    @staticmethod
    def _sleep() -> None:
        time.sleep(SLEEP_AFTER_REQUEST)

    @staticmethod
    def _json(resp: requests.Response) -> Dict[str, Any]:
        try:
            return resp.json()
        except ValueError:
            raise SyncError("响应不是 JSON：HTTP %s %s" % (resp.status_code, resp.text[:200]))

    def request(self, method: str, path: str, **kwargs: Any) -> Dict[str, Any]:
        url = BASE + path
        headers = {"Authorization": "Bearer " + self.token}
        attempts = 0
        refreshed = False
        while True:
            try:
                resp = self.session.request(method, url, headers=headers, timeout=60, **kwargs)
            except requests.RequestException as exc:
                self._sleep()
                attempts += 1
                if attempts > MAX_RETRIES:
                    raise SyncError("网络错误，重试耗尽：%s" % exc)
                time.sleep(2 ** (attempts - 1))
                continue

            self._sleep()
            status = resp.status_code
            body = self._json(resp)

            if status == 401 and not refreshed:
                refreshed = True
                self._auth()
                headers = {"Authorization": "Bearer " + self.token}
                continue
            if status == 401:
                raise SyncError("401 鉴权失败（已刷新 token 一次）")

            if status == 429 or 500 <= status < 600 or body.get("code") in (99991400,):
                attempts += 1
                if attempts > MAX_RETRIES:
                    raise SyncError("HTTP %s，重试耗尽：%s" % (status, resp.text[:300]))
                retry_after = resp.headers.get("Retry-After")
                delay = float(retry_after) if retry_after and retry_after.isdigit() else float(2 ** (attempts - 1))
                time.sleep(delay)
                continue

            if status >= 400:
                raise SyncError("HTTP %s：%s" % (status, resp.text[:300]))
            if body.get("code") not in (0, None):
                raise SyncError("飞书接口错误 code=%s msg=%s" % (body.get("code"), body.get("msg")))
            return body.get("data") or {}

    # ---- Bitable ----
    def list_fields(self, app_token: str, table_id: str) -> Dict[str, str]:
        out: Dict[str, str] = {}
        page_token = ""
        while True:
            params = {"page_size": 100}
            if page_token:
                params["page_token"] = page_token
            data = self.request(
                "GET", "/bitable/v1/apps/%s/tables/%s/fields" % (app_token, table_id), params=params
            )
            for item in data.get("items") or []:
                out[item.get("field_id")] = item.get("field_name")
            page_token = data.get("page_token") or ""
            if not data.get("has_more"):
                break
        return out

    def list_records(self, app_token: str, table_id: str) -> Iterable[Dict[str, Any]]:
        page_token = ""
        while True:
            params = {"page_size": 500}
            if page_token:
                params["page_token"] = page_token
            data = self.request(
                "GET", "/bitable/v1/apps/%s/tables/%s/records" % (app_token, table_id), params=params
            )
            for item in data.get("items") or []:
                yield item
            page_token = data.get("page_token") or ""
            if not data.get("has_more"):
                break

    def create_record(self, app_token: str, table_id: str, fields: Dict[str, Any]) -> Dict[str, Any]:
        return self.request(
            "POST",
            "/bitable/v1/apps/%s/tables/%s/records" % (app_token, table_id),
            json={"fields": fields},
        )

    def update_record(self, app_token: str, table_id: str, record_id: str, fields: Dict[str, Any]) -> Dict[str, Any]:
        return self.request(
            "PUT",
            "/bitable/v1/apps/%s/tables/%s/records/%s" % (app_token, table_id, record_id),
            json={"fields": fields},
        )


# ---- 主流程 --------------------------------------------------------------
def env(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise SyncError("缺少环境变量 %s" % name)
    return value


def field_name_map(fields: Dict[str, str], ids: Iterable[str]) -> Dict[str, str]:
    missing = [fid for fid in ids if fid not in fields]
    if missing:
        raise SyncError("问卷表缺少字段：%s" % ", ".join(missing))
    return {fid: fields[fid] for fid in ids}


def run() -> int:
    survey_app = env("FEISHU_SURVEY_APP_TOKEN")
    survey_table = env("FEISHU_SURVEY_TABLE_ID")
    target_app = env("FEISHU_TARGET_APP_TOKEN")
    target_table = env("FEISHU_TARGET_TABLE_ID")

    fs = Feishu()
    log("鉴权成功")

    survey_fields = fs.list_fields(survey_app, survey_table)
    all_ids = [
        SURVEY_SUBMIT_TIME, SURVEY_PRODUCT, SURVEY_GENUINE, SURVEY_FEEDBACK_TYPE,
        SURVEY_SUGGEST_OPTION, SURVEY_BUG_OPTION, SURVEY_DESC_SUGGEST, SURVEY_DESC_BUG,
        SURVEY_DESC_COPYRIGHT, SURVEY_EXTRA_SUGGEST, SURVEY_EXTRA_BUG,
        SURVEY_GITHUB, SURVEY_EMAIL, SURVEY_BILIBILI, SURVEY_PHONE, SURVEY_CALLBACK,
        SURVEY_QQ, SURVEY_WEIXIN, SURVEY_SUBMITTER, SURVEY_OTHER,
    ] + list(SURVEY_VERSION.values())
    names = field_name_map(survey_fields, all_ids)

    target_field_map = fs.list_fields(target_app, target_table)
    target_names = set(target_field_map.values())
    required = [T_DESC, T_SEQ, T_TYPE, T_SOURCE, T_PROPOSER, T_TIME, T_PRIORITY, T_SYNC_TIME, T_CURSOR]
    if IDEMPOTENCY_PREFIX:
        required.append(T_IDEM)
    missing = [name for name in required if name not in target_names]
    if missing:
        raise SyncError("目标表缺少字段：%s" % ", ".join(missing))

    # 目标表全量记录：找游标行 + 已存在幂等键
    cursor_row_id = ""
    cursor_row: Optional[Dict[str, Any]] = None
    existing_keys = set()
    for item in fs.list_records(target_app, target_table):
        fields = item.get("fields") or {}
        if is_cursor_row(fields):
            if cursor_row_id:
                raise SyncError("目标表存在多行游标行")
            cursor_row_id = item.get("record_id") or ""
            cursor_row = fields
        elif IDEMPOTENCY_PREFIX:
            key = as_text(fields.get(T_IDEM)).strip()
            if key:
                existing_keys.add(key)

    if not cursor_row_id or cursor_row is None:
        if CURSOR_MISSING == "error":
            raise SyncError("目标表未找到唯一游标行")
        log("警告：未找到游标行，跳过本次同步")
        return 0

    cursor = parse_cursor(cursor_row)
    if DRY_RUN and CURSOR_OVERRIDE:
        try:
            override = json.loads(CURSOR_OVERRIDE)
            cursor = {
                "last_submit_time": int(override["last_submit_time"]),
                "last_record_id": str(override["last_record_id"]),
            }
        except (ValueError, KeyError, TypeError) as exc:
            raise SyncError("CURSOR_OVERRIDE 无效：%s" % exc)
        log("dry-run 游标覆盖：%s" % dumps_cursor(cursor))
    log("当前游标：%s" % dumps_cursor(cursor))

    # 拉取问卷并排序
    records = []
    for item in fs.list_records(survey_app, survey_table):
        fields = item.get("fields") or {}
        submit = as_number(fields.get(names[SURVEY_SUBMIT_TIME]))
        rid = item.get("record_id") or ""
        if submit is None or not rid:
            log("跳过无法解析提交时间的记录：%s" % rid)
            continue
        records.append((submit, rid, fields))
    records.sort(key=lambda x: (x[0], x[1]))

    pending = [r for r in records if should_include(r[0], r[1], cursor)]
    log("问卷总记录 %d，游标之后 %d 条" % (len(records), len(pending)))

    for submit, rid, fields in pending:
        idem_key = (IDEMPOTENCY_PREFIX + rid) if IDEMPOTENCY_PREFIX else ""
        try:
            kind, desc = build_description(fields, names)
            if not desc.strip() and SKIP_EMPTY_DESCRIPTION:
                log("跳过空描述记录 %s，游标推进" % rid)
                if not DRY_RUN:
                    cursor = {"last_submit_time": submit, "last_record_id": rid}
                    fs.update_record(target_app, target_table, cursor_row_id, {T_CURSOR: dumps_cursor(cursor)})
                continue

            out_fields = target_fields(fields, names, submit, idem_key)
            if idem_key and idem_key in existing_keys:
                log("已存在幂等键 %s（%s），跳过写入并补推游标" % (idem_key, rid))
            else:
                if DRY_RUN:
                    log("[dry-run] 将写入 %s：%s" % (rid, json.dumps(out_fields, ensure_ascii=False)))
                else:
                    fs.create_record(target_app, target_table, out_fields)
                    log("写入成功 %s 幂等键=%s 类型=%s" % (rid, idem_key or "(未启用)", out_fields[T_TYPE][0]))

            if not DRY_RUN:
                cursor = {"last_submit_time": submit, "last_record_id": rid}
                fs.update_record(target_app, target_table, cursor_row_id, {T_CURSOR: dumps_cursor(cursor)})
                log("游标推进：%s" % dumps_cursor(cursor))
        except SyncError as exc:
            log("记录 %s 处理失败：%s（游标不前进）" % (rid, exc))
            raise

    log("同步完成，游标：%s" % dumps_cursor(cursor))
    return 0


def main() -> int:
    try:
        return run()
    except SyncError as exc:
        print("错误：%s" % exc, file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
