# Amadeus sur Discord

Amadeus rejoint un salon vocal Discord avec **son propre compte**, dans un vrai Discord
(fenêtre Edge pilotée) : elle écoute chaque participant, répond avec la vraie voix
japonaise de Kurisu quand on l'appelle, et **partage sa scène** (avatar 3D, fond,
sous-titres français) en Go Live. Elle a **sa propre mémoire**, séparée de ton Amadeus perso.

> ⚠️ **Compte utilisateur piloté par un programme** : contraire aux conditions de Discord,
> le compte peut être banni. Utilise un compte dédié, jamais ton compte principal, et ne
> connecte pas ce compte ailleurs pendant qu'Amadeus tourne (il serait éjecté du vocal).
>
> **Consentement** : Amadeus écoute et transcrit tout ce qui se dit dans le salon.
> Obtiens l'accord des participants avant de démarrer. Les échanges auxquels elle répond
> sont conservés en texte. Le modèle d'IA reçoit aussi des extraits de la conversation
> récente pour comprendre le contexte. Le client ne sauvegarde pas le son du salon.

## Démarrer

1. Installe [Amadeus](README.fr.md) une seule fois avec `scripts\install.bat`.
   Il faut aussi Edge ou Chrome et Node.js avec npm (testé avec Node.js 24).
   Sans GPT-SoVITS, la voix de secours a besoin de FFmpeg dans le PATH.
2. Ouvre **Amadeus** sur le Bureau ou **Amadeus.exe** dans le dossier du projet.
   Le tableau de bord http://127.0.0.1:8643/admin s’ouvre sans démarrer le client.
   Pour recréer l’application et le raccourci, exécute
   `powershell -ExecutionPolicy Bypass -File scripts\build-app.ps1` depuis la racine.
3. Clique sur **Lancer Amadeus**. La première tentative crée `discord-bot\.env`
   s’il manque. Renseigne `DISCORD_USER_TOKEN` pour le compte dédié dans ce fichier
   privé puis réessaie. Les modules Node.js sont installés avec `npm ci` si nécessaire.
   Discord et la scène tournent en arrière-plan. Si Discord demande une connexion,
   sa fenêtre s’ouvre temporairement. La session reste dans `data\discord\discord-profile`.
4. **Arrêter Amadeus** coupe le vocal, le stream et le client Discord. Tu peux modifier
   les réglages et relancer Amadeus depuis la même fenêtre. Fermer la fenêtre pendant
   le vocal laisse le client actif. Rouvre **Amadeus** pour retrouver les commandes.
   **Discord.bat** ouvre le tableau de bord et lance directement le client.
   **Tout_fermer.bat** arrête les deux modes et leurs fenêtres.

