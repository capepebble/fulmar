# Fulmar, releveur : lit ce NAS en root, dépose au hub, n'obéit à rien.
# Python 3.8 de DSM, bibliothèque standard seule. Ne lit du hub que le code HTTP.
import gzip,hashlib,http.client,json,os,re,secrets,sqlite3,ssl,subprocess,threading,time
D="/run/fulmar/"
K="/root/.fulmar/"
B="/usr/syno/bin/synowebapi"
PROC="/proc/"
# La base du planificateur de DSM, lue sans DSM : son API y écrit à chaque lecture (2026-12-09).
SCHED="/usr/syno/etc/esynoscheduler/esynoscheduler.db"
SCHED_WAIT=2
# La veille des disques réglée dans DSM, et les disques à plateaux (conception du 2026-12-09).
SYNOINFO="/etc/synoinfo.conf"
SYS="/sys/block/"
W=re.compile(r"^(?:/dev/)?[A-Za-z0-9_-]{1,64}$")
J=re.compile(r"^[^\x00-\x1f\x7f]{1,255}$")
C={}
# La liste fermée des lectures, écrite ici par l'agent (nas_agent.releveur.text).
R=[]


def load(x):
    # Les valeurs de tête du texte collé, et son empreinte sans elles.
    global X,C,F
    X=x
    C=dict(re.findall(r"^([HPT])='([^']*)'$",x,re.M))
    F=hashlib.sha256(re.sub(r"^([HPT])='[^']*'$",r"\1=''",x,flags=re.M).encode()).hexdigest()


def api(a,m,v,p,g=None):
    # (1, réponse) ; (0, code de DSM) ; (0, -1) sans réponse ; (0, -2) réponse trop grosse :
    # 1 Mo par lecture, et le reste du relevé (g), que le hub refuserait en entier au-delà.
    c=[B,"--exec","api=SYNO."+a,"method="+m,"version=%d"%v]
    c+=["%s=%s"%(k,x if isinstance(x,str) else json.dumps(x)) for k,x in p.items()]
    try:
        o=subprocess.run(c,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=90).stdout
        if g:
            g[0]-=len(o)
        if len(o)>1<<20 or g and g[0]<0:
            return 0,-2
        d=json.loads(o)
        if d.get("success"):
            return 1,d.get("data")
        return 0,int((d.get("error") or {}).get("code",-1))
    except Exception:
        return 0,-1


def good(x,js):
    # Le filtre du moteur (engine._each_value_ok) : sinon l'appel est sauté.
    if js:
        return isinstance(x,str) and bool(J.match(x))
    return not isinstance(x,bool) and isinstance(x,(int,str)) and bool(W.match(str(x)))


def survey(info,slow):
    # Par appel : [api, méthode, version (0 : absente du NAS), paramètres, réussi, réponse ou code,
    # fenêtres]. Une fenêtre de temps (w) se calcule ici, à l'heure du NAS, à la minute.
    out=[]
    got={}
    g=[3<<20]
    t=int(time.time())
    for i,e in enumerate(R):
        a,m,mx,p,ea,mn,s,w=e+[{},0,1,0,{}][len(e)-3:]
        if s and not slow:
            continue
        p=dict(p)
        for k in w:
            p[k]=t-t%60-w[k]
        w=[w] if w else []
        n=info.get("SYNO."+a) or {}
        v=min(mx,n.get("maxVersion",0))
        if v<max(mn,n.get("minVersion",1)):
            out.append([a,m,0,p,0,-1]+w)
            continue
        if not ea:
            ok,d=api(a,m,v,p,g)
            if ok:
                got[i]=d
            out.append([a,m,v,p,ok,d]+w)
            continue
        src,items,key,lim,js=ea
        try:
            L=got[src][items]
        except Exception:
            L=[]
        seen=[]
        for it in L if isinstance(L,list) else []:
            x=it.get(key) if isinstance(it,dict) else None
            if not good(x,js) or str(x) in seen:
                continue
            seen.append(str(x))
            q=dict(p)
            q[key]=json.dumps(x,ensure_ascii=False) if js else x
            ok,d=api(a,m,v,q,g)
            out.append([a,m,v,q,ok,d]+w)
            if len(seen)==lim:
                break
    return out


