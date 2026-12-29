"""Local user emergency control. No web login or backend availability is required."""
from pathlib import Path
import os
os.umask(0o077)
base = Path(__file__).resolve().parents[1]
folder = (base.parent if base.name == "local-sync-v2" else base) / "state" / "local-sync"
folder.mkdir(mode=0o700, exist_ok=True, parents=True)
with (folder / "pause").open("ab"):
    pass
print("已发出暂停指令。正在提交的请求可能完成，请在设备与授权页面核对状态。")
