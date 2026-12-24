# Fulmar : le protocole des ordres signés (conception 2026-12-11-ecritures-ordre-signe, section 6),
# public. Le hub l'importe pour préparer et vérifier un ordre ; le programme des actions le porte
# tel quel, inséré avant son propre code. Python 3.8 de DSM, bibliothèque standard seule, plus
# cryptography (présente dans DSM) dans check_order seulement. Écrit serré, comme le releveur.
import base64,hashlib,json,re
# Les six actions, la forme d'un ordre et ses bornes. UPDATE n'est pas une action : l'accord
# d'une clé d'accès à une mise à jour du programme (conception 2026-12-13-mise-a-jour-signee), que
# la ligne A ne peut pas permettre.
ACTS=("access.close","access.open","containers.restart","packages.update","dsm.update","rights.change")
UPDATE="program.update"
# Ce que `rights.change` accorde ou retire (conception 2026-12-23-pour-la-0.7.0, section 7) : les
# actions, et la lecture du poids des dossiers. Un droit ajouté ne vaut qu'après RIGHTS_WAIT.
FOLDERS="folders.read"
RIGHTS=ACTS+(FOLDERS,)
RIGHTS_WAIT=86400
ORDER_KEYS={"v","nas","act","args","ack","nonce","nb","na"}
MAX_ORDER=16384
# Les seules durées d'un SSH ouvert, en minutes (conception 2026-12-22-ouvrir-ssh) : le NAS referme.
OPEN_MINUTES=(15,60,240)
SKEW=300
WINDOW=600
B64=re.compile(r"^[A-Za-z0-9_-]*$")
ORIGIN=re.compile(r"^https://([a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?)(?::[0-9]{1,5})?$")
NAS_ID=re.compile(r"^[0-9a-f]{8}$")
# Un conteneur se dit par son identifiant et son nom (conception 2026-12-23-pour-la-0.7.0).
CID=re.compile(r"^[0-9a-f]{64}$")
CNAME=re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")


def b64d(s):
    # Base64url sans bourrage, stricte : tout autre caractère est refusé.
    if not isinstance(s,str) or not B64.match(s):
        raise ValueError("base64url")
    return base64.urlsafe_b64decode(s+"="*(-len(s)%4))