def vitals(prev):
    # Constantes lues dans /proc, en nombres, aux noms de l'historique du hub.
    t=time.monotonic()
    o=[]
    cur={}
    with open(PROC+"stat") as f:
        cur["c"]=[int(x) for x in f.readline().split()[1:9]]
    with open(PROC+"meminfo") as f:
        m={l.split(":")[0]:int(l.split()[1]) for l in f}
    # Comme DSM (`real_usage`, vu sur le NAS d'essai) : ni le libre, ni les tampons, ni le cache.
    a=m.get("MemFree",0)+m.get("Buffers",0)+m.get("Cached",0)
    o.append(["memory_pct","",int(100-100*a/m["MemTotal"])])
    if m.get("SwapTotal"):
        o.append(["swap_pct","",round(100-100*m["SwapFree"]/m["SwapTotal"])])
    with open(PROC+"loadavg") as f:
        for n,x in zip(("load_1m","load_5m","load_15m"),f.read().split()):
            o.append([n,"",float(x)])
    with open(PROC+"net/dev") as f:
        for l in f.readlines()[2:]:
            n,_,r=l.partition(":")
            n=n.strip()
            r=r.split()
            if re.match(r"(eth|bond)\d+$",n):
                cur["n"+n]=(int(r[0]),int(r[8]))
    with open(PROC+"diskstats") as f:
        for l in f:
            r=l.split()
            if re.match(r"(sata\d+|sd[a-z]+|nvme\d+n\d+)$",r[2]):
                cur["d"+r[2]]=(int(r[5])*512,int(r[9])*512,int(r[12]))
    if prev:
        dt=t-prev[0]
        p=prev[1]
        c0=p["c"]
        c=cur["c"]
        tot=sum(c)-sum(c0)
        if tot>0:
            o.append(["cpu_pct","",round(100-100*(c[3]+c[4]-c0[3]-c0[4])/tot)])
        rx=tx=0
        for k,x in cur.items():
            y=p.get(k)
            if k=="c" or not y or dt<=0 or min(a-b for a,b in zip(x,y))<0:
                continue
            d=[(a-b)/dt for a,b in zip(x,y)]
            if k[0]=="n":
                # Le total ne compte que les interfaces physiques : un agrégat redit ses membres.
                if k[1]=="e":
                    rx+=d[0]
                    tx+=d[1]
                o+=[["network_rx_bps",k[1:],round(d[0])],["network_tx_bps",k[1:],round(d[1])]]
            else:
                o+=[["disk_read_bps",k[1:],round(d[0])],["disk_write_bps",k[1:],round(d[1])],
                    ["disk_util_pct",k[1:],min(100,round(d[2]/10))]]
        o+=[["network_rx_bps","",round(rx)],["network_tx_bps","",round(tx)]]
    return o,(t,cur)


def send(k,body,sec,enroll):
    # Corps : v version, k sorte, b démarrage, n ordre, h empreinte du texte en marche.
    body.update(v=1,k=k,b=BOOT,n=int(time.monotonic()*1000),h=F)
    z=gzip.compress(json.dumps(body,separators=(",",":")).encode())
    h,_,port=C["H"].rpartition(":")
    x=ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    x.check_hostname=False
    x.verify_mode=ssl.CERT_NONE
    x.minimum_version=ssl.TLSVersion.TLSv1_2
    s=http.client.HTTPSConnection(h,int(port),context=x,timeout=30)
    try:
        s.connect()
        # Épinglage : rien ne part vers un certificat qui n'est pas celui du dépôt.
        if hashlib.sha256(s.sock.getpeercert(True)).hexdigest() not in C["P"].split(","):
            return 0
        hd={"Authorization":"Fulmar "+sec,"Content-Encoding":"gzip","Content-Type":"application/json"}
        if enroll:
            hd["Fulmar-Enroll"]=C["T"]
        s.request("POST","/v1/"+k,z,hd)
        return s.getresponse().status
    except Exception:
        return 0
    finally:
        s.close()


