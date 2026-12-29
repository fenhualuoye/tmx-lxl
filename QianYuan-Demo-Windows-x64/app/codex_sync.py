"""One local account and explicitly approved sources, with a separately authorized background option."""
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import re
import sys
import threading
import time
from codex_reader import Reader, now, plain_dir, digest
from workbuddy_reader import BuddyReader, task_dir
from protected_queue import ProtectionError, CapacityError, KeychainUnavailable
import secrets
import sqlite3
from copilot_reader import MAC, BOTH, PilotReader


class Rejected(Exception):
    pass


class Disabled(Exception):
    pass


class Unavailable(Exception):
    pass


class WorkAPI:
    def __init__(self, port):
        self.port = port

    def request(self, path, body=None, auth=None, device=None):
        conn = HTTPConnection("127.0.0.1", self.port, timeout=15)
        headers = {"Content-Type": "application/json"}
        if auth:
            headers["Authorization"] = auth
        if device:
            headers["X-QY-Device"] = device
        try:
            raw = None if body is None else json.dumps(body, ensure_ascii=False).encode()
            conn.request("GET" if raw is None else "POST", path, raw, headers)
            response = conn.getresponse()
            if response.status in (401, 403):
                raise Disabled()
            if response.status != 200:
                raise Unavailable()
            data = json.loads(response.read(1024 * 1024))
            if not isinstance(data, dict):
                raise Unavailable()
            if data.get("code") in (401, 403):
                raise Disabled()
            if data.get("code", 200) != 200:
                raise Unavailable()
            return data
        except (HTTPException, OSError, ValueError) as e:
            raise Unavailable() from e
        finally:
            conn.close()

    def user(self, auth):
        if not auth or not auth.startswith("Bearer "):
            raise Disabled()
        info = self.request("/getInfo", auth=auth)
        uid = info.get("user", {}).get("userId")
        perms = set(info.get("permissions", []))
        if type(uid) is not int or uid <= 0 or not ("*:*:*" in perms or
                {"audit:work:device", "audit:work:list"} <= perms):
            raise Disabled()
        return uid

    def previous(self, auth, uid):
        data = self.request("/audit/work/devices", auth=auth).get("data")
        if not isinstance(data, list):
            raise Unavailable()
        platform = "Windows" if os.name == "nt" else "Mac"
        labels = {"Codex · " + platform, "本机同步 · " + platform}
        return any(d.get("label") in labels and str(d.get("user_id")) == str(uid)
                   and d.get("enabled") in (1, True, "1") and int(d.get("valid_to", 0)) > now()
                   for d in data)

    def register(self, auth, uid):
        label = "本机同步 · " + ("Windows" if os.name == "nt" else "Mac")
        data = self.request("/audit/work/register", {
            "userId": uid, "label": label, "days": 1, "workScopeConfirmed": True
        }, auth=auth).get("data", {})
        if (not re.fullmatch("[a-f0-9]{32}", data.get("deviceId", "")) or
                not re.fullmatch("[a-f0-9]{64}", data.get("token", "")) or
                data.get("employee") != uid or not isinstance(data.get("validTo"), int)):
            raise Unavailable()
        return data

    def renew(self, auth, uid, device):
        data = self.request("/audit/work/renew-local", {
            "deviceId": device["deviceId"], "previousUntil": device["validTo"],
            "nextHash": digest(device["renewal"]), "workScopeConfirmed": True
        }, auth=auth, device=device["token"]).get("data")
        if (not isinstance(data, dict) or data.get("employee") != uid
                or data.get("deviceId") != device["deviceId"]
                or type(data.get("validFrom")) is not int or type(data.get("validTo")) is not int
                or data["validFrom"] < device["validTo"] or data["validTo"]-data["validFrom"] != 86400000):
            raise Unavailable()
        return {**data, "token": device["renewal"]}

    def disable(self, auth, device):
        self.request("/audit/work/disable/" + device["deviceId"], {}, auth=auth)

    def presence(self, device, phase, source, active):
        state = {"phase": phase, "agent": source if phase == "running" else None,
                 "active": phase == "running" and bool(active)}
        if phase == 'running' and source == BOTH:
            state.update(agent="codex", active=active[0], macActive=active[1])
        response = self.request("/audit/work/v2/batch",
                                {"deviceId": device["deviceId"], "records": [], "presence": state},
                                device=device["token"])
        if response.get("redaction") != "tmx-v1" or response.get("acks") != []:
            raise Unavailable()

    def send(self, device, record=None):
        records = [] if record is None else [record]
        data = self.request("/audit/work/v2/batch", {"deviceId": device["deviceId"],
                            "records": records}, device=device["token"])
        acks = data.get("acks")
        if data.get("redaction") != "tmx-v1" or not isinstance(acks, list) or len(acks) != len(records):
            raise Unavailable()
        if record is None:
            return "ready"
        if not isinstance(acks[0], dict):
            raise Unavailable()
        if acks[0].get("status") in ("conflict", "rejected"):
            raise Rejected()
        if acks[0].get("index") != 0 or acks[0].get("status") not in ("stored", "duplicate"):
            raise Unavailable()
        return acks[0]["status"]


    def present(self, device, record):
        result = self.request("/audit/work/confirm", {
            "deviceId": device["deviceId"],
            "checks": [{"recordId": record["recordId"], "revision": record["revision"]}]
        }, device=device["token"])
        acks = result.get("acks")
        if acks == [{"index": 0, "status": "present"}]:
            return True
        if acks == [{"index": 0, "status": "missing"}]:
            return False
        raise Unavailable()


