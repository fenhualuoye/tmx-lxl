"""One model per Qianyuan instance. Private stdin/stdout only, no database or GUI."""
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tmx"))

# TMX treats any four digits alongside 财报 as an amount. Only split a standalone
# public-report year for matching. Never exempt the rest of the question/reply.
REPORT_YEAR = re.compile(r"(?<!\d)((?:19|20)\d\d)(?=年(?:的)?公开(?:年报|财报))")
BREAK = "\ue000"


def process(pair):
    import semantic
    q, a = pair
    if not isinstance(q, str) or not isinstance(a, str) or len(q) + len(a) > 65536:
        raise ValueError("invalid pair")
    if BREAK in q or BREAK in a:
        return semantic.sanitize_pair(q, a)
    split_year = lambda m: m[1][:2] + BREAK + m[1][2:]
    safe = semantic.sanitize_pair(REPORT_YEAR.sub(split_year, q), REPORT_YEAR.sub(split_year, a))
    return [text.replace(BREAK, "") for text in safe]


def send(value):
    data = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    sys.stdout.buffer.write(len(data).to_bytes(4, "little") + data)
    sys.stdout.buffer.flush()


def main():
    import local_ner
    local_ner.pipeline()  # verifies model hashes, loads spaCy and the tokenizer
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
            send(process(json.loads(data)))
        except Exception:
            # Neither a traceback nor the input belongs in the audit stream.
            send(None)
        finally:
            del data


if __name__ == "__main__":
    main()
