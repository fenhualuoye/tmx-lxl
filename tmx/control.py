"""Windows local audit. Explicit per-run scope, no network service."""
from pathlib import Path
import os,sys,time,json,uuid,shutil,contextlib
ROOT=Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT))
import daily,audit,local_ner

class Controller:
    def __init__(self,home):
        self.home=home
        self.folder=home/'.private'
        self.folder.mkdir(exist_ok=True,mode=0o700)
        if not daily.safe_path(self.folder):
            raise ValueError('invalid data folder')
        for p in self.folder.iterdir():
            if not daily.safe_path(p) or p.stat().st_nlink!=1:
                raise ValueError('invalid data file')
        self.desktop=self.scope=None
        self.paused=False
        self.db=audit.connect(self.folder/'audit.sqlite')
        audit.replay(self.db,'mock',json.loads((ROOT/'samples.json').read_text(encoding='utf8')))
        self.publish()
    def publish(self):
        rows=daily.read_rows(self.folder)
        audit.replay(self.db,'local',rows,daily.load_terms(self.home/'本地敏感词.txt'))
        audit.publish(self.db,self.folder,self.status)
        return len(rows)
    @property
    def status(self):
        if self.paused:return '已暂停'
        return 'Codex 采集中' if self.desktop else '未授权'
    def start(self,base,project,mode,confirmed=False):
        if not confirmed or mode not in ('masked','metadata') or not project or self.desktop:
            raise ValueError('no grant')
        if mode=='masked':local_ner.pipeline()
        self.desktop=daily.Desktop(base,project,time.time())
        self.scope=(base,project,mode)
        self.paused=False
    def pause(self):
        if self.desktop:
            self.desktop=None
            self.paused=True
    def resume(self):
        if self.paused:self.start(*self.scope,confirmed=True)
    def revoke(self):
        self.desktop=self.scope=None
        self.paused=False
    def tick(self):
        worker=self.desktop
        if worker:
            for uid,q,a in worker.poll():
                if worker is not self.desktop:break
                daily.retain(self.home,'Codex',uid,q,a,self.scope[2],lambda:worker is self.desktop)
        return self.publish()
    def submit(self,q,a,confirmed=False):
        if self.paused or not confirmed or not q.strip() or not a.strip():
            raise ValueError('no manual consent')
        local_ner.pipeline()
        daily.retain(self.home,'Copilot Chat',uuid.uuid4().hex[:24],q,a,'masked',lambda:not self.paused)
        self.publish()
    def close(self):
        self.revoke()
        try:audit.publish(self.db,self.folder,'已退出')
        finally:self.db.close()