def sessions():
    # Only process configuration may choose the source. Never accept a log path from HTTP.
    custom = os.environ.get("QY_LOCAL_CODEX_SESSIONS")
    root = Path(custom) if custom else Path(os.environ.get("CODEX_HOME") or Path.home()/".codex")/"sessions"
    return root.absolute()


class Manager:
    def __init__(self, api, root, lease=150, *, box=None, login=None, folder=None, pause_file=None, tick=1.5, pilot=None):
        self.api, self.root, self.lease = api, root, lease
        self.box, self.login, self.tick = box, login, tick
        self.pilot = pilot
        self.folder, self.pause_file = folder, pause_file
        self.control = threading.Lock()
        self.lock = threading.RLock()
        self.owner = self.device = self.worker = self.session = None
        self.stop = threading.Event()
        self.stop.set()
        self.deadline = 0
        self.phase, self.note, self.scope = "off", "", ""
        self.source = "codex"
        self.metrics = self.tools = self.background = False
        self.reset_counts()
        self.generation = secrets.randbits(40) if box else 0
        if box:
            self.restore()

    def reset_counts(self):
        self.pilot_status, self.pilot_count = "", 0
        self.issues = {}
        self.executions = self.execution_failures = 0
        self.stored = self.zero_turns = self.partial_turns = self.calls = self.duplicates = self.skipped = self.last = self.recovered = 0

    def restore(self):
        record = self.box.restore()
        if record:
            self.device, self.owner = record["device"], record["owner"]
            self.scope, self.metrics, self.tools, self.source = record["options"]
            self.phase, self.note = "paused", "服务已重启，请确认范围后恢复。重启期间的新内容不会补采。"

    def state(self, uid):
        with self.lock:
            if self.owner is not None and self.owner != uid:
                raise Disabled()
            return dict(pilotAvailable=self.pilot is not None,pilotStatus=self.pilot_status,
                        pilotCount=self.pilot_count,phase=self.phase, note=self.note, stored=self.stored, skipped=self.skipped,
                        duplicates=self.duplicates, last=self.last, scope=self.scope, calls=self.calls,
                        issues=dict(self.issues), reserved=bool(self.box and self.box.reserved()),
                        executions=self.executions, executionFailures=self.execution_failures,
                        zeroTurns=self.zero_turns, partialTurns=self.partial_turns,
                        metrics=self.metrics, tools=self.tools, source=self.source, recovered=self.recovered,
                        background=self.background, pending=self.box.size() if self.box else 0,
                        loginAvailable=self.login is not None, login=bool(self.login and self.login.enabled()),
                        renewalRequired=bool(self.device and now() >= self.device["validTo"]),
                        generation=self.generation, until=self.device["validTo"] if self.device else 0,
                        platform="Windows" if sys.platform == "win32" else "macOS", version=2)

    def expired(self):
        return (self.stop.is_set() or (not self.background and time.monotonic() >= self.deadline)
                or not self.device or now() >= self.device["validTo"]
                or bool(self.pause_file and self.pause_file.exists()))

    def pause(self, note="已暂停。恢复后会先核对待传回执，暂停期间的新内容不补采。"):
        self.stop.set()
        if self.worker and self.worker.is_alive():
            self.worker.join(timeout=20)
            if self.worker.is_alive():
                raise Unavailable()
        with self.lock:
            if self.device:
                self.phase, self.note = "paused", note
            self.generation += 1

    def handle(self, action, body, auth):
        # Even during an API outage, the same local page may stop its own worker.
        if action == "pause" and auth and self.session == digest(auth):
            uid = self.owner
        else:
            uid = self.api.user(auth)
        with self.control:
            status = self.state(uid)
            if action == "status":
                return status
            if type(body.get("generation")) is not int or body["generation"] != self.generation:
                return status
            if action == "keep":
                if self.phase == "running" and not self.expired():
                    self.deadline = time.monotonic() + self.lease
            elif action == "pause":
                self.pause()
            elif action == "login":
                if not self.login or body.get("confirmLogin") is not True:
                    raise ValueError()
                self.login.set(body.get("enabled"))
                self.generation += 1
            elif action == "revoke":
                if self.box and self.box.size() and body.get("discard") is not True:
                    raise ValueError()
                self.pause()
                if self.device:
                    self.api.disable(auth, self.device)
                if self.box:
                    self.box.clear()
                self.device = self.owner = self.session = None
                self.phase, self.note, self.scope = "off", "已停止并解除本机登记。", ""
                self.metrics = self.tools = self.background = False
                self.source = "codex"
                self.reset_counts()
            elif action == "start":
                if self.phase != "running":
                    self.start(uid, auth, body)
            else:
                raise ValueError()
            return self.state(uid)

    def start(self, uid, auth, body):
        metrics, tools = body.get("metrics"), body.get("tools", False)
        bg, source = body.get("background", False), body.get("source", "codex")
        if (body.get("consent") is not True or (self.box and body.get("encryptedCache") is not True)
                or not all(type(x) is bool for x in (metrics, tools, bg))):
            raise ValueError()
        if source in (MAC,BOTH) and (not self.pilot or body.get("pilotConsent") is not True):
            raise ValueError()
        if source == MAC and not metrics and not tools:
            project = ""
        elif source in ("codex",BOTH):
            scope, project = body.get("scope"), body.get("project", "")
            if scope not in ("all", "project") or not isinstance(project, str):
                raise ValueError()
            if scope == "project":
                if (not project.strip() or len(project) > 1024 or not Path(project).is_absolute()
                        or ".." in Path(project).parts or (os.name == "nt" and project.startswith(("\\", "/")))
                        or any(ord(x) < 32 for x in project)):
                    raise ValueError()
                project = str(Path(project))
            else:
                project = ""
            try:
                if not plain_dir(self.root):
                    raise OSError()
            except (ValueError, OSError):
                self.note = "找不到本机 Codex 会话目录。请在当前系统账号下打开 Codex。"
                return
        elif source == "workbuddy" and not metrics and not tools:
            project = body.get("file")
            if not isinstance(project, str):
                raise ValueError()
        else:
            raise ValueError()
        pending = self.box.size() if self.box else 0
        options = (project, metrics, tools, source)
        if pending and options != (self.scope, self.metrics, self.tools, self.source):
            self.note = "还有加密待传记录。请先用原来源、范围和统计选项恢复，或解除登记并清除待传。"
            return
        if source in (MAC,BOTH):
            try:
                PilotReader(self.pilot)
            except (ValueError, OSError, TypeError, sqlite3.Error):
                self.note = "未检测到可用的 Mac 审计中心。请确认旧版采集器正在运行、已授权 Copilot 脱敏问答，并打开对话后重试。"
                return
        self.pause()
        if body.get("renew") is True and (not self.device or self.device["validTo"] > now()):
            self.note = "登记状态有变化，请刷新后重新确认。"
            return
        if self.device and self.device["validTo"] <= now():
            if pending:
                self.note = "原登记到期，待传内容已锁定。解除登记后可重新授权。"
                return
            if body.get("renew") is not True:
                self.note = "登记已到期，请确认范围并选择续期。"
                return
            # Persist the pending rotation before contacting the service so that
            # a lost response can be retried against exactly the same device.
            staged = dict(self.device)
            if "renewal" not in staged:
                staged["renewal"] = secrets.token_hex(32)
            if self.box:
                self.box.save(dict(owner=uid, device=staged, options=options))
            self.device = staged
            try:
                renewed = self.api.renew(auth, uid, staged)
            except Disabled:
                self.note = "无法续期。请核对原账号、设备权限或停用状态，未自动新建登记。"
                return
            if self.box:
                self.box.save(dict(owner=uid, device=renewed, options=options))
            self.device = renewed
        if not self.device:
            if self.box and self.api.previous(auth, uid):
                self.note = "此账号已有本机登记。请在下方核对旧设备并停用旧登记，再开启新版，避免重复上报。"
                return
            if self.box:
                # Fail before registration if OS protection is unavailable.
                try:
                    test = self.box.encode("preflight", [uid])
                    if self.box.decode("preflight", test) != [uid]:
                        raise ProtectionError()
                except KeychainUnavailable:
                    self.note = "找不到当前 Mac 的默认钥匙串。请在「钥匙串访问」检查登录钥匙串后重试，无需重置。未登记设备。"
                    return
                except ProtectionError:
                    self.note = "本机加密检查未通过。请确认当前系统账户已解锁并允许乾元使用加密存储，然后重试。未登记设备。"
                    return
            self.device = self.api.register(auth, uid)
            self.owner, self.phase = uid, "paused"
        if self.box and not pending and body.get("renew") is not True:
            self.box.save(dict(owner=uid, device=self.device, options=options))
        self.scope, self.metrics, self.tools, self.source = options
        try:
            self.api.send(self.device)
        except Disabled:
            self.note = "登记已停用或失效，请解除后重新授权。"
            return
        try:
            if source=="workbuddy":
                reader=BuddyReader(self.folder or task_dir(),project)
            else:
                reader=None if source==MAC else Reader(self.root,project,metrics,tools)
                if source in (MAC,BOTH):
                    reader=PilotReader(self.pilot, reader)
        except (ValueError, AttributeError, TypeError, RecursionError, KeyError, OSError, sqlite3.Error):
            self.note = "未能确认来源，请核对文件名、任务格式和目录权限。"
            return
        with self.lock:
            if self.pause_file:
                self.pause_file.unlink(missing_ok=True)
            self.reset_counts()
            self.session = digest(auth)
            self.deadline = time.monotonic() + self.lease
            self.phase, self.note, self.background = "running", "", bg
            self.stop = threading.Event()
            self.worker = threading.Thread(target=self.sync, args=(reader,), daemon=True)
            self.worker.start()

    def count(self, result, item):
        with self.lock:
            if result == "present":
                self.recovered += 1
            if result == "duplicate":
                self.duplicates += 1
            elif item["state"] == "tool":
                if (item.get("tool") or "").startswith("exec."):
                    self.executions += 1
                    self.execution_failures += item.get("ok") is False
                else:
                    self.calls += 1
            else:
                self.stored += 1
                if item.get("source")==MAC:
                    self.pilot_count+=1
                self.zero_turns += item.get("tool") in ("coverage.none", "coverage.exec")
                self.partial_turns += item.get("tool") == "coverage.partial"
            self.last = now()

    def drain(self):
        for _ in range(20):
            if self.expired():
                return
            row = self.box.first()
            if row is None:
                return
            nonce, batch, start, attempted = row
            for index in range(start, len(batch)):
                if self.expired():
                    return
                item = batch[index]
                if attempted and self.api.present(self.device, item):
                    result = "present"
                else:
                    self.box.mark(nonce, index, False)
                    if self.expired():
                        return
                    result = self.api.send(self.device, item)
                self.box.mark(nonce, index, True)
                self.count(result, item)
                attempted = False

    def report_presence(self, phase, active=False):
        # Never enqueue activity: stale heartbeats must not be replayed.
        publish = getattr(self.api, "presence", None)
        if publish and self.device and now() < self.device["validTo"]:
            source=self.source
            if source==BOTH and self.pilot_status=="offline" and phase=="running":
                source,active="codex",active[0]
            publish(self.device, phase, source, active)

    def sync(self, reader):
        message = "页面连接超时，采集已暂停。"
        check, attempts = time.monotonic() + 25, 0
        last_active, next_report, failed = None, 0, True
        try:
            while not self.expired():
                try:
                    if time.monotonic() >= check:
                        self.api.send(self.device)
                        check, attempts, self.note = time.monotonic() + 25, 0, ""
                    if self.box and not attempts and self.box.size():
                        self.drain()
                    if self.box and self.box.reserved():
                        # Do not advance any file while the recovery slot is occupied.
                        self.note = "正在优先补传已加密的保留批次。"
                        self.stop.wait(self.tick)
                        continue
                    for batch in reader.batches(self.expired):
                        if self.expired():
                            break
                        if self.box:
                            try:
                                self.box.put(batch)
                            except CapacityError:
                                self.box.put(batch, reserve=True)
                                message = "队列已满，最后一批已加密保留。请恢复同步以先行补传。"
                                return
                            del batch
                            if not attempts:
                                self.drain()
                        else:
                            for item in batch:
                                if not self.expired():
                                    self.count(self.api.send(self.device, item), item)
                    if isinstance(reader,PilotReader):
                        if reader.status=="offline" and self.pilot_status!="offline":
                            next_report=0
                        self.pilot_status=reader.status
                        if reader.status=="offline" and self.source==MAC:
                            message="旧版 Copilot 采集器已暂停或失联。请核对旧版授权后重新确认同步。"
                            failed=False
                            return
                    if not self.expired() and not attempts:
                        active = getattr(reader, "active", lambda: False)()
                        if active != last_active or time.monotonic() >= next_report:
                            self.report_presence("running", active)
                            last_active, next_report = active, time.monotonic()+25
                    with self.lock:
                        self.skipped = reader.errors
                        self.issues = dict(getattr(reader, "issues", {}))
                except Unavailable:
                    if not self.box:
                        raise
                    attempts = min(attempts + 1, 6)
                    self.note = "本机服务暂时不可用，待传内容已加密。连接恢复后自动核对回执。"
                    check = time.monotonic() + min(30, 2 ** (attempts - 1))
                self.stop.wait(self.tick)
            failed = False
            if self.device and now() >= self.device["validTo"]:
                message = "设备登记到期，已暂停。"
            elif self.pause_file and self.pause_file.exists():
                message = "已由本机暂停，恢复需重新确认。"
        except Disabled:
            message = "设备已停用或到期，采集已暂停。"
        except Rejected:
            message = "后台拒收或记录编号冲突，已保留待传内容并暂停。"
        except CapacityError:
            self.skipped += 1
            message = "本批超过保留空间限制，无法缓存。请核对本轮记录。"
        except ProtectionError:
            self.skipped += 1
            message = "系统加密服务不可用，已暂停。请解锁本机账户后重试。"
        except Exception:
            self.skipped += 1
            message = "本机读取或上报失败，已暂停。请检查来源文件、目录和乾元服务。"
        finally:
            try:
                self.report_presence("error" if failed and not self.stop.is_set() else "paused")
            except (Disabled, Unavailable, OSError):
                pass  # If disconnected the server expires the last report.
            with self.lock:
                if not self.stop.is_set():
                    self.phase, self.note = "paused", message
                    self.generation += 1
                    self.stop.set()


