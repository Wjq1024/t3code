# plain pty, no T3: real pwsh, a tiny "viewer" that answers ESC[6n, then leaves.
# usage: pty.py <pwsh> <case> <tries>; cases differ in answered / resized / answered again later
import os,sys,pty,fcntl,termios,struct,time,select,tempfile,threading,signal
pw,kase,n=sys.argv[1],sys.argv[2],int(sys.argv[3]); root=tempfile.mkdtemp()
answered='noanswer' not in kase; resize='resize' in kase; late='late' in kase
def size(fd,r,c): fcntl.ioctl(fd,termios.TIOCSWINSZ,struct.pack('HHHH',r,c,0,0))
res=[None]*n
def one(i):
    time.sleep(i*.25)
    env={'PATH':os.environ['PATH'],'HOME':root,'TERM':'xterm-256color','LANG':'en_US.UTF-8' if sys.platform=='darwin' else 'C.UTF-8','POWERSHELL_UPDATECHECK':'Off','POWERSHELL_TELEMETRY_OPTOUT':'1'}
    pid,fd=pty.fork()
    if pid==0:
        time.sleep(.3); os.chdir(root); os.execve(pw,[pw,'-NoLogo'],env)
    size(fd,30,120); st={'watch':answered,'asked':0,'unanswered':0,'stop':False}
    def pump():
        while not st['stop']:
            if not select.select([fd],[],[],.1)[0]: continue
            try: d=os.read(fd,65536)
            except OSError: return
            k=d.count(b'\x1b[6n'); st['asked']+=k
            for _ in range(k):
                if st['watch']: os.write(fd,b'\x1b[2;8R')
                else: st['unanswered']+=1
    t=threading.Thread(target=pump); t.start()
    def cmd(tag,wait=8):
        f=f'{root}/{i}-{tag}'; os.write(fd,f'Set-Content {f} x\r'.encode()); e=time.time()+wait
        while time.time()<e and not os.path.exists(f): time.sleep(.03)
        return os.path.exists(f)
    time.sleep(5 if answered else 14)
    warm=cmd('warm') if answered else None
    time.sleep(.7); st['watch']=False; before=st['unanswered']
    if resize: size(fd,24,90); time.sleep(1)
    idle=st['unanswered']-before
    un=[cmd('a',12),cmd('b',4)]; os.write(fd,b'\x03'); time.sleep(.5); un.append(cmd('c',4))
    waiting=st['unanswered']-before; back=None
    if late:
        st['watch']=True; os.write(fd,b'\x1b[2;8R'); time.sleep(2); back=cmd('back',6)
    res[i]=(warm,tuple(un),idle,waiting,back); st['stop']=True
    os.kill(pid,signal.SIGKILL); os.waitpid(pid,0); t.join(); os.close(fd)
ts=[threading.Thread(target=one,args=(i,)) for i in range(n)]; [t.start() for t in ts]; [t.join() for t in ts]
from collections import Counter
print(f'{sys.platform} {kase}: tries {n}; dead (no command ran, also after Ctrl+C): {sum(1 for r in res if not any(r[1]))}')
for k,v in Counter(res).most_common(5): print(f'   {v}x ran while watched={k[0]} unwatched a,b,after^C={k[1]} asked right after resize={k[2]} unanswered={k[3]} ran after a late answer={k[4]}',flush=True)
