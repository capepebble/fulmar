# Fulmar, releveur : lit ce NAS en root et dépose au hub, rien d'autre. Python 3.8 de DSM,
# bibliothèque standard seule (et la vérification Ed25519 de cryptography, livrée avec DSM, pour
# les mises à jour). Lancé par le chargeur du texte collé, qui en vérifie l'empreinte (R, ou une
# mise à jour signée par Cape Pebble et acceptée sur ce NAS). C'est le programme libre : il
# n'écrit rien dans DSM, seulement ses propres fichiers dans /root/.fulmar/. Le programme des
# actions (conception 2026-12-12-actions-payantes, section 3) est celui-ci, complété à la ligne
# #@actions.
import base64,gzip,hashlib,heapq,http.client,json,os,re,secrets,sqlite3,ssl,stat,subprocess,sys,threading,time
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
ME=""
# La liste fermée des lectures, écrite ici par l'agent (nas_agent.releveur.text).
R=[['DSM.Info', 'getinfo', 2], ['Core.System', 'info', 3], ['Core.Region.NTP', 'status', 1], ['Core.System.Utilization', 'get', 1], ['Storage.CGI.Storage', 'load_info', 1], ['Storage.CGI.Smart', 'get_health_info', 1, {}, [4, 'disks', 'device', 64, 0], 1, 1], ['Core.Storage.Disk', 'get_smart_test_log', 1, {}, [4, 'disks', 'device', 64, 0]], ['Storage.CGI.Smart.Scheduler', 'list', 1], ['Core.Share', 'list', 1, {'additional': '["encryption","recyclebin","share_quota","hidden","is_aclmode"]'}], ['Core.Share.Snapshot', 'list', 2, {'offset': 0, 'limit': -1, 'filter': '{"attr":["!hide==true"]}', 'additional': '["desc","lock","schedule_snapshot"]'}, [8, 'shares', 'name', 64, 1]], ['Core.Share.Snapshot', 'get_schedule', 1, {}, [8, 'shares', 'name', 64, 1]], ['Backup.Task', 'list', 1, {'sort_by': 'name', 'additional': '["last_bkp_time","next_bkp_time","last_bkp_result","is_modified","last_bkp_progress","get_source"]'}], ['Backup.Task', 'status', 1, {'blOnline': 'false', 'additional': '["last_bkp_time","next_bkp_time","last_bkp_result","is_modified","last_bkp_progress"]'}, [11, 'task_list', 'task_id', 32, 0]], ['Backup.Repository', 'list', 1], ['Backup.Task', 'get', 1, {'additional': '["incheck_schedule"]'}, [11, 'task_list', 'task_id', 32, 0]], ['Backup.Target', 'get', 1, {}, [11, 'task_list', 'task_id', 32, 0]], ['SDS.Backup.Client.Common.Log', 'list', 1, {'offset': 0, 'limit': 50}], ['ActiveBackup.Activation', 'get', 1], ['ActiveBackup.Task', 'list', 1, {'load_result': 'true', 'load_devices': 'true'}], ['ActiveBackup.Device', 'list', 1, {'load_result': 'true', 'filter': '{"load_available":true}'}], ['ActiveBackup.Overview', 'list_device_last_backup', 1, {'order_by': 'time_start', 'direction': 'ASC'}], ['ActiveBackup.Share', 'list_storage', 1], ['ActiveBackupOffice365', 'get_activation', 1], ['ActiveBackupOffice365', 'list_tasks', 1], ['ActiveBackupGSuite', 'get_activation', 1], ['ActiveBackupGSuite', 'list_tasks', 1], ['Backup.Service.VersionBackup.Target', 'list', 1], ['Core.Package', 'list', 2, {'additional': '["status","autoupdate","silent_upgrade","install_type","updated_at","dependent_packages"]'}], ['Core.Package.Server', 'list', 2, {'blforcereload': 'false', 'blloadothers': 'false'}, 0, 1, 1], ['Core.Package.Setting', 'get', 1], ['Core.Upgrade.Server', 'check', 3, {'need_auto_smallupdate': 'true', 'need_promotion': 'true'}, 0, 1, 1], ['Core.Upgrade.Setting', 'get', 4], ['Core.Hardware.NeedReboot', 'get', 1], ['Core.SecurityScan.Conf', 'get', 1], ['Core.SecurityScan.Status', 'system_get', 1], ['Core.SecurityScan.Status', 'rule_get', 1, {'items': 'ALL'}], ['Core.Security.Firewall', 'get', 1], ['Core.Security.AutoBlock', 'get', 1], ['Core.SmartBlock', 'get', 1], ['Core.OTP.EnforcePolicy', 'get', 1], ['Core.Terminal', 'get', 3], ['Core.QuickConnect', 'get', 2], ['Core.QuickConnect', 'status', 1], ['Core.Security.DSM', 'get', 6], ['Core.User.PasswordPolicy', 'get', 1], ['Core.User.PasswordExpiry', 'get', 1], ['Core.FileServ.SMB', 'get', 3], ['Core.FileServ.AFP', 'get', 2], ['Core.FileServ.NFS', 'get', 3], ['Core.FileServ.FTP', 'get', 3], ['Core.FileServ.FTP.SFTP', 'get', 1], ['Backup.Service.NetworkBackup', 'get', 1], ['Core.SNMP', 'get', 1], ['Core.Web.DSM', 'get', 2], ['Core.Certificate.CRT', 'list', 1], ['Core.Network', 'get', 1], ['Core.Network.Interface', 'list', 1], ['Core.Service', 'get', 3, {'additional': '["active_status"]'}], ['Core.ExternalDevice.UPS', 'get', 1], ['Docker.Container', 'list', 1, {'offset': 0, 'limit': -1, 'type': 'all'}], ['Docker.Container.Resource', 'get', 1], ['Core.User', 'list', 1, {'type': 'local', 'offset': 0, 'limit': -1, 'additional': '["expired","2fa_status"]'}], ['Core.Group.Member', 'list', 1, {'group': '"administrators"', 'ingroup': 'true', 'offset': 0, 'limit': -1}], ['Core.SyslogClient.Log', 'list', 1, {'target': 'LOCAL', 'logtype': 'system,netbackup', 'date_from': 0, 'date_to': 0, 'keyword': '', 'level': '', 'start': 0, 'limit': 50}], ['Core.SyslogClient.Log', 'list', 1, {'target': 'LOCAL', 'logtype': 'ftp,filestation,webdav,cifs,afp,tftp', 'date_from': 0, 'date_to': 0, 'keyword': '', 'level': '', 'start': 0, 'limit': 50}], ['Core.SyslogClient.FileTransfer', 'get', 1], ['Core.SyslogClient.Log', 'list', 1, {'target': 'LOCAL', 'logtype': 'connection', 'date_to': 0, 'keyword': '', 'level': '', 'start': 0, 'limit': 1000}, 0, 1, 0, {'date_from': 86400}], ['Core.SyslogClient.Log', 'list', 1, {'target': 'LOCAL', 'logtype': 'ftp,filestation,webdav,cifs,afp,tftp', 'date_to': 0, 'keyword': '', 'level': '', 'start': 0, 'limit': 2000}, 0, 1, 0, {'date_from': 86400}], ['Core.CurrentConnection', 'get', 1]]
# Son numéro de version, écrit ici par l'agent ; RUN, l'empreinte que le chargeur a lancée ; PUB,
# les clés de publication de Cape Pebble que porte le chargeur (conception
# 2026-12-13-mise-a-jour-signee).
N=7000
RUN=globals().get("RUN","")
PUB=globals().get("PUB",{})
# Le numéro de cette marche du programme, joint à chaque dépôt (plus bas, epoch).
EPOCH=0
# Le corps d'une réponse du hub, lu jusqu'à 64 Ko.
MAX_ANSWER=65536
# Un relevé complet demandé tout de suite : par le hub (« Revérifier maintenant », « s » dans sa
# réponse à un dépôt), ou après un ordre exécuté (programme des actions). Il part au tour suivant,
# au plus un toutes les deux minutes (2026-12-21).
AGAIN=[0]
def load(x):
    # Les valeurs de tête du texte collé (texte 0.4.0 : H, P, T, I, A, K, M, B, R ; S depuis la
    # 0.7.0, facultative), et son empreinte sans les huit valeurs propres au NAS ou au hub, ni la
    # ligne S : la même sur tous les NAS d'une version.
    global X,C,F,ME
    X=x
    C=dict(re.findall(r"^([HPTIAKMBRS])='([^']*)'$",x,re.M))
    y=re.sub(r"^S='folder-sizes'\n(?=exec >/dev/null)","",x,count=1,flags=re.M)
    F=hashlib.sha256(re.sub(r"^([HPTIAKMB])='[^']*'$",r"\1=''",y,flags=re.M).encode()).hexdigest()
    ME=C.get("I","")
    on_load()