def local_route(handler, manager, action, origin):
    # Calls must originate in this local UI and use an active permitted RuoYi account.
    try:
        h = handler.headers
        if (handler.command != "POST" or h.get("Origin") != origin or
                h.get_content_type() != "application/json" or
                handler.client_address[0] != "127.0.0.1" or
                h.get("Sec-Fetch-Site", "same-origin") != "same-origin"):
            raise Disabled()
        length = int(h.get("Content-Length", "0"))
        if not 1 <= length <= 8192:
            raise ValueError()
        body = json.loads(handler.rfile.read(length))
        if not isinstance(body, dict):
            raise ValueError()
        if manager is None:
            raise ProtectionError()
        result = manager.handle(action, body, h.get("Authorization"))
        code, data = 200, {"code": 200, "data": result}
    except ProtectionError:
        code, data = 503, {"code": 503, "msg": "本机加密缓存不可用，请解锁当前系统账户并检查缓存权限。"}
    except Disabled:
        code, data = 403, {"code": 403, "msg": "请用登记这台设备的账号登录并确认设备权限。"}
    except (ValueError, TypeError):
        code, data = 400, {"code": 400, "msg": "请确认授权范围，指定项目时请输入绝对路径。"}
    except Exception:
        code, data = 503, {"code": 503, "msg": "请确认乾元和本机脱敏服务已就绪。"}
    payload = json.dumps(data).encode()
    handler.send_response(code)
    handler.send_header("Content-Type", "application/json;charset=utf-8")
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("Content-Length", str(len(payload)))
    handler.end_headers()
    handler.wfile.write(payload)
