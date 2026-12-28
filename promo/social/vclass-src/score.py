import numpy as np,sys
from scipy.signal import fftconvolve,butter,sosfilt
from scipy.io import wavfile
SR=48000;ad=sys.argv[1];rg=np.random.default_rng(3)
DUR={'business':26.4,'family':28.334}[ad];N=int(DUR*SR);dry=np.zeros((N+SR*4,2));wet=dry.copy()
f=lambda m:440*2**((m-69)/12)
def put(x,t,g=1,pan=0,send=.3):
    i=int(t*SR)
    if i<0:x=x[-i:];i=0
    x=x[:len(dry)-i];st=np.stack([x*np.cos((pan+1)*np.pi/4),x*np.sin((pan+1)*np.pi/4)],1)*g
    dry[i:i+len(x)]+=st;wet[i:i+len(x)]+=st*send
filt=lambda x,c,k:sosfilt(butter(2,c,k,fs=SR,output='sos'),x)
def piano(m,d=3.5,v=1):
    t=np.arange(int(d*SR))/SR;x=0
    for k in range(1,9):
        fr=f(m)*k*np.sqrt(1+.0004*k*k)
        if fr<12000:x=x+np.sin(2*np.pi*fr*t+k)*np.exp(-t*(.75+.5*k)*(f(m)/260)**.4)/k**(1.5+.3*(1-v))
    n=filt(rg.standard_normal(len(t)),[400,2500],'bandpass')*np.exp(-t*90)*.12
    return (x+n)*np.minimum(1,t/.004)*np.minimum(1,(d-t)/.3)*v
def pad(m,d,br=1100,at=1.0):
    t=np.arange(int(d*SR))/SR;x=0
    for dt in(-.06,0,.07):
        fr=f(m+dt);x=x+sum(np.sin(2*np.pi*fr*k*t+rg.random()*6)/k for k in range(1,9))
    return filt(x,br,'lowpass')*np.clip(np.minimum(t/at,(d-t)/1.1),0,1)*.085
def boom(g=1):
    t=np.arange(int(2.2*SR))/SR;return np.sin(2*np.pi*(38*t+9*(1-np.exp(-t*9))))*np.exp(-t*2.4)*g
def kick():
    t=np.arange(int(.4*SR))/SR;return np.sin(2*np.pi*(48*t+5*(1-np.exp(-t*32))))*np.exp(-t*11)
def whoosh(d=.9):
    n=int(d*SR);t=np.linspace(0,1,n);x=rg.standard_normal(n);return (filt(x,[300,1600],'bandpass')*(1-t)+filt(x,[1500,6000],'bandpass')*t)*t**3*np.minimum(1,(1-t)*14)
def tick(fr=2600):
    t=np.arange(int(.09*SR))/SR;return (np.sin(2*np.pi*fr*t)*.5+filt(rg.standard_normal(len(t)),3000,'highpass')*.5)*np.exp(-t*75)
def pluck(m):
    t=np.arange(int(.5*SR))/SR;return sum(np.sin(2*np.pi*f(m)*k*t)/k*np.exp(-t*(6+4*k)) for k in range(1,6))*np.minimum(1,t/.003)
def paper():
    t=np.arange(int(.16*SR))/SR;return filt(rg.standard_normal(len(t)),[900,5000],'bandpass')*np.exp(-t*28)*np.minimum(1,t/.004)
