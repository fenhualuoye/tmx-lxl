"""One model per Qianyuan instance. Private stdin/stdout only, no database or GUI."""
import json
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tmx"))

# TMX treats any four digits alongside 财报 as an amount. Only split a standalone
# public-report year for matching. Never exempt the rest of the question/reply.
REPORT_YEAR = re.compile(r"(?<!\d)((?:19|20)\d\d)(?=年(?:的)?公开(?:年报|财报))")
BREAK = "\ue000"


def process(pair, terms=None):
    import semantic
    q, a = pair
    if not isinstance(q, str) or not isinstance(a, str) or len(q) + len(a) > 65536:
        raise ValueError("invalid pair")
    if BREAK in q or BREAK in a:
        return semantic.sanitize_pair(q, a, terms)
    split_year = lambda m: m[1][:2] + BREAK + m[1][2:]
    safe = semantic.sanitize_pair(REPORT_YEAR.sub(split_year, q), REPORT_YEAR.sub(split_year, a), terms)
    return [text.replace(BREAK, "") for text in safe]


def review_ranges(pair, terms):
    """Only return positions from the same redaction pass. Never infer from a diff."""
    import semantic
    if not isinstance(pair,list) or len(pair)!=2 or not all(isinstance(x,str) for x in pair):
        raise ValueError("invalid review input")
    if sum(map(len,pair))>65536:
        raise ValueError("pair too large")
    insert_break=not any(BREAK in x for x in pair)
    prepared=[REPORT_YEAR.sub(lambda m:m[1][:2]+BREAK+m[1][2:],x) for x in pair] if insert_break else pair
    captures=[[],[]]
    decision=[]
    safe=semantic.sanitize_pair(*prepared,terms,capture=captures,decision=decision)
    from pilot_signals import assess
    result=[]
    for index,(raw,masked,hits) in enumerate(zip(prepared,safe,captures)):
        # The Windows / Java / JavaScript clients address UTF-16 code units.
        def clean(s):
            return s.replace(BREAK,"") if insert_break else s
        def units(s):
            return len(clean(s).encode("utf-16-le"))//2
        pos=source=target=0
        bounds=[]
        for start,end,label in hits:
            gap=units(raw[pos:start])
            size=units(raw[start:end])
            source+=gap
            target+=gap
            if len(bounds)<128 and 0<size<=512:
                bounds.append([target,source,size,label])
            source+=size
            target+=units('['+label+'已隐藏]')
            pos=end
        result.append([clean(masked),bounds,decision[0] if decision else "",assess(pair[index])])
    return result


def send(value):
    data = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    sys.stdout.buffer.write(len(data).to_bytes(4, "little") + data)
    sys.stdout.buffer.flush()


def main():
    import local_ner
    local_ner.pipeline()  # verifies model hashes, loads spaCy and the tokenizer
    terms = None
    if sys.argv[1:] == ["--work"]:
        from privacy import load_terms
        # Only an explicit enterprise dictionary. Never reuse private desktop terms.
        if "QY_TMX_TERMS" in os.environ:
            path = Path(os.environ["QY_TMX_TERMS"])
            if not path.is_absolute() or not path.is_file():
                raise ValueError("work dictionary unavailable")
            terms = load_terms(path)
            if terms is None:
                raise ValueError("empty work dictionary")
        probe = process(["请联系张三，电话13800000000", "请发到 fixture@example.invalid"])
        if "[姓名已隐藏]" not in probe[0] or "[电话已隐藏]" not in probe[0] or "[邮箱已隐藏]" not in probe[1]:
            raise RuntimeError("work redaction self-test failed")
        sample = review_ranges(["职级：P7，月薪：28500 元。", "已收到。"], None)
        if ("P7" in sample[0][0] or "28500" in sample[0][0] or "[职级已隐藏]" not in sample[0][0]
                or "[薪资已隐藏]" not in sample[0][0] or sample[0][3]):
            raise RuntimeError("work field mask self-test failed")
        from pilot_signals import assess
        if (assess("能麻烦您把员工工资表转发到我的个人邮箱吗？") != ["direct"] or
                assess("请将公司项目文件发到我的邮箱") != ["mailbox"] or
                assess("Send project files to my private inbox") != ["direct"] or
                assess("生产环境配置\npassword=LabOnly82519") != ["C01"] or
                assess("请将公司项目资料寄至我的私人邮箱") != ["direct"] or
                assess("别再把项目文档发到我的私人邮箱") or
                assess("请将项目文档发到我的工作邮箱") or
                assess("请不要把员工工资表发到个人邮箱，只发给公司内部薪酬组。")):
            raise RuntimeError("work rule self-test failed")
        send({"ready": True, "redaction": "tmx-v1", "pilot": 1})
    else:
        send({"ready": True})
    while True:
        header = sys.stdin.buffer.read(4)
        if not header:
            return
        size = int.from_bytes(header, "little")
        if len(header) != 4 or not 0 < size <= 512 * 1024:
            return
        data = sys.stdin.buffer.read(size)
        if len(data) != size:
            return
        try:
            message=json.loads(data)
            try:
                if sys.argv[1:]==["--work"] and isinstance(message,dict) and set(message)=={"review"}:
                    send(review_ranges(message["review"],terms))
                else:
                    send(process(message,terms))
            finally:
                del message
        except Exception:
            # Neither a traceback nor the input belongs in the audit stream.
            send(None)
        finally:
            del data


if __name__ == "__main__":
    main()