Le profil du salon, sa base de souvenirs,
ses réglages et ses journaux restent dans `data\discord\`. Pour changer le port du
serveur Discord, modifie `DISCORD_PORT` dans `backend\.env`.

## Page de configuration

- **État** : compte, salon, présents, activité ; rejoindre / quitter, lancer ou arrêter
  le stream, faire taire ; « Dire quelque chose » (elle réagit comme si tu parlais en vocal).
- **Aperçu** de la scène diffusée.
- **En direct** : ce qu'elle entend (grisé quand elle ne répond pas) et ce qu'elle dit.
- **Réglages** (enregistrement automatique sauf pour les règles de modération) :
  - salon vocal, connexion automatique ;
  - quand elle répond : quand on l'appelle (mots : amadeus, kurisu…), seulement à toi, ou
    à tout le monde ; « délai de relance » (la personne à qui elle répond peut continuer à
    lui parler sans la nommer, tant qu'elle reprend la parole dans ce délai après chaque
    réponse ; ce qu'elle dit pendant qu'Amadeus parle encore est traité juste après) ; l'interrompre en l'appelant ;
  - pendant la relance, « Max, tu viens ? » ferme la conversation avec Amadeus.
    « Tu en penses quoi de Max ? » peut la poursuivre. Les relances sans nom
    sont jugées dans le contexte du dernier échange. Quand tu es seul avec
    Amadeus, une relance ne passe pas par ce filtre de groupe. Elle respecte
    toujours « Je ne te parlais pas ». Règle le délai à zéro
    pour exiger un nouvel appel en mode « Quand on l’appelle ». Les mots
    interdits restent surveillés dans tout le salon.
  - **surnoms et mots à reconnaître** : les pseudos des gens présents dans le vocal sont
    donnés tout seuls à la reconnaissance vocale et au cerveau ; ajoute ici ceux qu'on
    appelle autrement à l'oral (`Max = Maxime_42 (PS5)`) ou des mots difficiles
    (noms de jeux…) ;
  - **ville pour la météo** (quand on lui demande la météo sans dire où) ;
  - langue parlée (français conseillé), phrases par réponse, durée minimale d'une phrase,
    **réactivité** (silence qui marque la fin d'une phrase : plus court = elle répond plus
    vite, mais peut couper ceux qui hésitent), contexte retenu, volume, cerveau ;
  - stream : on/off, fond, sous-titres (+ phrase japonaise), compteur de divergence,
    vue 2D, taille de la scène (au prochain démarrage).
- **Modération** regroupe les mots interdits et les sanctions. Le filtre **Modération**
  dans **En direct** permet de suivre le compteur et les actions pour chaque personne.
- **Mémoire** du serveur : modifiable, effaçable. La section `## KURISU` du profil (son
  personnage) n'est jamais réécrite par le résumé automatique : elle ne change que si tu
  la modifies toi-même. **Oublier les échanges** efface le résumé et les échanges
  enregistrés, vide le contexte vocal et conserve la fiche `## KURISU`.
  **Tout effacer** supprime aussi la fiche. Ces actions ne touchent ni aux journaux
  ni aux réglages, aux sanctions ou à la mémoire du mode navigateur.

## Fiches, affinité et prise de parole

**Mémoire individuelle** utilise le serveur et l’identifiant Discord, même en cas de changement
de pseudo. Un membre peut indiquer « J’aime le piano » ou « Je travaille sur un jeu ». La fiche
conserve jusqu’à douze faits explicites en français. **Actualiser** recharge les fiches et
**Enregistrer la fiche** permet de corriger les faits, les notes et l’affinité. Une modification
de la fiche ne supprime pas les échanges archivés. Le profil partagé existant reste commun.
Les nouveaux échanges identifiés restent séparés par compte. Une demande de rappel comme
« Tu te souviens de ce que je t’ai dit hier ? » recherche uniquement dans ceux de la personne.

L’affinité évolue de −100 à +100. Un remerciement ou un compliment reconnu dans une demande
ajoute 2 points au maximum par minute. Une infraction comptée retire 4 points. À partir de +10,
elle est plus complice. À −10 ou moins, elle est plus réservée. Les sanctions restent identiques.

Dans **Réponses**, le nombre de phrases est un maximum. Les salutations simples, les tests
de micro et les interventions spontanées tiennent sur une ligne. Pour les autres échanges,
elle peut développer sa réponse même si la question est très courte. Dis « fais court »
pour demander une seule phrase. Active **Interventions spontanées** en mode « Quand on
l’appelle » pour lui permettre de répondre à une question au groupe comme « Quelqu’un sait
comment ça marche ? ». Elle attend un silence et respecte un délai après sa dernière réponse
(120 secondes par défaut). L’option est désactivée à l’installation.

## Vision et diagnostic

Dans **Stream**, active la vision avec l’accord du membre. Il peut demander « Amadeus, regarde
mon stream » en partageant son écran. Pour envoyer une image, appelle-la par son nom,
même si vous étiez déjà en train de discuter. Pour choisir toi-même un partage, sélectionne le membre
puis **Commenter**. La réponse est audible dans tout le salon. Si le partage est ouvert dans la
fenêtre Discord d’Amadeus et qu’il n’y a qu’une piste vidéo distante sans caméra concurrente,
elle utilise une image en direct. Sinon elle demande l’aperçu Discord du membre, parfois
décalé ou indisponible. Elle ne capture pas le bureau du PC.

