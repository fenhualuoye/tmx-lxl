import sys,os,unittest
from pathlib import Path
root=Path(__file__).resolve().parent
sys.path.insert(0,str(root))
if os.name=='nt':
    import tkinter,msvcrt
    t=tkinter.Tk()
    t.withdraw()
    t.update_idletasks()
    t.destroy()
import local_ner
local_ner.pipeline()
suite=unittest.defaultTestLoader.discover(str(root),pattern='test_*.py')
sys.exit(0 if unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful() else 1)
