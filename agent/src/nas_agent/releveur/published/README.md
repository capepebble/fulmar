Les programmes libres du releveur des versions publiées depuis la 0.4.0, nommés `<empreinte>.py` (SHA-256 du fichier, valeur `R` des textes de cette version). L'adresse de dépôt les sert tels quels à un NAS dont le texte est plus ancien que le moteur, s'il a perdu sa copie ; chaque version dont le programme change y ajoute le sien. Les programmes des actions n'y sont jamais : le moteur ne sert que ceux que la clé de publication de Cape Pebble a signés.

`signatures.json` : pour chaque programme libre publié (par son empreinte), sa version, son numéro de version et sa signature de mise à jour par la clé de publication de Cape Pebble (conception 2026-12-13-mise-a-jour-signee), écrits par Cape Pebble à chaque version publiée. Le moteur ne propose à ses NAS qu'un programme libre qui y figure, signature vérifiée.

`85356d90….py` : le programme d'une construction d'avant la 0.4.0 (2026-12-13), jamais publié ni signé, que le premier hub en service épinglait dans ses textes ; servi seulement à qui le demande par son empreinte, jamais proposé en mise à jour. À retirer quand plus aucun texte ne l'épingle.

`f77bd25f….py` : de même, le programme de la construction du matin du 2026-12-16 (0.3.1 avec le numéro de marche), épinglé par un texte collé juste avant la 0.4.0 ; servi par son empreinte, il se met ensuite à jour vers la 0.4.0 signée d'un clic.