def api(a,m,v,p,g=None,full=False):
    # (1, réponse) ; (0, code de DSM) ; (0, -1) sans réponse ; (0, -2) réponse trop grosse :
    # 1 Mo par lecture, et le reste du relevé (g), que le hub refuserait en entier au-delà.
    # `full` : l'erreur entière de DSM (code et détails), pour ses avertissements avant d'agir.
    c=[B,"--exec","api=SYNO."+a,"method="+m,"version=%d"%v]
    c+=["%s=%s"%(k,x if isinstance(x,str) else json.dumps(x)) for k,x in p.items()]
    try:
        o=subprocess.run(c,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=90).stdout
        if g:
            g[0]-=len(o)
        if len(o)>1<<20 or g and g[0]<0:
            return 0,({"code":-2} if full else -2)
        d=json.loads(o)
        if d.get("success"):
            return 1,d.get("data")
        e=d.get("error") if isinstance(d.get("error"),dict) else {}
        return 0,(e if full else int(e.get("code",-1)))
    except Exception:
        return 0,({"code":-1} if full else -1)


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
    left=64
    with open(PROC+"diskstats") as f:
        for l in f:
            r=l.split()
            # Les 64 premiers disques, comme le reste du relevé : le hub refuse une trop longue liste.
            if left and re.match(r"(sata\d+|sd[a-z]+|nvme\d+n\d+)$",r[2]):
                left-=1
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