def main():
    import tkinter as tk
    from tkinter import ttk,messagebox,filedialog
    import msvcrt
    window=tk.Tk()
    window.title('本机审计中心  ·  Windows 试用版')
    window.withdraw()
    home=Path(os.environ['LOCALAPPDATA'])/'AuditCenterWin52'
    home.mkdir(exist_ok=True)
    if not daily.safe_path(home):
        raise ValueError('local path required')
    guard=open(home/'writer.lock','a+b')
    try:msvcrt.locking(guard.fileno(),msvcrt.LK_NBLCK,1)
    except OSError:
        messagebox.showinfo('审计中心','控制窗口已经打开，请从任务栏切换。')
        return
    shutil.copyfile(ROOT/'dashboard.html',home/'dashboard.html')
    engine=Controller(home)
    browser_file=engine.folder/'browser.json'
    browser_run=uuid.uuid4().hex
    def heartbeat():
        audit.atomic(browser_file,json.dumps(dict(run=browser_run,at=time.time())))
        window.after(2000,heartbeat)
    heartbeat()
    base=Path.home()/'.codex'/'sessions'
    panel=ttk.Frame(window,padding=22)
    panel.pack(fill='both',expand=True)
    panel.columnconfigure(0,weight=1)
    state=tk.StringVar(value='Codex · 未授权')
    scope=tk.StringVar(value='所有本机 Codex 桌面会话')
    limited=tk.BooleanVar(value=False)
    masked=tk.BooleanVar(value=False)
    ttk.Label(panel,text='日常会话审计',font=('Microsoft YaHei UI',16,'bold')).grid(sticky='w')
    ttk.Label(panel,textvariable=state,foreground='#116854').grid(sticky='w',pady=10)
    ttk.Label(panel,text='Codex 桌面版  ·  只接入确认后新增的完整问答').grid(sticky='w')
    def pick():
        path=filedialog.askdirectory(title='指定一个项目目录',mustexist=True) if limited.get() else ''
        if not path:limited.set(False)
        scope.set(path or '所有本机 Codex 桌面会话')
    one=ttk.Checkbutton(panel,text='只接入一个项目',variable=limited,command=pick)
    one.grid(sticky='w',pady=5)
    ttk.Label(panel,textvariable=scope,wraplength=510).grid(sticky='w')
    body=ttk.Checkbutton(panel,text='保存脱敏问答正文（默认只存元数据）',variable=masked)
    body.grid(sticky='w',pady=8)
    actions=ttk.Frame(panel)
    actions.grid(sticky='w')
    def refresh():
        locked=bool(engine.scope)
        for w in [start,body,one]:w.configure(state='disabled' if locked else 'normal')
        for w in [pause,stop]:w.configure(state='normal' if locked else 'disabled')
        pause.configure(text='继续 Codex' if engine.paused else '暂停 Codex')
        manual.configure(state='disabled' if engine.paused else 'normal')
        state.set('Codex · '+engine.status+'   ·   本机记录 '+str(engine.publish())+' 条')
    def fail():
        engine.revoke()
        try:refresh()
        except Exception:state.set('采集已停止，数据同步失败')
        messagebox.showerror('已停止','请检查本地目录、磁盘空间、模型依赖及敏感词文件。可运行 Check.cmd 自检。')
    def grant():
        if not base.is_dir():
            messagebox.showinfo('找不到本地日志','请先在 Codex 桌面版完成一轮测试，并检查当前用户的 .codex\\sessions 目录。')
            return
        mode='masked' if masked.get() else 'metadata'
        desc='保存本机脱敏后的提问和回复，可能漏遮。' if masked.get() else '仅保存来源、时间、编号及正文占位符。'
        if not messagebox.askyesno('确认本次接入',scope.get()+'\n\n读取新增问答进行配对。'+desc+'\n本机数据未加密。关闭窗口后授权失效。',default='no'):return
        try:
            engine.start(base,scope.get() if limited.get() else '*',mode,True)
            refresh()
        except Exception:fail()
    def toggle():
        try:
            if engine.paused:engine.resume()
            else:engine.pause()
            refresh()
        except Exception:fail()
    def revoke():
        engine.revoke()
        masked.set(False)
        refresh()
    def enter():
        dialog=tk.Toplevel(window)
        dialog.title('Copilot  ·  仅手动提交这一轮')
        dialog.transient(window)
        fields=[]
        for caption in ['提问','回复']:
            ttk.Label(dialog,text=caption).pack(anchor='w',padx=14,pady=4)
            t=tk.Text(dialog,width=62,height=6,wrap='word',undo=False)
            t.pack(fill='both',expand=True,padx=14)
            fields.append(t)
        def save():
            q,a=(t.get('1.0','end-1c') for t in fields)
            if not q.strip() or not a.strip():return
            if engine.paused:
                messagebox.showinfo('已暂停','请先继续或撤销 Codex 授权。',parent=dialog)
                return
            if not messagebox.askyesno('仅此一轮','同意在本机保存这一轮脱敏后的正文？可能漏遮，数据未加密。',parent=dialog,default='no'):return
            dialog.destroy()
            try:
                engine.submit(q,a,True)
                refresh()
            except Exception:fail()
        ttk.Button(dialog,text='确认并脱敏保存',command=save).pack(pady=12)
    start=ttk.Button(actions,text='授权并开始',command=grant)
    pause=ttk.Button(actions,text='暂停 Codex',command=toggle)
    stop=ttk.Button(actions,text='撤销 Codex 授权',command=revoke)
    for w in [start,pause,stop]:w.pack(side='left',padx=3)
    ttk.Separator(panel).grid(sticky='ew',pady=16)
    manual=ttk.Button(panel,text='手动录入一轮 Copilot 问答',command=enter)
    manual.grid(sticky='w')
    ttk.Label(panel,text='网页版自动接入请在扩展中授权、暂停或撤销。ON 表示已连接。',wraplength=505).grid(sticky='w',pady=6)
    ttk.Separator(panel).grid(sticky='ew',pady=10)
    bottom=ttk.Frame(panel)
    bottom.grid(sticky='w')
    ttk.Button(bottom,text='打开实时审计页',command=lambda:os.startfile(str(home/'dashboard.html'))).pack(side='left')
    ttk.Button(bottom,text='打开本机数据目录',command=lambda:os.startfile(str(home))).pack(side='left',padx=8)
    ttk.Label(panel,text='关闭窗口即停止。暂停期间的会话不会补采。历史记录保留在本机。',wraplength=510).grid(sticky='w',pady=10)
    def tick():
        try:state.set('Codex · '+engine.status+'   ·   本机记录 '+str(engine.tick())+' 条')
        except Exception:
            fail()
        window.after(1700,tick)
    def close():
        try:
            browser_file.unlink(missing_ok=True)
            engine.close()
        finally:window.destroy()
    window.protocol('WM_DELETE_WINDOW',close)
    window.report_callback_exception=lambda *args:fail()
    refresh()
    window.deiconify()
    window.after(1500,tick)
    window.mainloop()

if __name__=='__main__':main()