if ad=='business':
    B=.6;bar=2.4 # 100 bpm, A minor -> C
    ch=[[45,57,60,64,71],[41,57,60,65,67],[40,55,59,64,66],[45,57,60,64,71],[41,57,60,65,67],[48,55,60,64,67],[43,55,59,62,69],[45,57,60,64,71],[41,57,60,65,67],[48,55,60,64,67],[48,55,60,64,67]]
    for i,c in enumerate(ch):
        t=i*bar;q=2.4 if i<10 else 2.4
        for m in c[1:]:put(pad(m,q+1.1,900+i*90,.5),t,.30,rg.uniform(-.6,.6),.5)
        put(pad(c[0]-12,q+.7,240,.1),t,.75,0,.05)
        if i not in(2,10): 
            for s in range(8 if i!=9 else 4):put(pluck(c[1+[0,2,3,1,3,2,1,2][s]]+12),t+s*B/2,.16*(1 if s%4==0 else .7),.5 if s%2 else -.5,.45)
        if i>=3 and i<9:
            for s in range(4):put(kick(),t+s*B,.55,0,.03)
            for s in range(4):put(tick(5200),t+s*B+B/2,.05,.3,.2)
    for t in(0,2.4,16.8,19.2):put(boom(.5),t)
    put(boom(1),7.5);put(boom(.8),12);put(boom(1),21.6)
    for t in(2.4,4.8,12,16.8,19.2):put(whoosh(.6),t-.58,.10,0,.4)
    put(whoosh(1.3),7.5-1.27,.2,0,.5);put(whoosh(1.1),21.6-1.07,.18,0,.5)
    for i in range(6):put(paper(),4.85+i*.3+.12,.5,rg.uniform(-.5,.5),.25)
    for i in range(3):put(tick(),12.65+i*.6,.14,-.2,.3)
    for i in range(14):put(tick(3200),14.45+.85*(i/14),.05,.2,.2)
    for m in(60,64,67,72,76):put(piano(m,4.5,.8),21.6+(m-60)*.02,.32,0,.6)
    put(piano(79,4),23.1,.2,.3,.7)
else:
    bar=3.3333;e=bar/8 # 72 bpm, D major
    ch=[[50,57,62,66,69],[47,59,62,66,69],[43,59,62,66,71],[45,57,61,64,69],[50,57,62,66,69],[43,59,62,66,71],[45,57,61,64,69],[50,57,62,66,69],[50,57,62,66,69]]
    mel={0:[(0,74),(4,73),(6,69)],1:[(0,71),(4,69),(6,66)],2:[(4,74)],3:[(0,73),(4,76)],4:[(0,78),(3,76),(4,74),(6,69)],5:[(0,71),(4,74)],6:[(0,76),(4,73)],7:[(0,74),(2,78),(4,81)]}
    for i,c in enumerate(ch[:8]):
        t=i*bar
        L=bar+1.2 if i<7 else 5
        for m in c[1:]:put(pad(m,L,800+130*i,.9),t,.17,rg.uniform(-.7,.7),.6)
        put(pad(c[0]-12,L,220,.3),t,.36,0,.05)
        pt=[c[0],c[1],c[2],c[3],c[4],c[3],c[2],c[1]]
        for s,m in enumerate(pt):
            if i<7 or s<5:put(piano(m,3,.55),t+s*e+rg.normal(0,.006),.26,-.25+.07*s,.45)
        for s,m in mel[i]:put(piano(m,4,.9),t+s*e+.008,.34,.15,.6)
        if i>=2 and i<7:put(boom(.35),t)
    for i in range(7):put(pluck([62,64,66,69,71,74,78][i]+12),6.667+.834+i*.2778,.13,-.3+.1*i,.8)
    put(boom(.6),3.36);put(boom(.7),23.334);put(whoosh(1.2),3.36-1.17,.12,0,.6);put(whoosh(1.2),23.334-1.17,.10,0,.6)
    # desk bell
    t=np.arange(int(3.5*SR))/SR;put(sum(a*np.sin(2*np.pi*fr*t)*np.exp(-t*d) for fr,a,d in((2349,.6,1.6),(4710,.3,2.6),(6480,.18,4),(2356,.4,1.7))),20.05,.10,0,.8)
n=int(2.6*SR);t=np.arange(n)/SR;ir=rg.standard_normal((n,2))*np.exp(-t*2.6)[:,None];ir=np.stack([filt(filt(ir[:,k],4800,'lowpass'),180,'highpass') for k in(0,1)],1);ir/=np.sqrt((ir**2).sum(0))
w=np.stack([fftconvolve(wet[:,k],ir[:,k])[:len(dry)] for k in(0,1)],1);x=(dry+w*.5)[:N]
x=np.stack([filt(x[:,k],28,'highpass') for k in(0,1)],1);x=np.tanh(x/np.abs(x).max()*1.05)
fd=int(1.1*SR);x[-fd:]*=np.cos(np.linspace(0,np.pi/2,fd))[:,None]**2;x[:200]*=np.linspace(0,1,200)[:,None]
wavfile.write(f'{ad}.wav',SR,(x/np.abs(x).max()*.8*32767).astype(np.int16))