def relay_mode():
    # Par le relais (conception 2026-12-13-depot-par-le-relais) : une boîte, aucun épinglage.
    return bool(C.get("B"))


def vitals_batch():
    # Les constantes partent toutes les 30 secondes en direct, toutes les deux minutes par le
    # relais (relevées toutes les 5 secondes dans les deux cas).
    return 24 if relay_mode() else 6


def link():
    # Une connexion au dépôt. En direct, épinglage : rien ne part vers un certificat qui n'est pas
    # le sien. Par le relais, certificat et nom vérifiés par les autorités de DSM.
    h,_,port=C["H"].rpartition(":")
    if C["P"]:
        x=ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        x.check_hostname=False
        x.verify_mode=ssl.CERT_NONE
    else:
        x=ssl.create_default_context()
    x.minimum_version=ssl.TLSVersion.TLSv1_3
    s=http.client.HTTPSConnection(h,int(port),context=x,timeout=30)
    s.connect()
    if C["P"] and hashlib.sha256(s.sock.getpeercert(True)).hexdigest() not in C["P"].split(","):
        s.close()
        return None
    return s


def relay_call(method,path,obj=None):
    # Un appel au relais : (code, réponse JSON ou None). La boîte en en-tête.
    s=None
    try:
        s=link()
        if s is None:
            return 0,None
        hd={"Fulmar-Box":C.get("B","")}
        data=None
        if obj is not None:
            data=json.dumps(obj,separators=(",",":")).encode()
            hd["Content-Type"]="application/json"
        s.request(method,path,data,hd)
        r=s.getresponse()
        b=r.read(1<<21)
        return r.status,(json.loads(b) if r.status==200 else None)
    except Exception:
        return 0,None
    finally:
        if s is not None:
            s.close()


def relay_get(path):
    return relay_call("GET",path)


def relay_post(path,obj):
    return relay_call("POST",path,obj)


DROP={}


def drop_private():
    # La paire X25519 du NAS, née ici, réservée à root : le moteur lui répond avec.
    from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey
    if "k" not in DROP:
        try:
            with open(K+"drop") as f:
                raw=d64(f.read().strip())
        except OSError:
            raw=os.urandom(32)
            write_private(K+"drop",e64(raw).encode())
        DROP["k"]=X25519PrivateKey.from_private_bytes(raw)
    return DROP["k"]


def drop_public():
    return e64(drop_raw(drop_private()))


def relay_send(k,z,sec,enroll):
    # Un dépôt par le relais : scellé pour la clé du moteur (signée par sa clé M, relue chaque
    # heure), puis les réponses du moteur, signées par M et ouvertes ici. (code, réponse).
    if not DROP.get("x") or time.monotonic()-DROP.get("t",0)>3600:
        c,rec=relay_get("/v1/drop/"+C["B"]+"/key")
        x=drop_hub_key(C["M"],rec) if c==200 and isinstance(rec,dict) else None
        if not x:
            return 0,b""
        DROP.update(x=x,t=time.monotonic())
    # q : un numéro tiré pour ce dépôt ; le moteur le rend dans sa réponse, qui ne vaut qu'une
    # fois : le relais ne peut pas rejouer une ancienne réponse (un refus, pour faire taire le NAS).
    q=e64(os.urandom(16))
    DROP["q"]=(DROP.get("q") or [])[-15:]+[q]
    head={"k":k,"a":sec,"e":C["T"] if enroll else "","n":drop_public(),"q":q}
    c,got=relay_post("/v1/drop/"+C["B"],{"k":k,"e":drop_seal(DROP["x"],C["B"],head,z)})
    if c!=200:
        return c,b""
    code,data=204,b""
    for a in (got.get("a") if isinstance(got,dict) else None) or []:
        p=drop_open_answer(C["M"],C["B"],drop_private(),a) if isinstance(a,dict) else None
        try:
            d=json.loads(p) if p else None
        except ValueError:
            d=None
        if not isinstance(d,dict) or d.get("q") not in DROP.get("q",[]):
            continue
        DROP["q"].remove(d["q"])
        if "c" in d:
            if type(d["c"]) is int:
                code=d["c"]
        else:
            code,data=200,json.dumps(d).encode()
    return code,data


def send(k,body,sec,enroll):
    # Corps : v version, k sorte, b démarrage, n ordre, h empreinte du texte en marche, p version
    # et empreinte du programme en marche, e numéro de cette marche du programme.
    body.update(v=1,k=k,b=BOOT,n=int(time.monotonic()*1000),h=F,p=[N,RUN])
    if EPOCH:
        body["e"]=EPOCH
    z=gzip.compress(json.dumps(body,separators=(",",":")).encode())
    if relay_mode():
        try:
            return relay_send(k,z,sec,enroll)
        except Exception:
            return 0,b""
    s=None
    try:
        s=link()
        if s is None:
            return 0,b""
        hd={"Authorization":"Fulmar "+sec,"Content-Encoding":"gzip","Content-Type":"application/json"}
        if enroll:
            hd["Fulmar-Enroll"]=C["T"]
        s.request("POST","/v1/"+k,z,hd)
        # Le code, et le corps (64 Ko au plus) : les ordres signés en attente pour ce NAS.
        r=s.getresponse()
        return r.status,r.read(MAX_ANSWER)
    except Exception:
        return 0,b""
    finally:
        if s is not None:
            s.close()