def b64e(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def canon(o):
    # La seule écriture d'un ordre : c'est ce texte que la clé d'accès signe.
    return json.dumps(o,sort_keys=True,separators=(",",":"),ensure_ascii=False).encode()


def order_id(raw):
    return hashlib.sha256(raw).hexdigest()


def parse_keys(k):
    # La ligne K : « alg origine clé », séparées par des virgules ; quatre au plus. ES256 : x et y
    # bruts (64 octets) ; Ed25519 : 32 octets. Une entrée mal formée est ignorée.
    out=[]
    for e in k.split(",") if k else []:
        p=e.split(" ")
        if len(p)!=3 or p[0] not in ("es256","ed25519") or not ORIGIN.match(p[1]):
            continue
        try:
            raw=b64d(p[2])
        except Exception:
            continue
        if len(raw)!=(64 if p[0]=="es256" else 32):
            continue
        out.append((p[0],p[1],raw))
        if len(out)==4:
            break
    return out


def _arg(act,a):
    if act==UPDATE:
        return isinstance(a,str) and re.match(r"^[0-9a-f]{64}$",a) is not None and len(a)==64
    if act=="access.close":
        return a in ("ssh","telnet")
    if act=="access.open":
        return isinstance(a,list) and len(a)==2 and a[0]=="ssh" and type(a[1]) is int and a[1] in OPEN_MINUTES
    if act=="containers.restart":
        return isinstance(a,list) and len(a)==2 and all(isinstance(x,str) for x in a) and bool(CID.match(a[0]) and len(a[0])==64 and CNAME.match(a[1]) and "\n" not in a[1])
    if act=="rights.change":
        # La liste entière voulue, dans l'ordre d'ici ; ouvrir SSH jamais sans pouvoir le fermer.
        return isinstance(a,list) and a==[r for r in RIGHTS if r in a] and ("access.open" not in a or "access.close" in a)
    if act=="dsm.update":
        return isinstance(a,str) and 0<len(a)<=64
    return isinstance(a,list) and 0<len(a)<=64 and all(
        isinstance(p,list) and len(p)==2 and all(isinstance(x,str) and 0<len(x)<=128 for x in p) for p in a)


def _form(o):
    if not isinstance(o,dict) or set(o)!=ORDER_KEYS or type(o["v"]) is not int or o["v"]!=1:
        return False
    nas,args,ack,nb,na=o["nas"],o["args"],o["ack"],o["nb"],o["na"]
    if not isinstance(nas,list) or not 0<len(nas)<=64 or len(set(nas))!=len(nas):
        return False
    if not all(isinstance(n,str) and NAS_ID.match(n) for n in nas):
        return False
    if o["act"] not in ACTS+(UPDATE,) or not isinstance(args,dict) or set(args)!=set(nas):
        return False
    # Ouvrir SSH, redémarrer un conteneur, changer les droits : un seul NAS par signature.
    if o["act"] in ("access.open","containers.restart","rights.change") and len(nas)!=1:
        return False
    if not isinstance(ack,list) or len(ack)>32 or not all(isinstance(a,str) and 0<len(a)<=64 for a in ack):
        return False
    if not isinstance(o["nonce"],str) or not re.match(r"^[A-Za-z0-9_-]{22}$",o["nonce"]):
        return False
    if type(nb) is not int or type(na) is not int or not 0<na-nb<=WINDOW:
        return False
    return all(_arg(o["act"],a) for a in args.values())


def check_order(raw,asr,me,allow,keys,now,seen):
    # Les neuf vérifications, dans l'ordre ; (raison, ordre, rang de la clé). Raison vide : l'ordre
    # passe. Un seul refus, et rien n'est fait.
    try:
        if len(raw)>MAX_ORDER:
            return "format",None,None
        o=json.loads(raw.decode("utf-8"))
        if not _form(o) or canon(o)!=raw:
            return "format",None,None
    except Exception:
        return "format",None,None
    if me not in o["nas"]:
        return "nas",o,None
    if o["act"] not in allow:
        return "action",o,None
    if not o["nb"]-SKEW<=now<=o["na"]+SKEW:
        return "time",o,None
    if order_id(raw) in seen:
        return "replay",o,None
    if not keys:
        return "key",o,None
    try:
        # Présente dans le Python de DSM (37.0.3, vérifiée le 2026-12-12), hors de la bibliothèque
        # standard : sans elle, aucun ordre ne passe, et le releveur continue de lire.
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.asymmetric import ec,ed25519
    except ImportError:
        return "crypto",o,None
    try:
        cd,ad,sig=b64d(asr["cd"]),b64d(asr["ad"]),b64d(asr["sig"])
    except Exception:
        return "signature",o,None
    data=ad+hashlib.sha256(cd).digest()
    for i,(alg,origin,pub) in enumerate(keys):
        try:
            if alg=="es256":
                n=ec.EllipticCurvePublicNumbers(int.from_bytes(pub[:32],"big"),int.from_bytes(pub[32:],"big"),ec.SECP256R1())
                n.public_key().verify(sig,data,ec.ECDSA(hashes.SHA256()))
            else:
                ed25519.Ed25519PublicKey.from_public_bytes(pub).verify(sig,data)
        except Exception:
            continue
        break
    else:
        return "signature",o,None
    host=ORIGIN.match(origin).group(1)
    if len(ad)<37 or ad[:32]!=hashlib.sha256(host.encode()).digest() or ad[32]&5!=5:
        return "authenticator",o,i
    try:
        c=json.loads(cd.decode("utf-8"))
    except Exception:
        return "client",o,i
    if not isinstance(c,dict) or c.get("type")!="webauthn.get" or c.get("origin")!=origin:
        return "client",o,i
    if c.get("challenge")!=b64e(hashlib.sha256(raw).digest()) or c.get("crossOrigin") is True:
        return "client",o,i
    return "",o,i