Une image et la question partent vers le fournisseur principal configuré dans `backend/.env`
avec `VISION_MODEL` (par défaut `glm-5.3-flash`). Les fiches, les noms des autres membres et
l’historique ne sont pas joints. La capture n’est pas archivée par Amadeus. La vision est
désactivée par défaut. Les appels au fournisseur peuvent être facturés.

**Temps de réponse** détaille le dernier tour vocal et la moyenne sur 20 réponses au plus.
Le premier délai va de la fin de la parole au démarrage de Whisper, file d’attente comprise.
Quand la carte graphique est disponible, Whisper peut commencer pendant les 320 dernières
millisecondes du silence de fin. Si la personne reprend la parole, la première transcription
est écartée. Amadeus attend toujours la fin du silence réglé avant de répondre ou de modérer.
Les délais suivants couvrent la reconnaissance, la première réplique et la synthèse
jusqu’au premier son programmé localement.
Le délai réseau jusqu’aux auditeurs reste inconnu. Le modèle utilisé est indiqué en cas de
repli. Après une erreur de solde, le fournisseur est mis en pause 30 minutes. Le sélectionner
à nouveau permet de réessayer après recharge. Si ton modèle principal est
`glm-5.3`, le relais Discord essaie d'abord `glm-5.3-flash` chez ce même
fournisseur. Tu peux modifier `DISCORD_FALLBACK_MODEL` dans `backend/.env`
ou le laisser vide pour revenir au modèle principal. Les questions météo
simples comme « Quel temps fait-il à Paris ? » interrogent directement
Open-Meteo avant la formulation de la réponse.

## Régler les infractions

Dans **Réglages → Modération**, saisis un mot ou une expression par ligne. Tu peux
aussi les séparer par des virgules. Le filtre concerne tout le salon. Les variantes
phonétiques aident avec les erreurs de transcription. Désactive-les si des mots
proches déclenchent trop de faux positifs.

- **Une fois par phrase** compte une seule infraction, même en cas de répétition.
  **Chaque occurrence** compte chaque répétition. Une expression composée prend
  le dessus sur les mots qu’elle contient.
- **Insultes envers Amadeus** ne compte une infraction que si la phrase contient
  une expression injurieuse reconnue et que le modèle confirme qu’elle vise Amadeus
  en citant les mots exacts. Les phrases précédentes ne servent pas à sanctionner
  la suivante. Ce filtre prudent peut laisser passer des insultes inhabituelles.
- **Compter les piques envers Amadeus** est une option indépendante, désactivée
  par défaut. Les formules directes comme « Amadeus, t’es nulle » ou « tu sers à
  rien » comptent une fois quand on l’appelle ou qu’on poursuit sa conversation.
  Le test local simule une phrase qui lui est adressée. Un mot interdit a priorité
  sur une pique, qui a priorité sur le jugement de l’IA.
- **Premier seuil** utilise une fenêtre glissante par personne. Par défaut, deux
  infractions en moins de 120 secondes déconnectent la personne du vocal.
- **Récidive** s’applique après chaque action. Par défaut, une nouvelle infraction
  dans les 30 minutes coupe le micro pendant 120 secondes. Sélectionne **Repartir
  de zéro** pour réutiliser le premier seuil après chaque action.
- Chaque seuil permet de choisir **Journal uniquement**, **Déconnecter du vocal**
  ou **Couper le micro**. Une phrase déclenche au maximum une action. Pour observer
  sans sanctionner, choisis le journal et désactive la récidive.

Le **Test sans sanction** utilise les réglages en cours de saisie et son propre
compteur. Il reste local et ne consulte pas l’IA. Clique sur **Appliquer les
règles** pour activer tes modifications, ou sur **Annuler** pour les abandonner.

Les compteurs repartent de zéro au changement de règles, de salon ou au
redémarrage. Les coupures de micro en cours conservent leur échéance. Amadeus
les lève au retour dans le vocal si la personne est absente. Pour intervenir,
le compte a besoin des permissions Discord « Déplacer des membres » ou « Rendre
les membres muets » selon l’action choisie, avec un rôle suffisant.

