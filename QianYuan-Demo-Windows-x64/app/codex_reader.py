"""Shared Codex Desktop log reader for an explicitly approved local session."""
from dataclasses import dataclass
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import time

NAME = re.compile(r"rollout-[\dT-]+-([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\.jsonl", re.I)
BAD = re.compile(r"</?(?:system|think|user_query|environment_details|environment_context|system-reminder|app-context|permissions|turn_aborted|skill|subagent|developer_instructions|developer_message|sandbox_context|permissions_instructions|task-notification|user_instructions|collaboration_mode)\b|SYNTHETIC_(?:CONTEXT|AUX)|^# AGENTS\.md|^<local-command|^<send_user_message_", re.I)
LIMIT = 8 * 1024 * 1024


def now():
    return time.time_ns() // 1_000_000


def stamp(value):
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if dt.tzinfo:
            return int(dt.timestamp() * 1000)
    except (AttributeError, ValueError, OverflowError, OSError, TypeError):
        pass
    return 0


def valid(text):
    return (isinstance(text, str) and text.strip() and len(text.encode("utf-16-le")) <= 32000
            and not BAD.search(text.strip()) and "\0" not in text)


def dialogue(text):
    # Check excluded content before any length fallback. The host applies a
    # combined UTF-16 limit. Never split a secret at an arbitrary boundary.
    return isinstance(text, str) and bool(text.strip()) and not BAD.search(text.strip()) and "\0" not in text


