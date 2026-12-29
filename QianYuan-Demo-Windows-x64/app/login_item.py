"""An explicit per-user login preference. Opens the visible trial; never grants sync."""
import os
from pathlib import Path
import plistlib
import sys
from workbuddy_reader import task_dir


class LoginItem:
    def __init__(self, dist, *, home=None, platform=None):
        self.dist = dist
        home = home or task_dir().parents[1]
        platform = platform or sys.platform
        if platform == "darwin":
            script = dist.parent / "manage.py"
            if not script.is_file():
                raise ValueError()
            label = "local.qianyuan.open-trial"
            self.file = home / "Library/LaunchAgents" / (label + ".plist")
            self.bytes = plistlib.dumps(dict(Label=label, RunAtLoad=True, WorkingDirectory=str(script.parent),
                    ProgramArguments=["/opt/homebrew/bin/python3", "-I", "-B", "-S", str(script), "open"]))
        elif platform == "win32":
            if not (dist / "Start.cmd").is_file():
                raise ValueError()
            startup = Path(os.environ["APPDATA"]) / "Microsoft/Windows/Start Menu/Programs/Startup"
            self.file = startup / "QianYuan-Open.cmd"
            if any(c in str(dist) for c in '"\r\n%!'):
                raise ValueError()
            self.bytes = ('@echo off\r\nchcp 65001 >nul\r\ncd /d "' + str(dist) +
                          '" || exit /b 1\r\n"tmx\\.venv\\Scripts\\python.exe" -I -B -X utf8 '
                          '"app\\control.py" start\r\n').encode("utf-8")
        else:
            raise ValueError()

    def enabled(self):
        return (not self.file.is_symlink() and self.file.is_file()
                and self.file.read_bytes() == self.bytes)

    def set(self, enabled):
        if type(enabled) is not bool or self.file.is_symlink():
            raise ValueError()
        if self.file.exists() and not self.enabled():
            raise FileExistsError()
        if enabled and not self.enabled():
            self.file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            with self.file.open("xb") as stream:
                stream.write(self.bytes)
        elif not enabled and self.enabled():
            self.file.unlink()