## Reconnaissance vocale

Dans **Voix**, choisis un modèle Whisper puis clique sur **Charger** ou
**Télécharger et charger**. Le choix reste enregistré pour Discord. Le modèle
actuel continue d’écouter pendant le téléchargement. La jauge indique la VRAM
disponible sur le GPU pour l’ensemble du PC. Essaie **Small** pour économiser
la mémoire, **Large V3 Turbo** pour la rapidité ou **Large V3** pour la précision.

Si tu dis seulement « Amadeus ? », elle attend ta prochaine phrase en silence.
Tu as 10 secondes pour la commencer, même si quelqu’un d’autre parle entre-temps.
Modifie ce délai dans **Réponses → Attente après le nom seul**. Tu peux aussi
poser directement ta question, par exemple « Amadeus, tu m’entends ? ».

## Vérifier l’écoute

Dans **En direct**, une phrase grisée a bien été reconnue. En mode « quand on
l'appelle », dis « Amadeus, tu m’entends ? » pour déclencher une réponse.

Pendant la synthèse vocale, Amadeus laisse la carte graphique générer le son
et continue d’écouter sur le processeur si Whisper `base` est déjà installé.
Elle reprend le modèle habituel dès la fin de la synthèse.

Si la transcription sur carte graphique dépasse quatre secondes, le serveur
confie la phrase au processeur. Il utilise un modèle Whisper déjà installé
(`base`, `small` ou le modèle configuré, dans cet ordre). **En direct** signale
le passage au secours et le retour à la carte graphique. Si le serveur entier
ne répond plus, le client passe à la phrase suivante après quinze secondes.

Sur Discord, si le fournisseur choisi signale un solde épuisé (erreur 402),
le dialogue et la modération utilisent le prochain modèle configuré pendant
cinq minutes. Le choix enregistré reste le même.

## Fonctionnement

```
Edge (compte Amadeus, Discord web)                       mode Discord (8643)
  ├─ micro : remplacé par la voix de Kurisu ◄──────────── /api/tts (GPT-SoVITS)
  ├─ son de chaque participant (déchiffré par Discord) ──► /api/stt (Whisper)
  │     + « qui parle » (messages de la passerelle vocale)      │
  │                                                         /api/chat (mode discord)
  └─ partage d'écran : onglet « Amadeus Stage » ◄── bouche, émotion, sous-titres (/ws/stage)
```

- `discord-bot/amadeus-client.mjs` : pilote la fenêtre Edge, décide quand répondre, joue
  la voix, anime la scène. Journal : `data\discord\amadeus-client.log` (un par lancement, le
  précédent en `.old.log`), avec le délai de chaque réponse : texte reconnu, 1re phrase
  du cerveau, 1er son.
- `backend/app/tools.py` : ce qu'elle sait aller chercher. L'heure et la date (toujours
  connues), la météo (Open-Meteo, gratuit) et une recherche web (celle de GPT-OSS chez
  Groq, clé `GROQ_API_KEY`). Le cerveau ne s'en sert que quand la question le demande :
  1 à 4 s de plus dans ce cas. Une recherche consomme beaucoup du quota gratuit de Groq ;
  s'il est épuisé, les réponses suivantes passent quelques instants par un cerveau de secours.
- Cerveaux (`backend/app/llm.py`, choix dans /admin) : principal (`LLM_API_KEY`), GPT-OSS
  chez Groq (gratuit, très rapide, mais quota par minute vite épuisé à plusieurs) et DeepSeek
  (`DEEPSEEK_API_KEY`, payant, très peu cher : 1re phrase en ~1 s, régulier). Quand le cerveau
  choisi est à court de quota, la question part sur DeepSeek, puis sur le principal.
- `discord-bot/pcm.mjs` : lit la voix (WAV en flux) et la passe en 48 kHz pour Discord.
- `discord-bot/page-inject.js` : injecté dans la page Discord (micro virtuel, écoute).
- `backend/app/discord_cfg.py` : réglages (`data/discord/discord.json`).
- `frontend/stage.html` : la scène diffusée ; `frontend/admin.html` : la configuration.
