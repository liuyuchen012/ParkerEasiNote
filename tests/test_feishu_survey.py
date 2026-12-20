# -*- coding: utf-8 -*-
import json

from tools import feishu_survey_sync as m


def names():
    ids = [
        m.SURVEY_SUBMIT_TIME, m.SURVEY_PRODUCT, m.SURVEY_GENUINE, m.SURVEY_FEEDBACK_TYPE,
        m.SURVEY_SUGGEST_OPTION, m.SURVEY_BUG_OPTION, m.SURVEY_DESC_SUGGEST, m.SURVEY_DESC_BUG,
        m.SURVEY_DESC_COPYRIGHT, m.SURVEY_EXTRA_SUGGEST, m.SURVEY_EXTRA_BUG,
        m.SURVEY_GITHUB, m.SURVEY_EMAIL, m.SURVEY_BILIBILI, m.SURVEY_PHONE, m.SURVEY_CALLBACK,
        m.SURVEY_QQ, m.SURVEY_WEIXIN, m.SURVEY_SUBMITTER, m.SURVEY_OTHER,
    ] + list(m.SURVEY_VERSION.values())
    return {fid: fid for fid in ids}


def test_description_suggestion_with_version_and_extra():
    rec = {
        m.SURVEY_GENUINE: "是",
        m.SURVEY_FEEDBACK_TYPE: "新增与改进功能意见",
        m.SURVEY_PRODUCT: "Android",
        m.SURVEY_VERSION["Android"]: "10.2.7",
        m.SURVEY_DESC_SUGGEST: "希望加功能",
        m.SURVEY_SUGGEST_OPTION: "其他",
        m.SURVEY_EXTRA_SUGGEST: "补充说明",
    }
    kind, desc = m.build_description(rec, names())
    assert kind == "suggestion"
    assert desc == "Android\n10.2.7\n希望加功能\n补充说明"


def test_description_online_has_no_version():
    rec = {
        m.SURVEY_GENUINE: "是",
        m.SURVEY_FEEDBACK_TYPE: "新增与改进功能意见",
        m.SURVEY_PRODUCT: "在线端",
        m.SURVEY_DESC_SUGGEST: "在线端问题",
        m.SURVEY_SUGGEST_OPTION: "是，且功能正常",
    }
    kind, desc = m.build_description(rec, names())
    assert desc == "在线端\n在线端问题"


def test_description_copyright_only():
    rec = {
        m.SURVEY_GENUINE: "否",
        m.SURVEY_DESC_COPYRIGHT: "某获取途径",
    }
    kind, desc = m.build_description(rec, names())
    assert kind == "copyright"
    assert desc == "某获取途径"


def test_type_mapping():
    rec = {
        m.SURVEY_GENUINE: "是",
        m.SURVEY_FEEDBACK_TYPE: "新增与改进功能意见",
        m.SURVEY_PRODUCT: "Android",
        m.SURVEY_SUGGEST_OPTION: "否，第一次提出",
    }
    assert m.map_issue_type(rec, names())[1] == "建议-新增"
    rec[m.SURVEY_FEEDBACK_TYPE] = "问题与bug反馈"
    rec[m.SURVEY_BUG_OPTION] = "显示错误"
    assert m.map_issue_type(rec, names())[1] == "反馈-显示"
    rec[m.SURVEY_GENUINE] = "否"
    assert m.map_issue_type(rec, names())[1] == "版权"


def test_proposer_order_dedupe_and_visitor():
    rec = {
        m.SURVEY_GITHUB: "alice\nfoo",
        m.SURVEY_EMAIL: "a@b.c",
        m.SURVEY_PHONE: "13800000000",
        m.SURVEY_CALLBACK: "接受回访",
        m.SURVEY_SUBMITTER: [{"name": "访客 17240"}],
    }
    assert m.build_proposer(rec, names()) == (
        "Github:alice  foo\nEmail:a@b.c\nPhone:13800000000[接受回访]\n飞书:访客17240"
    )


def test_proposer_phone_default_callback():
    rec = {m.SURVEY_PHONE: "1", m.SURVEY_SUBMITTER: [{"name": "张三"}]}
    assert m.build_proposer(rec, names()) == "Phone:1[不接受回访]\n飞书:张三"


def test_proposer_other_only():
    rec = {m.SURVEY_SUBMITTER: [{"name": "李四"}], m.SURVEY_OTHER: "备注"}
    assert m.build_proposer(rec, names()) == "飞书:李四\nOther:备注"


def test_incremental_rule():
    cur = {"last_submit_time": 100, "last_record_id": "rec_b"}
    assert m.should_include(101, "rec_a", cur)
    assert m.should_include(100, "rec_c", cur)
    assert not m.should_include(100, "rec_a", cur)
    assert not m.should_include(99, "rec_z", cur)


def test_cursor_row_and_parse():
    fields = {
        m.T_DESC: "__SYNC_CURSOR__",
        m.T_SEQ: 0,
        m.T_IDEM: "cursor",
        m.T_TYPE: ["配置行"],
        m.T_CURSOR: json.dumps({"last_submit_time": 1796029541000, "last_record_id": "rec1"}),
    }
    assert m.is_cursor_row(fields)
    assert m.parse_cursor(fields) == {"last_submit_time": 1796029541000, "last_record_id": "rec1"}


def test_cursor_rejects_comments_row():
    fields = {m.T_DESC: "不是游标", m.T_SEQ: 0, m.T_IDEM: "cursor", m.T_TYPE: ["配置行"]}
    assert not m.is_cursor_row(fields)