def digest(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def tokens(usage):
    if not isinstance(usage, dict):
        return None
    n = usage.get("total_tokens")
    if n is None:
        i, o = usage.get("input_tokens"), usage.get("output_tokens")
        if type(i) is int and type(o) is int and min(i, o) >= 0:
            n = i + o
    return n if type(n) is int and 0 <= n <= 100_000_000 else None


def allowed_file(st):
    return (stat.S_ISREG(st.st_mode) and st.st_nlink == 1
            and not getattr(st, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
            and (os.name == "nt" or st.st_uid == os.getuid()))


def plain_dir(path):
    st = path.lstat()
    return (stat.S_ISDIR(st.st_mode) and not getattr(st, 'st_file_attributes', 0)
            & stat.FILE_ATTRIBUTE_REPARSE_POINT and (os.name == 'nt' or st.st_uid == os.getuid()))


TOOL_EVENTS = {"exec_command": "command", "patch_apply": "patch", "mcp_tool_call": "mcp"}


def outcome(p):
    # Protocol completion does not override an explicit tool/transport error.
    result = p.get("result")
    result = result if isinstance(result, dict) else {}
    inner = result.get("Ok")
    scopes = (p, result, inner if isinstance(inner, dict) else {})
    success = isinstance(inner, dict)
    if "Err" in result or (p.get("error") not in (None, False, "")):
        return False
    for obj in scopes:
        if obj.get("status") in ("failed", "error", "cancelled", "canceled", "aborted"):
            return False
        for flag in ("isError", "is_error"):
            if obj.get(flag) is True:
                return False
            success |= obj.get(flag) is False
        code = obj.get("exit_code")
        if type(code) is int:
            if code != 0:
                return False
            success = True
        if obj.get("success") is False:
            return False
        success |= obj.get("success") is True or obj.get("status") in ("completed", "success")
    return True if success else None


EXECUTIONS = {"CommandExecution": "exec.command", "McpToolCall": "exec.mcp",
              "ImageView": "exec.image", "FileChange": "exec.patch"}


def duration(item):
    d = item.get("duration")
    if isinstance(d, dict):
        sec, ns = d.get("secs"), d.get("nanos")
        if type(sec) is int and type(ns) is int and 0 <= sec <= 86400 and 0 <= ns < 1000000000:
            return sec * 1000 + ns // 1000000
    ms = item.get("duration_ms")
    return ms if type(ms) is int and 0 <= ms <= 86400000 else None


# Only fixed category labels cross the local boundary. Never copy tool names,
# input/arguments, result content or output strings into the queue.
RESPONSE_TOOLS = {"function_call": "function", "custom_tool_call": "custom"}


def category_for(name, fallback):
    if not isinstance(name, str):
        return fallback
    if name in ("exec_command", "shell_command", "shell", "write_stdin"):
        return "command"
    if name == "apply_patch":
        return "patch"
    if name.startswith(("mcp__", "mcp.")):
        return "mcp"
    return fallback


def failure_reason(event):
    """Classify locally. Never forward free text, arguments, paths or output."""
    if outcome(event) is not False:
        return None
    if event.get("status") in ("cancelled", "canceled", "aborted"):
        return "cancelled"
    result = event.get("result")
    result = result if isinstance(result, dict) else {}
    code = event.get("exit_code")
    if type(code) is int and code:
        # Only stable diagnostic categories leave this process.
        data = event.get("aggregated_output")
        tail = data[-2048:].lower() if isinstance(data, str) else ""
        for marker, tag in (("modulenotfounderror:", "module"), ("permission denied", "denied"),
                            ("no such file or directory", "missing"), ("command not found", "command"),
                            ("timed out", "timeout"), ("connection refused", "connection")):
            if marker in tail:
                return tag + ":" + str(code) if -2147483648 <= code <= 4294967295 else tag
        return "exit:" + str(code) if -2147483648 <= code <= 4294967295 else "failed"
    if "Err" in result or event.get("error") not in (None, False, ""):
        return "transport"
    if any(isinstance(obj, dict) and (obj.get("isError") is True or obj.get("is_error") is True)
           for obj in (event, result, result.get("Ok"))):
        return "tool"
    return "failed"


def pending_cell(p):
    output = p.get("output")
    if isinstance(output, list) and output and isinstance(output[0], dict):
        output = output[0].get("text")
    if isinstance(output, str):
        match = re.match(r"Script running with cell ID ([0-9]{1,20})\nWall time ", output[:100])
        if match:
            return match[1]
    return None


def wait_cell(p):
    if p.get("name") != "wait":
        return None
    raw = p.get("arguments")
    try:
        args = json.loads(raw) if isinstance(raw, str) and len(raw) <= 2048 else raw
    except (ValueError, RecursionError):
        return None
    value = args.get("cell_id") if isinstance(args, dict) else None
    return str(value) if re.fullmatch(r"[0-9]{1,20}", str(value)) else None


@dataclass
class Pair:
    family: str
    category: str
    start: int | None = None
    end: int | None = None
    ok: bool | None = None

    reason: str | None = None

    def observe(self, begin, p, at):
        if begin and self.start is None:
            self.start = at
            # A completed request is not evidence of successful execution.
            if outcome(p) is False:
                self.ok = False
                self.reason = failure_reason(p)
        elif not begin and self.end is None:
            self.end = at
            if self.ok is not False:
                self.ok = outcome(p)
                self.reason = failure_reason(p)


@dataclass
class Call:
    legacy: Pair | None = None
    response: Pair | None = None

    def select(self, lower, upper):
        # Prefer execution telemetry. Response timing is only a round-trip
        # measurement, and cannot supply one end of an execution interval.
        old, new = self.legacy, self.response
        valid_old = old and old.end is not None and lower <= old.end <= upper
        valid_new = (new and new.start is not None and new.end is not None
                     and lower <= new.start <= new.end <= upper)
        if valid_old and (old.ok is not None or valid_new or
                          (old.start is not None and lower <= old.start <= old.end)):
            ok = old.ok if old.ok is not None or not valid_new else new.ok
            return old, ok
        if valid_new:
            return new, new.ok
        return None


class Calls:
    """Deduplicate both log representations by call_id within this turn."""
    def __init__(self):
        self.items = {}
        self.executions = {}
        self.partial = False
        self.active = set()
        self.pending = {}
        self.waits = {}
        self.owners = {}
        self.reasons = {}
        self.uncertain = set()

    def owner(self, item, event):
        ids = [obj.get(field) for obj in (item, event) for field in ("call_id", "parent_call_id")
               if obj.get(field) is not None]
        if ids:
            if all(isinstance(v, str) and v.strip() and len(v) <= 160 and v == ids[0] for v in ids):
                return ids[0], "id"
            self.uncertain.update(self.active)
            self.uncertain.update(v for v in ids if isinstance(v, str))
            return None, "ambiguous"
        candidates = {self.waits.get(key, key) for key in self.active} | set(self.pending.values())
        if len(candidates) == 1:
            key = next(iter(candidates))
            return key, "cell" if key in self.pending.values() else "window"
        self.uncertain.update(candidates)
        return None, "ambiguous" if candidates else "none"

    def edge(self, key, begin, p):
        if begin:
            cell = wait_cell(p)
            if cell in self.pending:
                self.waits[key] = self.pending[cell]
            elif p.get("name") == "wait":
                self.uncertain.add(key)
            self.active.add(key)
            return
        self.active.discard(key)
        root = self.waits.get(key, key)
        cell = pending_cell(p)
        if cell:
            if cell in self.pending and self.pending[cell] != root:
                self.uncertain.update((root, self.pending[cell]))
                return
            self.pending[cell] = root
        elif key in self.waits:
            if outcome(p) is False:
                self.uncertain.add(root)
            self.pending = {k:v for k,v in self.pending.items() if v != root}


    def observe(self, kind, p, at):
        name = p.get("type")
        if not isinstance(name, str):
            return
        if kind == "event_msg" and name == "item_completed":
            item = p.get("item")
            if not isinstance(item, dict) or not isinstance(item.get("type"), str):
                return
            category = EXECUTIONS.get(item["type"])
            if not category:
                return
            key = item.get("id")
            if not isinstance(key, str) or not key.strip() or len(key) > 160:
                self.partial = True
                return
            if key not in self.executions and len(self.executions) >= 1024:
                self.partial = True
                return
            previous = self.executions.get(key)
            status, ms = outcome(item), duration(item)
            if not previous:
                self.owners[key] = self.owner(item, p)
            elif any(obj.get(k) is not None for obj in (item,p) for k in ("parent_call_id","call_id")):
                new = self.owner(item,p)
                old = self.owners[key]
                if old[1] == "id" and old != new:
                    self.uncertain.update((old[0], new[0]))
                    self.owners[key] = (None, "ambiguous")
                elif old[1] != "id" and new[1] == "id":
                    self.owners[key] = new
            if status is False:
                self.reasons.setdefault(key, failure_reason(item))
            if previous:
                if previous[0] != category:
                    self.partial = True
                    return
                # Replays can add a result. A failure must never be lost.
                if previous[2] is False or status is None:
                    status = previous[2]
                if ms is None:
                    ms = previous[3]
                at = min(at, previous[1])
            self.executions[key] = (category, at, status, ms)
            return
        if kind == "event_msg":
            family, _, edge = name.rpartition("_")
            if family not in TOOL_EVENTS or edge not in ("begin", "end"):
                return
            category, begin, slot = TOOL_EVENTS[family], edge == "begin", "legacy"
        elif kind == "response_item":
            family = name.removesuffix("_output")
            if family not in RESPONSE_TOOLS:
                return
            begin, slot = name == family, "response"
            category = category_for(p.get("name"), RESPONSE_TOOLS[family])
        else:
            return
        key = p.get("call_id")
        if not isinstance(key, str) or not key.strip() or len(key) > 160:
            self.partial = True
            return
        if key not in self.items:
            if len(self.items) >= 1024:
                self.partial = True
                return
            self.items[key] = Call()
        call = self.items[key]
        pair = getattr(call, slot)
        if pair is None:
            pair = Pair(family, category)
            setattr(call, slot, pair)
        if pair.family != family:
            self.partial = True
            return
        if begin and pair.start is None:
            pair.category = category
        if slot == "response" and ((begin and pair.start is None and pair.end is None)
                                    or (not begin and pair.end is None)):
            self.edge(key, begin, p)
        pair.observe(begin, p, at)

    def records(self, parent, finished):
        lower = parent["occurredAt"]
        selected = {}
        for key, call in self.items.items():
            pair = call.select(lower, finished)
            if pair:
                selected[key] = pair
            else:
                self.partial = True
        def rid(key):
            return digest(parent["recordId"] + "/tool/" + key)
        def row(record, category, end, ok, elapsed, link, reason, owner=None, inferred=None):
            return dict(recordId=record, revision=1, source="codex", sessionId=parent["sessionId"],
                        turnId=parent["turnId"], occurredAt=end, state="tool", question=None, answer=None,
                        risks=[], tokens=None, model=parent["model"], tool=category, ok=ok, durationMs=elapsed,
                        trace=dict(parent=owner, link=link, reason=reason, inferred=inferred))
        children = {}
        for key, (category, end, ok, elapsed) in self.executions.items():
            if not lower <= end <= finished:
                self.partial = True
                continue
            owner, link = self.owners[key]
            if owner is not None:
                response = self.items[owner].response if owner in selected else None
                if owner not in selected or (link != "id" and
                   (not response or response.start is None or response.end is None or end < response.start
                    or (link == "window" and end > response.end))):
                    self.uncertain.add(owner)
                    owner, link = None, "none"
            reason = self.reasons.get(key)
            if owner:
                children.setdefault(owner, []).append((ok, reason))
            yield row(digest(parent["recordId"] + "/execution/" + key), category, end, ok, elapsed,
                      link, reason, rid(owner) if owner else None)
        for key, (pair, ok) in selected.items():
            start, end = pair.start, pair.end
            elapsed = end - start if start is not None and lower <= start <= end else None
            sub = children.get(key, [])
            inferred = None
            reason = pair.reason or ("failed" if ok is False else None)
            link = "outer"
            if key in self.pending.values():
                link = "pending"
            elif key in self.uncertain or self.partial:
                link = "uncertain"
            elif key in self.waits:
                link = "wait"
            elif ok is None and sub:
                results = {v for v, _ in sub}
                if False in results:
                    inferred = "mixed" if True in results else "failure" if None not in results else "incomplete"
                    reason = next((why for v, why in sub if v is False), "failed")
                elif results == {True}:
                    inferred = "success"
            yield row(rid(key), pair.category, end, ok, elapsed, link, reason, inferred=inferred)


class Turn:
    def __init__(self, sid, tid, started, metrics, project, tools):
        self.calls = Calls() if tools else None
        self.sid, self.tid, self.started = sid, tid, started
        self.metrics, self.project = metrics, project
        self.question, self.fallback_q, self.answer = "", "", ""
        self.time, self.model, self.total = started, None, None
        self.usage, self.incomplete = {}, False
        self.invalid = False
        self.issue = None
        self.usage_adjusted = False
        self.response_total = None
        self.response_final = None

    def count(self, kind, payload):
        model = payload.get("model")
        if (isinstance(model, str) and re.fullmatch(r"(?:gpt-|o[134](?:-|$)|codex-)[A-Za-z0-9_.-]{0,68}", model)
                and not re.search(r"\d{9}|sk-|ghp_", model, re.I)):
            self.model = model
        if kind == "token_usage_record":
            rid, n = payload.get("response_id"), tokens(payload.get("usage"))
            cumulative = tokens(payload.get("turn_token_usage"))
            if cumulative is not None:
                # A retried earlier response may arrive after the latest snapshot.
                self.response_total = max(self.response_total or 0, cumulative)
            if isinstance(rid, str) and rid.strip() and len(rid) <= 160 and n is not None:
                if rid in self.usage:
                    if self.usage[rid] != n:
                        self.incomplete = True
                elif len(self.usage) < 16384:
                    self.usage[rid] = n
                else:
                    self.incomplete = True
            else:
                self.incomplete = True
        elif kind == "event_msg":
            if payload.get("type") == "token_count":
                info = payload.get("info")
                n = tokens(info.get("turn_token_usage")) if isinstance(info, dict) else None
                if n is not None:
                    self.response_total = max(self.response_total or 0, n)
            elif payload.get("type") == "task_complete":
                self.total = tokens(payload.get("turn_token_usage"))
                if self.total is None:
                    self.total = tokens(payload.get("usage"))

    def token_total(self):
        subtotal = sum(self.usage.values()) if self.usage and not self.incomplete else None
        if self.total is not None:
            chosen = self.total
        elif self.response_total is not None:
            chosen = max(self.response_total, subtotal or 0)
        else:
            chosen = subtotal
        self.usage_adjusted = (self.incomplete or (subtotal is not None and chosen != subtotal)
                               or (self.response_total is not None and self.response_total != chosen))
        if chosen is not None and chosen > 100_000_000:
            self.usage_adjusted = True
            return None
        return chosen

    def observe(self, kind, p, at):
        if self.calls:
            self.calls.observe(kind, p, at)
        if self.metrics and kind in {"turn_context", "event_msg", "token_usage_record"}:
            self.count(kind, p)
        typ = p.get("type")
        if kind == "event_msg" and typ == "user_message":
            text = p.get("message")
            if not dialogue(text) or (self.question and text != self.question):
                self.invalid = True
            else:
                self.question, self.time = text, at
        elif kind == "response_item" and typ == "message" and p.get("role") == "user":
            fields = [v.get("text") for v in p.get("content", []) if isinstance(v, dict)
                      and v.get("type") == "input_text" and dialogue(v.get("text"))]
            if fields:
                text = "\n".join(fields)
                if self.fallback_q == "":
                    self.fallback_q = text
                elif self.fallback_q != text:
                    self.fallback_q = None
        elif (kind == "response_item" and typ == "message" and p.get("role") == "assistant"
              and p.get("phase") == "final_answer"):
            parts = [v["text"] for v in p.get("content", []) if isinstance(v, dict)
                     and v.get("type") == "output_text" and isinstance(v.get("text"), str)]
            self.response_final = "\n".join(parts)
        elif kind == "event_msg" and typ == "agent_message" and p.get("phase") == "final_answer":
            self.answer = p.get("message")

    def finish(self, p):
        q = self.question or self.fallback_q
        a = p.get("last_agent_message") or self.answer or self.response_final
        if self.invalid or (not self.question and self.fallback_q is None):
            self.issue = "ambiguous"
            return None
        if not dialogue(q) or not dialogue(a):
            self.issue = "missing"
            return None
        if len(q.encode("utf-16-le")) + len(a.encode("utf-16-le")) > 131072:
            # Retain the turn and metrics without leaking a fragment of either side.
            q = a = "[超长文本已隐藏]"
            self.issue = "oversize"
        session = digest("codex/" + self.sid)
        turn = digest(session + "/" + self.tid)
        total = self.token_total()
        return dict(recordId=digest(session + "/" + turn), revision=1, source="codex",
                    sessionId=session, turnId=turn, occurredAt=self.time, state="complete",
                    question=q, answer=a, risks=[], tokens=total if total is not None and total <= 100_000_000 else None,
                    model=self.model, tool=None, ok=None, durationMs=None)


class Cursor:
    def __init__(self, st, offset, sid):
        self.file_id = (st.st_dev, st.st_ino)
        self.offset, self.sid = offset, sid
        self.turn = None
        self.checked = False
        self.skip_line = False
        self.rejected = False
        self.issues = {}

    def event(self, d, since, metrics, project, tools):
        kind, p, at = d.get("type"), d.get("payload"), stamp(d.get("timestamp"))
        if not isinstance(p, dict):
            return
        if not (since <= at <= now() + 300000):
            if kind == "event_msg" and p.get("type") in ("task_started","task_complete","turn_aborted"):
                self.turn = None
            return
        name, tid = p.get("type"), p.get("turn_id")
        if p.get("thread_id") not in (None, self.sid):
            return
        if kind == "event_msg" and name == "task_started":
            self.turn = None
            start = p.get("started_at")
            if type(start) in (int, float) and start < since // 1000:
                return
            if isinstance(tid, str) and re.fullmatch(r"[A-Za-z0-9_.:-]{1,160}", tid):
                self.turn = Turn(self.sid, tid, at, metrics, project, tools)
                self.turn.last_event = at
            return
        turn = self.turn
        if not turn or at < turn.started:
            return
        if tid is not None and tid != turn.tid:
            if kind == "turn_context":
                self.turn = None
            return
        if kind == "turn_context" and project and p.get("cwd") and canonical(p["cwd"]) != project:
            self.turn = None
            return
        if kind == "event_msg" and name in ("turn_aborted", "task_failed", "turn_failed"):
            self.turn = None
            return
        turn.observe(kind, p, at)
        turn.last_event = at
        if kind == "event_msg" and name == "task_complete":
            self.turn = None
            if tid == turn.tid and at >= turn.time:
                parent = turn.finish(p)
                for reason in (turn.issue, "usage" if turn.usage_adjusted else None):
                    if reason:
                        self.issues[reason] = self.issues.get(reason, 0) + 1
                if parent:
                    # On complete Codex rows only, tool is a reserved coverage
                    # label. NULL on older rows means coverage was not recorded.
                    if turn.calls is None:
                        parent["tool"] = "coverage.off"
                        return [parent]
                    calls = list(turn.calls.records(parent, at))
                    if turn.calls.partial:
                        parent["tool"] = "coverage.partial"
                    elif turn.calls.executions:
                        parent["tool"] = "coverage.both" if turn.calls.items else "coverage.exec"
                    else:
                        parent["tool"] = "coverage.events" if calls else "coverage.none"
                    return [parent, *calls]


def canonical(path):
    return os.path.normcase(os.path.normpath(path))


class Reader:
    def __init__(self, root, project="", metrics=False, tools=False):
        self.tools = tools
        self.root, self.metrics = root, metrics
        self.project = canonical(project) if project else ""
        self.files = {}
        self.errors = 0
        self.issues = {}
        self.since = now()
        # Only metadata is examined at consent time. Start at EOF for every existing file.
        for path, st, sid in self.discover():
            self.files[path] = Cursor(st, st.st_size, sid)

    def active(self):
        # Use only accepted user turns from this reader's approved scope.
        at = now()
        return any(c.turn and not c.turn.invalid and (c.turn.question or c.turn.fallback_q)
                   and 0 <= at - c.turn.last_event <= 120000
                   for c in self.files.values())

    def discover(self):
        if not plain_dir(self.root):
            raise ValueError("invalid sessions directory")
        for path in self.root.glob("[0-9][0-9][0-9][0-9]/[0-9][0-9]/[0-9][0-9]/rollout-*.jsonl"):
            match = NAME.fullmatch(path.name)
            if not match:
                continue
            try:
                st = path.lstat()
                if allowed_file(st) and all(plain_dir(d) for d in path.parents[:3]) and path.resolve().is_relative_to(self.root):
                    yield path, st, match[1]
            except OSError:
                self.errors += 1

    def poll(self, stopped):
        for batch in self.batches(stopped):
            yield from batch

    def batches(self, stopped):
        for path, st, sid in self.discover():
            if stopped():
                return
            c = self.files.get(path)
            if not c:
                c = self.files[path] = Cursor(st, 0, sid)
            if c.file_id != (st.st_dev, st.st_ino) or st.st_size < c.offset:
                self.files[path] = Cursor(st, st.st_size, sid)
                continue
            if c.turn and now() - c.turn.started > 4 * 3600 * 1000:
                c.turn = None
                self.errors += 1
            if c.rejected or st.st_size == c.offset:
                continue
            try:
                with os.fdopen(os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) |
                                       getattr(os, "O_BINARY", 0)), "rb") as stream:
                    fresh = os.fstat(stream.fileno())
                    if c.file_id != (fresh.st_dev, fresh.st_ino) or not allowed_file(fresh):
                        continue
                    if not c.checked:
                        header = stream.readline(LIMIT)
                        if not header.endswith(b"\n"):
                            if len(header) >= LIMIT:
                                c.rejected = True
                            continue
                        meta = json.loads(header)
                        p = meta.get("payload", {})
                        if (meta.get("type") != "session_meta" or p.get("id") != sid or
                                p.get("source") not in ("vscode", "cli") or
                                (self.project and canonical(p.get("cwd", "")) != self.project)):
                            c.rejected = True
                            continue
                        c.checked = True
                        c.offset = max(c.offset, stream.tell())
                    stream.seek(c.offset)
                    budget = c.offset + 16 * 1024 * 1024
                    while c.offset < min(budget, st.st_size) and not stopped():
                        line = stream.readline(LIMIT)
                        if not line.endswith(b"\n"):
                            if len(line) == LIMIT:
                                c.turn, c.skip_line, c.offset = None, True, stream.tell()
                                self.errors += 1
                            break
                        c.offset = stream.tell()
                        if c.skip_line:
                            c.skip_line = False
                            continue
                        try:
                            record = c.event(json.loads(line), self.since, self.metrics, self.project, self.tools)
                        except (ValueError, TypeError, AttributeError, RecursionError, OverflowError):
                            c.turn = None
                            self.errors += 1
                            continue
                        if c.issues:
                            for reason, count in c.issues.items():
                                self.issues[reason] = self.issues.get(reason, 0) + count
                                if reason != "usage":
                                    self.errors += count
                            c.issues.clear()
                        if record:
                            yield record
            except (OSError, ValueError, TypeError, AttributeError, RecursionError):
                self.errors += 1
                c.turn = None
