"""Install the local Mac trial into the current user's Application Support."""
import os
import secrets
import shutil
import subprocess as sp
import sys
import tempfile
from pathlib import Path

os.umask(0o077)
PAYLOAD = Path(__file__).resolve().parent / "payload"
DEST = Path.home() / "Library/Application Support/QianYuanMacTrial-18788"
PY = "/opt/homebrew/bin/python3"
WEB = "http://127.0.0.1:18788/insights/records?tab=devices"


def initialize(base):
    for name in ("run", "tmp", "state", "logs", "backups", "state/uploads", "state/home", "state/java-tmp"):
        (base/name).mkdir(mode=0o700, exist_ok=True)
    state = base/"state"
    for name, value in (("db_root", secrets.token_hex(24)), ("app_db", secrets.token_hex(24)),
                        ("jwt", secrets.token_hex(36)), ("admin", "Qy7!"+secrets.token_hex(7)),
                        ("cache.conf", 'save ""\nappendonly no\nprotected-mode yes\nrequirepass '+secrets.token_hex(24))):
        with (state/name).open("x") as f:
            f.write(value+"\n")
    (state/"fresh-install").touch()
    venv = base/"dist/tmx/.venv"
    (venv/"bin").mkdir(parents=True)
    packages = venv/"lib/python3.14/site-packages"
    packages.mkdir(parents=True)
    runtime = base/"tools/Runtime/bin"
    (venv/"bin/python").symlink_to(runtime/"python3.14")
    (venv/"pyvenv.cfg").write_text("home = "+str(runtime)+"\ninclude-system-site-packages = false\nversion = 3.14.11\n")
    (packages/"qy_runtime.pth").write_text(str(base/"tools/python314")+"\n")


def verify_model(target):
    result = sp.run([PY,"-I","-B","-S",target/"model_check.py"],cwd=target,
                    timeout=135,stdout=sp.PIPE,text=True)
    if result.returncode or "redaction True name masked True" not in result.stdout or "tmx-v1" not in result.stdout:
        raise SystemExit("脱敏自检未通过。请检查安装文件和模型目录，再重新启动。")
    print("本机模型就绪，虚构手机号与姓名遮盖通过。",flush=True)


def main():
    action = sys.argv[1]
    if action == "selfcheck":
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp)/"trial"
            shutil.copytree(PAYLOAD,target)
            initialize(target)
            verify_model(target)
            sp.run([PY,"-I","-B","-S",target/"dist/app/pause_local.py"],cwd=target,check=True)
            assert (target/"dist/state/local-sync/pause").exists()
            assert (target/"dist/app/qy-protect").stat().st_mode & 0o100
            print("临时目录初始化与暂停检查通过")
        return
    if action == "start" and not DEST.exists():
        if os.uname().machine != "arm64":
            raise SystemExit("此试用包面向 Apple Silicon。")
        if not Path("/Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home/bin/java").is_file():
            raise SystemExit("请先安装 Temurin 17。")
        DEST.parent.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir=DEST.parent) as tmp:
            stage = Path(tmp)/"install"
            shutil.copytree(PAYLOAD, stage)
            if DEST.exists():
                raise SystemExit("安装目录已存在。")
            stage.rename(DEST)
            initialize(DEST)
    app = DEST/"dist/app"
    if (DEST/"dist/local-sync-v2/app/protected_queue.py").is_file():
        app = DEST/"dist/local-sync-v2/app"
    if not (app/"protected_queue.py").is_file():
        raise SystemExit("本机还没有统一版，已有旧版时请使用更新入口。")
    if action == "pause":
        sp.run([PY,"-I","-B","-S",app/"pause_local.py"],check=True)
        return
    if action not in ("check","stop","start"):
        raise SystemExit(2)
    ready = DEST/"state/local-model-verified"
    if action == "start" and (DEST/"state/fresh-install").exists() and not ready.exists():
        print("正在核验本机脱敏模型，首次加载可能需要一到两分钟。",flush=True)
        verify_model(DEST)
        ready.touch()
    sp.run([PY,"-I","-B","-S",DEST/"manage.py",action],check=True,cwd=DEST)
    if action == "start":
        shown = DEST/"state/first-login-shown"
        if not shown.exists() and (DEST/"state/fresh-install").exists():
            print("本机首次登录账号 qyadmin")
            print("初始密码", (DEST/"state/admin").read_text().strip())
            input("请自行保管并及时修改，回车打开管理页。")
            shown.touch()
        sp.run(["/usr/bin/open","-a","Google Chrome",WEB],check=True)


if __name__=="__main__":
    main()