def fetch(r):
    # Le programme d'empreinte r, pris au hub comme le chargeur le prend (2 Mo au plus).
    s=None
    try:
        s=link()
        if s is None:
            return b""
        s.request("GET","/v1/program/"+r,headers={"Fulmar-Box":C.get("B","")})
        a=s.getresponse()
        return a.read(1<<21) if a.status==200 else b""
    except Exception:
        return b""
    finally:
        if s is not None:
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


def epoch():
    # Le numéro de cette marche : plus grand que celui de la marche d'avant (gardé ici, réservé
    # à root) et au moins l'heure. Le hub refuse un dépôt d'une marche passée : qui garderait
    # d'anciens dépôts (le relais) ne peut pas les faire revenir après un redémarrage.
    try:
        with open(K+"epoch") as f:
            p=int(f.read().strip())
    except (OSError,ValueError):
        p=0
    e=max(p+1,int(time.time()))
    try:
        write_private(K+"epoch",str(e).encode())
    except OSError:
        pass
    return e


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
    # Supprimer la tâche arrête tout : service, chargeur, et, si elle a disparu, tout ce que le
    # releveur gardait (secret, copie du programme, mémoire des ordres, mise à jour attendue).
    kept=[K+f for f in ("secret","program","program.new","update","update.new","drop","drop.new","orders","orders.new","dsm-order","epoch","epoch.new")]
    for f in kept*gone+["/run/systemd/system/fulmar.service",D+"l.py",D+"task.sh",D+"from"]:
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


# Les mises à jour signées (conception 2026-12-13-mise-a-jour-signee, section 5).
def d64(s):
    return base64.urlsafe_b64decode(s+"="*(-len(s)%4))


def release_message(n,r):
    # Ce que signe la clé de publication de Cape Pebble ; le chargeur fait le même calcul.
    return b"fulmar-program\n%d\n%s"%(n,r.encode())


def approval_message(me,n,r):
    # Ce que signe le hub de ce texte (clé M) pour dire « oui » à ce NAS.
    return b"fulmar-update-approval\n"+json.dumps({"n":n,"nas":me,"r":r},sort_keys=True,separators=(",",":")).encode()


def check_update(u,m,me,keys,hub,n0,run):
    # La raison d'un refus, ou "" : signée par Cape Pebble, pas plus ancienne que ce programme,
    # pas celui qui tourne, acceptée par le hub de ce texte pour ce NAS.
    try:
        n,r,k,s=u["n"],u["r"],u["k"],u["s"]
        if type(n) is not int or not isinstance(r,str) or not re.fullmatch("[0-9a-f]{64}",r):
            return "format"
        if k not in keys or not isinstance(s,str):
            return "format"
    except Exception:
        return "format"
    if n<n0:
        return "older"
    if r==run:
        return "same"
    try:
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey as E
    except ImportError:
        return "crypto"
    try:
        E.from_public_bytes(d64(keys[k])).verify(d64(s),release_message(n,r))
    except Exception:
        return "release"
    try:
        E.from_public_bytes(d64(hub)).verify(d64(m),approval_message(me,n,r))
    except Exception:
        return "hub"
    return ""


def write_private(path,data):
    # Écrit à côté, synchronisé, puis mis en place : une coupure laisse l'ancien ou le nouveau.
    os.makedirs(K,0o700,exist_ok=True)
    fd=os.open(path+".new",os.O_WRONLY|os.O_CREAT|os.O_TRUNC,0o600)
    with os.fdopen(fd,"wb") as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    os.replace(path+".new",path)
    # Le dossier aussi : sans lui, l'ancien nom peut revenir après une coupure.
    d=os.open(K,os.O_RDONLY)
    try:
        os.fsync(d)
    finally:
        os.close(d)


def install(u,get):
    # Le programme d'abord, puis la décision que lit le chargeur : une coupure entre les deux
    # relance R, et le hub repropose la mise à jour.
    b=get(u["r"])
    if hashlib.sha256(b).hexdigest()!=u["r"]:
        return "program"
    write_private(K+"program",b)
    # b et h : le texte (son R) et le hub (sa clé M) sous lesquels elle a été acceptée. Un autre
    # texte ou un autre hub repartent du programme du texte.
    keep={"n":u["n"],"r":u["r"],"k":u["k"],"s":u["s"],"b":C["R"],"h":C.get("M","")}
    write_private(K+"update",json.dumps(keep,separators=(",",":")).encode())
    return ""


def approved(d,r):
    # Le programme libre ne sait pas vérifier un ordre signé : un texte à clés d'accès demande
    # l'ordre « program.update », que seul le programme des actions lit.
    return "keys" if C.get("K") else ""