def secret():
    # Né sur ce NAS, réservé à root ; le hub n'en garde que l'empreinte.
    # Écrit à côté, synchronisé, puis mis en place : une coupure ne laisse pas un fichier vide.
    try:
        with open(K+"secret") as f:
            s=f.read().strip()
        if re.match(r"[0-9a-f]{64}$",s):
            return s
    except OSError:
        pass
    os.makedirs(K,0o700,exist_ok=True)
    s=secrets.token_hex(32)
    try:
        os.remove(K+"new")
    except OSError:
        pass
    fd=os.open(K+"new",os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
    os.write(fd,s.encode())
    os.fsync(fd)
    os.close(fd)
    os.replace(K+"new",K+"secret")
    return s


def mine():
    # 1 : ma tâche existe, active, même texte ; 0 : désactivée ou changée ; -1 : disparue, ce
    # que seule dit une liste des tâches lue sans erreur et où son nom manque ; 2 : on ne sait pas.
    # Seule `list` sert : `get` ne rend rien avec un nom entre guillemets (NAS d'essai, 2026-12-07).
    try:
        with open(D+"from") as f:
            name=re.match(r".*/esynoscheduler\.script\.\d+\.(.+)$",f.read().strip()).group(1)
    except Exception:
        return 0
    # La base d'abord, en lecture seule : DSM n'y écrit rien, le disque peut dormir. Verrouillée,
    # on ne sait pas ; d'une autre forme (autre version de DSM), on demande à DSM.
    try:
        c=sqlite3.connect("file:"+SCHED+"?mode=ro",uri=True,timeout=SCHED_WAIT)
        try:
            t=c.execute("select enable,operation from task where task_name=?",(name,)).fetchall()
        finally:
            c.close()
        if not t:
            return -1
        if t[0][0]!=1:
            return 0
        return 1 if t[0][1] is None or t[0][1].strip()==X.strip() else 0
    except sqlite3.OperationalError as e:
        if "locked" in str(e):
            return 2
    except Exception:
        pass
    ok,l=api("Core.EventScheduler","list",1,{})
    if not ok or not isinstance(l,list) or not all(isinstance(t,dict) for t in l):
        return 2
    t=[t for t in l if t.get("task_name")==name]
    if not t:
        return -1
    if t[0].get("enable") is not True:
        return 0
    op=t[0].get("operation")
    return 1 if op is None or op.strip()==X.strip() else 0


def stop(gone):
    # Supprimer la tâche arrête tout : service, code, et le secret si elle a disparu.
    for f in [K+"secret"]*gone+["/run/systemd/system/fulmar.service",D+"r.py",D+"task.sh",D+"from"]:
        try:
            os.remove(f)
        except OSError:
            pass
    for d in [K]*gone+[D]:
        try:
            os.rmdir(d)
        except OSError:
            pass
    subprocess.run(["systemctl","daemon-reload"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)


def rest():
    # Veille des disques réglée dans DSM, en secondes (réglée en minutes ; 0 : jamais).
    try:
        with open(SYNOINFO) as f:
            m=re.search(r'^standbytimer="?(\d+)',f.read(),re.M)
        return int(m.group(1))*60 if m else 0
    except OSError:
        return 0


def spinning():
    # Les disques à plateaux : les seuls que la veille arrête.
    s=set()
    try:
        names=os.listdir(SYS)
    except OSError:
        return s
    for n in names:
        try:
            with open(SYS+n+"/queue/rotational") as f:
                # Seulement ceux dont DSM dit s'ils dorment (asleep) : sans cela, le releveur ne
                # saurait pas les laisser dormir, et ne compte pas sur leur veille.
                if re.match(r"(sata\d+|sd[a-z]+)$",n) and f.read().strip()=="1" and os.path.exists(SYS+n+"/device/syno_spindown"):
                    s.add(n)
        except OSError:
            pass
    return s


def asleep(n):
    # Le disque dort-il ? DSM le dit sans toucher au disque, même en veille profonde, où la
    # moindre commande (hdparm -C, S.M.A.R.T.) le réveille (essai du 2026-12-09).
    try:
        with open(SYS+n+"/device/syno_spindown") as f:
            return f.read().strip()=="1"
    except OSError:
        return False


def main():
    global BOOT
    with open(D+"task.sh") as f:
        load(f.read())
    with open(PROC+"sys/kernel/random/boot_id") as f:
        BOOT=f.read().strip()
    sec=secret()
    st={"e":1,"info":{},"run":0,"last":-1e9,"slow":-1e9,"no":None,"ext":1,"own":0,"done":-1e9,"z":0,"a":0,"p":0}
    rot=spinning()

    def answer(code):
        # 2xx : déposé. 401 ou 403 : refusé par le hub ; le releveur se tait (plus bas).
        if code//100==2:
            st["e"]=0
            st["no"]=None
        elif code in (401,403):
            st["no"]=time.monotonic()

    def full():
        try:
            if not st["info"]:
                ok,d=api("API.Info","query",1,{"query":"all"})
                if not ok or not isinstance(d,dict) or not d:
                    # Sans la table des API, tout serait dit absent : on réessaie dans la minute.
                    st["last"]-=540
                    return
                st["info"]=d
            slow=time.monotonic()-st["slow"]>=21600
            # Un relevé non déposé n'est pas refait plus tôt : le hub injoignable ne doit pas faire
            # relire DSM plus souvent (essai du 2026-12-07). Le suivant part à son heure.
            code=send("survey",{"r":survey(st["info"],slow)},sec,st["e"])
            answer(code)
            if code//100==2 and slow:
                st["slow"]=time.monotonic()
        finally:
            # DSM écrit pendant le relevé et jusqu'à 40 s après (mesuré) : pas un réveil d'ailleurs.
            st["own"]=time.monotonic()+120
            st["run"]=0

    # Premier geste : s'enrôler, pour que le jeton du texte ne puisse servir qu'à ce NAS.
    answer(send("vitals",{"s":[]},sec,1))
    v=None
    batch=[]
    check=-1e9
    misses=0
    while True:
        now=time.monotonic()
        try:
            if now-check>=60:
                check=now
                r=mine()
                if r<2:
                    misses=0 if r==1 else misses+1
                if misses>=3:
                    stop(r<0)
                    return
            if st["no"]:
                # Refusé par le hub : ne rien lire, ne rien effacer, redemander une fois par heure.
                # Le hub ne peut pas désinstaller un releveur : seule la suppression de sa tâche
                # dans DSM le retire (plus haut).
                v=None
                batch=[]
                if now-st["no"]>=3600:
                    st["no"]=now
                    answer(send("vitals",{"s":[]},sec,1))
            else:
                # Au repos (z), un réveil venu d'ailleurs fait partir le relevé au tour suivant,
                # disque encore tournant, au lieu de le tenir éveillé jusqu'au créneau (essai du
                # 2026-12-09).
                if not st["run"] and (now-st["last"]>=600 or st["z"] and st["ext"]):
                    st["last"]=now
                    # Veille réglée et personne d'autre sur un disque à plateaux depuis le dernier
                    # relevé : il attend leur réveil, au plus 6 heures, et le dit au hub (z). Sans
                    # disque à plateaux dont DSM dit s'il dort (tout SSD), la veille ne compte pas.
                    if st["ext"] or now-st["done"]>=21600 or not(rot and rest()):
                        st.update(run=1,ext=0,z=0,p=0,done=now)
                        threading.Thread(target=full,daemon=True).start()
                    else:
                        st["z"]=1
                # Les constantes à part : illisibles, elles ne privent pas du relevé.
                try:
                    w=v
                    o,v=vitals(v)
                    batch=(batch+[[v[0],o]])[-60:]
                    # Quelqu'un d'autre s'est-il servi des disques ? Un disque qui s'éveille, oui.
                    # Des octets lus ou écrits, disques éveillés (une commande sans données, hdparm
                    # -C ou S.M.A.R.T., ne fait bouger que le temps d'activité) : DSM qui les met
                    # en veille (il lit ou écrit vers 9 minutes sans accès, veille à 10, puis en
                    # les arrêtant), ou quelqu'un d'autre ; on le sait deux minutes après, selon
                    # qu'ils dorment ou non. DSM compte la veille depuis le dernier accès, d'où
                    # qu'il vienne : une fenêtre calée sur le relevé se trompait (essais des
                    # 2026-12-09 et 2026-12-10).
                    a=all(asleep(n) for n in rot)
                    if now>st["own"] and not st["run"]:
                        # Réveil : décidé tout de suite ; accès, disques éveillés : dans 2 minutes.
                        if not a and not st["p"] and (st["a"] or w and any(v[1].get("d"+n,())[:2]!=w[1].get("d"+n,())[:2] for n in rot)):
                            st["p"]=now-120*st["a"]
                        if st["p"] and now-st["p"]>=120:
                            st["ext"]|=not a
                            st["p"]=0
                    st["a"]=a
                except Exception:
                    v=None
                if len(batch)>=6:
                    code=send("vitals",{"s":[[round(time.monotonic()-t,1),x] for t,x in batch],"z":st["z"]},sec,st["e"])
                    answer(code)
                    if code//100==2:
                        batch=[]
        except Exception:
            time.sleep(25)
        time.sleep(max(0.5,5-(time.monotonic()-now)))


if __name__=="__main__":
    main()