def take_update(data,get,tell):
    # Vrai : la mise à jour est installée, le chargeur doit être relancé. Un refus est dit au hub.
    try:
        d=json.loads(data)
        u=d["u"]
    except Exception:
        return False
    why=check_update(u,d.get("m"),ME,PUB,C.get("M",""),N,RUN)
    if not why:
        why=approved(d,u["r"])
    if not why:
        try:
            why=install(u,get)
        except OSError:
            why="disk"
    if why:
        if why!="same":
            try:
                tell([u["n"],u["r"],why])
            except Exception:
                tell([None,None,why])
        return False
    return True


def idle():
    return True


# Le dépôt par le relais (conception 2026-12-13-depot-par-le-relais, section 4) : chaque dépôt
# scellé pour la clé de chiffrement du moteur, signée par sa clé M ; la réponse du moteur scellée
# pour ce NAS et signée par M. Le relais ne lit, ne change ni ne déplace rien.
def e64(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def drop_kdf(shared,eph,to):
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
    return HKDF(algorithm=hashes.SHA256(),length=32,salt=eph+to,info=b"fulmar-drop-v1").derive(shared)


def drop_raw(k):
    from cryptography.hazmat.primitives.serialization import Encoding,PublicFormat
    return k.public_key().public_bytes(Encoding.Raw,PublicFormat.Raw)


def drop_hub_key(m,rec):
    # La clé de chiffrement du moteur, si sa clé M (ligne M du texte) l'a signée ; sinon None.
    try:
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey as E
        x=rec["x"]
        if len(d64(x))!=32:
            return None
        E.from_public_bytes(d64(m)).verify(d64(rec["s"]),b"fulmar-drop-key\n"+x.encode())
        return x
    except Exception:
        return None


def drop_seal(x,box,head,body):
    # Un dépôt scellé pour le moteur : en-tête (sorte, secret, jeton, clé du NAS), puis le corps.
    from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey,X25519PublicKey
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    e=X25519PrivateKey.generate()
    to=d64(x)
    ep=drop_raw(e)
    k=drop_kdf(e.exchange(X25519PublicKey.from_public_bytes(to)),ep,to)
    n=os.urandom(12)
    c=AESGCM(k).encrypt(n,json.dumps(head,separators=(",",":")).encode()+b"\n"+body,b"fulmar-drop-deposit\n"+box.encode())
    return e64(ep)+"."+e64(n+c)


def drop_open_answer(m,box,key,a):
    # La réponse du moteur : signée par sa clé M, scellée pour ce NAS ; sinon None.
    try:
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey as E
        from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PublicKey
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        tag=b"fulmar-drop-answer\n"+box.encode()
        E.from_public_bytes(d64(m)).verify(d64(a["s"]),tag+b"\n"+a["e"].encode())
        ep,_,rest=a["e"].partition(".")
        ep,raw=d64(ep),d64(rest)
        k=drop_kdf(key.exchange(X25519PublicKey.from_public_bytes(ep)),ep,drop_raw(key))
        return AESGCM(k).decrypt(raw[:12],raw[12:],tag)
    except Exception:
        return None


# Le poids des dossiers d'un partage (conception 2026-12-23-pour-la-0.7.0, section 8) : demandé par
# le hub (`f` dans sa réponse aux constantes), et seulement si ce NAS le permet. Une lecture : aucun
# fichier ouvert, aucun lien suivi, rien d'écrit ; en priorité basse, avec autant de repos que de
# travail. Le résultat part en tranches, jointes aux constantes suivantes.
FS_KEEP=3000
FS_LOW=100<<20
FS_CHUNK=48000
FS_SLICE=0.05
FS_LONGEST=12*3600
FS_LINKS=500000
FS_DEPTH=200
FS_FILES=50


class FsStop(Exception):
    pass


def fs_state():
    # s : le parcours en cours, ou son résultat que le hub n'a pas encore confirmé.
    return {"s":None,"at":-1e9}


FS=fs_state()


def fs_new(i,share,files):
    now=time.monotonic()
    return {"id":i,"share":share,"files":files,"n":0,"b":0,"d":0,"no":0,"cut":0,"start":now,"t":now,"md":-1e9,"slow":False,"stop":"","why":"","sec":0,"parts":None,"next":0}


def fs_calm():
    # Ce fil passe après tous les autres : processeur au plus bas, disque seulement quand personne
    # d'autre ne s'en sert (ioprio_set, classe « idle »).
    try:
        os.setpriority(os.PRIO_PROCESS,0,19)
        import ctypes
        n={"x86_64":251,"aarch64":30}.get(os.uname().machine)
        if n:
            ctypes.CDLL(None).syscall(n,1,0,3<<13)
    except Exception:
        pass


def fs_checking():
    # Une vérification ou une reconstruction des disques est en cours.
    try:
        with open(PROC+"mdstat") as f:
            return bool(re.search(r"(resync|recovery|reshape|check)\s*=\s*\d",f.read()))
    except OSError:
        return False


def fs_breath(s):
    now=time.monotonic()
    worked=now-s["t"]
    if worked<FS_SLICE:
        return
    if s["stop"] or not folders_allowed():
        raise FsStop(s["stop"] or "not_allowed")
    if now-s["start"]>=FS_LONGEST:
        s["cut"]=1
    if now-s["md"]>=60:
        s.update(md=now,slow=fs_checking())
    time.sleep(min(2,worked*(4 if s["slow"] else 1)))
    s["t"]=time.monotonic()


def fs_plain(name):
    return re.sub("[\x00-\x1f\x7f]","\ufffd",os.fsencode(name).decode("utf-8","replace"))[:255]


def fs_walk(path,s):
    # Un dossier : [parent, nom, poids, fichiers, poids de ses propres fichiers, date du plus récent,
    # profondeur]. En profondeur d'abord, un seul dossier ouvert par niveau, et seulement les plus
    # lourds gardés : la mémoire reste bornée, quel que soit le partage.
    fl=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|getattr(os,"O_NOATIME",0)
    fd=os.open(path,fl)
    root=[None,"",0,0,0,0,0]
    stack=[]
    kept=[]
    big=[]
    seen=set()
    low=0
    last=time.time()+86400
    try:
        dev=os.fstat(fd).st_dev
        stack.append((root,fd,os.scandir(fd)))
        while stack:
            d,fd,it=stack[-1]
            sub=None
            try:
                for e in it:
                    fs_breath(s)
                    if s["cut"]:
                        break
                    try:
                        x=e.stat(follow_symlinks=False)
                    except OSError:
                        s["no"]+=1
                        continue
                    if stat.S_ISDIR(x.st_mode):
                        # Un autre système de fichiers (instantané, montage) n'est pas ce partage.
                        if x.st_dev!=dev or d is root and e.name=="#snapshot":
                            continue
                        if len(stack)>=FS_DEPTH:
                            s["no"]+=1
                            continue
                        try:
                            sub=os.open(e.name,fl,dir_fd=fd)
                        except OSError:
                            s["no"]+=1
                            continue
                        name=e.name
                        break
                    w=x.st_blocks*512
                    if x.st_nlink>1:
                        if x.st_ino in seen:
                            continue
                        if len(seen)<FS_LINKS:
                            seen.add(x.st_ino)
                        else:
                            # Trop de liens à retenir : chaque nom pour sa part, jamais le tout.
                            w//=x.st_nlink
                    # Une date absurde (avant 1970, ou à venir) n'est pas une date.
                    at=int(x.st_mtime)
                    at=at if 0<at<last else 0
                    d[2]+=w
                    d[3]+=1
                    d[4]+=w
                    d[5]=max(d[5],at)
                    s["n"]+=1
                    s["b"]+=w
                    if s["files"] and w and (len(big)<FS_FILES or w>big[0][0]):
                        heapq.heappush(big,(w,s["n"],fs_plain(e.name),d,at))
                        if len(big)>FS_FILES:
                            heapq.heappop(big)
            except OSError:
                s["no"]+=1
            if sub is not None:
                try:
                    stack.append(([d,fs_plain(name),0,0,0,0,d[6]+1],sub,os.scandir(sub)))
                    s["d"]+=1
                except OSError:
                    os.close(sub)
                    s["no"]+=1
                continue
            stack.pop()
            it.close()
            os.close(fd)
            p=d[0]
            if p is not None:
                p[2]+=d[2]
                p[3]+=d[3]
                p[5]=max(p[5],d[5])
            if d[2]>=low:
                kept.append(d)
                if len(kept)>2*FS_KEEP:
                    # À poids égal, le parent d'abord : un dossier gardé garde les siens.
                    kept.sort(key=lambda d:(-d[2],d[6]))
                    del kept[FS_KEEP:]
                    low=kept[-1][2]
    finally:
        for _,fd,it in stack:
            it.close()
            os.close(fd)
    return root,kept,big


def fs_rows(root,kept,big):
    # Les plus lourds, chacun après son parent : [rang du parent, nom, poids, fichiers, poids de ses
    # propres fichiers, date]. Puis les plus gros fichiers : [dossier, nom, poids, date].
    low=min(FS_LOW,root[2]//500)
    kept=sorted((d for d in kept if d[2]>=low),key=lambda d:(-d[2],d[6]))[:FS_KEEP]
    at={id(d):i for i,d in enumerate(kept)}
    rows=[[at[id(d[0])] if d[0] else -1]+d[1:6] for d in kept]
    for w,_,name,d,t in sorted(big,reverse=True):
        p=[]
        while d[0] is not None:
            p.append(d[1])
            d=d[0]
        rows.append(["/".join(reversed(p))[-1024:],name,w,t])
    return rows


def fs_slices(rows):
    out=[[]]
    size=0
    for r in rows:
        k=len(json.dumps(r,separators=(",",":")))+1
        if out[-1] and size+k>FS_CHUNK:
            out.append([])
            size=0
        out[-1].append(r)
        size+=k
    return out


def fs_run(s):
    try:
        fs_calm()
        # Le nom demandé, cherché dans la liste de DSM : jamais un chemin venu du hub.
        ok,l=api("Core.Share","list",1,{"additional":["encryption"]})
        l=l.get("shares") if ok and isinstance(l,dict) else None
        if not isinstance(l,list):
            raise FsStop("dsm")
        x=[i for i in l if isinstance(i,dict) and i.get("name")==s["share"] and isinstance(i.get("vol_path"),str)]
        if not x:
            raise FsStop("gone")
        if x[0].get("encryption")==1:
            raise FsStop("locked")
        path=x[0]["vol_path"]
        rows=fs_rows(*fs_walk(path if x[0].get("is_usb_share") else path+"/"+s["share"],s))
        s["sec"]=int(time.monotonic()-s["start"])
        s["parts"]=fs_slices(rows)
    except FsStop as e:
        s["why"]=str(e)
    except OSError:
        s["why"]="unreadable"
    except Exception:
        s["why"]="error"


def fs_ask(data):
    # La réponse du hub : `f` demande un parcours, dit quelle tranche lui manque (`k`), ou qu'il
    # n'attend plus rien (`ok`).
    try:
        f=json.loads(data)["f"]
        i=f["id"]
        if not re.fullmatch("[0-9a-f]{16}",i):
            return
    except Exception:
        return
    s=FS["s"]
    if f.get("ok")==1:
        if s and s["id"]==i:
            fs_drop()
        return
    if s and s["id"]==i:
        k=f.get("k")
        if s["parts"] and s["next"]>=len(s["parts"]) and type(k) is int and 0<=k<len(s["parts"]):
            s["next"]=k
        return
    share=f.get("share")
    if not good(share,True) or "/" in share:
        return
    # Un parcours à la fois, et au plus un départ par minute, quoi que demande le hub.
    now=time.monotonic()
    if now-FS["at"]<60:
        return
    fs_drop()
    s=fs_new(i,share,1 if f.get("files")==1 else 0)
    FS.update(s=s,at=now)
    if folders_allowed():
        threading.Thread(target=fs_run,args=(s,),name="fs-"+i,daemon=True).start()
    else:
        s["why"]="not_allowed"


def fs_drop():
    if FS["s"]:
        FS["s"]["stop"]="stopped"
        FS["s"]=None


def fs_busy():
    s=FS["s"]
    return bool(s and s["parts"] is None and not s["why"])


def fs_waiting():
    # Une tranche attend de partir : les constantes n'attendent pas leur demi-minute.
    s=FS["s"]
    return bool(s and s["parts"] and s["next"]<len(s["parts"]))


def fs_said():
    # Joint aux constantes tant que le hub n'a pas tout : l'avancement, l'échec, ou une tranche.
    s=FS["s"]
    if not s:
        return {}
    if not folders_allowed():
        # Le droit retiré depuis : ce qui attendait de partir ne part plus.
        s.update(stop="not_allowed",why="not_allowed",parts=None)
    if s["why"]:
        return {"f":{"i":s["id"],"x":s["why"]}}
    p=s["parts"]
    f={"i":s["id"],"n":s["n"],"b":s["b"],"d":s["d"],"no":s["no"],"c":s["cut"],"t":int(time.monotonic()-s["start"]) if p is None else s["sec"]}
    if p is not None:
        f["of"]=len(p)
        if s["next"]<len(p):
            f.update(k=s["next"],r=p[s["next"]])
    return {"f":f}


def fs_sent(f):
    s=FS["s"]
    if s and f and s["id"]==f["i"] and "k" in f:
        s["next"]=f["k"]+1


# Les crochets du programme des actions : inertes ici. Le programme des actions les remplace à la
# ligne #@actions ; celui-ci ne lit jamais un ordre.
def on_load():
    pass


def on_start():
    pass


def on_answer(data):
    pass


def outcomes():
    return []


def settled(told):
    pass


def extra():
    # Ce que le programme des actions ajoute aux constantes.
    return {}


def folders_allowed():
    # Lire le poids des dossiers : permis par la ligne S du texte, absente par défaut (conception
    # 2026-12-23-pour-la-0.7.0, section 8).
    return C.get("S")=="folder-sizes"


def asked(data):
    # La réponse du hub demande-t-elle un relevé complet tout de suite ? Seulement « "s": 1 ».
    try:
        d=json.loads(data)
        return isinstance(d,dict) and type(d.get("s")) is int and d["s"]==1
    except Exception:
        return False


def off():
    # La tâche vient d'être vue désactivée, changée ou supprimée ; l'arrêt, lui, attend trois tours.
    pass


def force(st,now):
    # Un relevé complet demandé part au tour suivant, au plus un toutes les deux minutes, même si
    # un hub le redemande sans cesse ; jamais pendant un relevé en cours.
    if AGAIN[0] and not st["run"] and now-st["forced"]>=120:
        AGAIN[0]=0
        st["forced"]=now
        st["last"]=-1e9
        st["ext"]=1
        return True
    return False


def too_soon(st,code):
    # Un relevé refusé pour être venu trop tôt (429) après le précédent, comme celui qui suit un
    # ordre : refait une fois, 65 secondes après son départ, au lieu d'attendre dix minutes, ou le
    # réveil des disques (essai du 2026-12-24). Refusé encore : le rythme ordinaire.
    if code!=429:
        st["late"]=0
    elif not st["late"]:
        st.update(late=1,last=st["last"]-535,ext=1)


#@actions


# Ma tâche, regardée chaque minute par la boucle, ou par un fil à part quand la boucle attend : un
# hub ou un relais qui n'en finit pas de répondre ne cache pas une tâche désactivée ou supprimée.
WATCH={"at":-1e9,"misses":0}
WATCHING=threading.Lock()


def look(now):
    # Vrai : trois regards sans la tâche, tout est arrêté.
    with WATCHING:
        if now-WATCH["at"]<60:
            return False
        WATCH["at"]=now
        r=mine()
        if r<2:
            WATCH["misses"]=0 if r==1 else WATCH["misses"]+1
            if WATCH["misses"]:
                off()
        if WATCH["misses"]>=3:
            stop(r<0)
            return True
    return False


def guard():
    while True:
        time.sleep(15)
        try:
            now=time.monotonic()
            gone=now-WATCH["at"]>=75 and look(now)
        except Exception:
            gone=False
        if gone:
            os._exit(0)


def main():
    global BOOT,EPOCH
    with open(D+"task.sh") as f:
        load(f.read())
    with open(PROC+"sys/kernel/random/boot_id") as f:
        BOOT=f.read().strip()
    sec=secret()
    EPOCH=epoch()
    on_start()
    st={"e":1,"info":{},"run":0,"last":-1e9,"slow":-1e9,"no":None,"ext":1,"own":0,"done":-1e9,"z":0,"a":0,"p":0,"go":0,"up":None,"told":None,"forced":-1e9,"late":0}
    rot=spinning()

    def answer(code):
        # 2xx : déposé. 401 ou 403 : refusé par le hub ; le releveur se tait (plus bas).
        if code//100==2:
            st["e"]=0
            st["no"]=None
        elif code in (401,403):
            st["no"]=time.monotonic()

    def refused(x):
        # Une mise à jour refusée, dite au hub une fois (au prochain dépôt des constantes).
        if x!=st["told"]:
            st["up"]=x

    def deposit(k,body,enroll):
        # Un dépôt ; une réponse 200 peut porter une mise à jour signée, et des ordres, que seul le
        # programme des actions lit.
        code,data=send(k,body,sec,enroll)
        answer(code)
        if code==200 and data:
            if not st["go"] and take_update(data,fetch,refused):
                st["go"]=1
            if asked(data):
                AGAIN[0]=1
            fs_ask(data)
            on_answer(data)
        return code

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
            code=deposit("survey",{"r":survey(st["info"],slow)},st["e"])
            if code//100==2 and slow:
                st["slow"]=time.monotonic()
            too_soon(st,code)
        finally:
            # DSM écrit pendant le relevé et jusqu'à 40 s après (mesuré) : pas un réveil d'ailleurs.
            st["own"]=time.monotonic()+120
            st["run"]=0

    WATCH.update(at=-1e9,misses=0)
    threading.Thread(target=guard,daemon=True).start()
    # Premier geste : s'enrôler, pour que le jeton du texte ne puisse servir qu'à ce NAS.
    deposit("vitals",{"s":[]},1)
    v=None
    batch=[]
    while True:
        now=time.monotonic()
        try:
            if st["go"] and not st["run"] and idle():
                # Mise à jour installée : le chargeur relancé en place, qui la vérifie et la lance.
                os.execv(sys.executable,[sys.executable,"-I",D+"l.py"])
            if look(now):
                return
            if st["no"]:
                # Refusé par le hub : ne rien lire, ne rien effacer, redemander une fois par heure.
                # Le hub ne peut pas désinstaller un releveur : seule la suppression de sa tâche
                # dans DSM le retire (plus haut).
                v=None
                batch=[]
                fs_drop()
                if now-st["no"]>=3600:
                    st["no"]=now
                    deposit("vitals",{"s":[]},1)
            else:
                # « Revérifier maintenant », ou un ordre exécuté : le relevé part à ce tour.
                force(st,now)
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
                    if fs_busy():
                        st["own"]=now+120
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
                if len(batch)>=((7 if relay_mode() else 3) if fs_waiting() else vitals_batch()):
                    told=outcomes()
                    body={"s":[[round(time.monotonic()-t,1),x] for t,x in batch],"z":st["z"]}
                    if told:
                        body["o"]=told
                    body.update(extra())
                    f=fs_said()
                    body.update(f)
                    up=st["up"]
                    if up:
                        body["u"]=up
                    code=deposit("vitals",body,st["e"])
                    if code//100==2:
                        fs_sent(f.get("f"))
                    if code//100==2 or code in (400,413):
                        # Reçu, ou illisible pour ce hub : jamais renvoyé tel quel, il serait refusé
                        # sans fin.
                        batch=[]
                        settled(told)
                        if code//100!=2:
                            fs_drop()
                        if up:
                            st["told"],st["up"]=up,None
        except Exception:
            time.sleep(25)
        time.sleep(max(0.5,5-(time.monotonic()-now)))


if __name__=="__main__":
    main()
