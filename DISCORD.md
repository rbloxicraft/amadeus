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
2. **Discord.bat** prépare `discord-bot\.env` s'il manque. Renseigne
   `DISCORD_USER_TOKEN` pour le compte dédié dans ce fichier privé.
   Les clés d'IA restent dans le fichier commun `backend\.env`.
3. Relance **Discord.bat**. Au premier démarrage configuré, le lanceur installe les
   modules Node.js avec `npm ci`. Il ouvre Discord, la scène et la page
   d'administration http://127.0.0.1:8643/admin. Si nécessaire, connecte le compte
   dédié dans la fenêtre Discord. Sa session reste dans `data\discord\discord-profile`.
4. Clique sur **Tout fermer** dans le panneau Amadeus pour arrêter les deux modes,
   leurs fenêtres dédiées et la voix. Le raccourci **Tout_fermer.bat** a le même effet.

Laisse la scène visible pendant la diffusion. Le profil du salon, sa base de souvenirs,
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

## Régler les infractions

Dans **Réglages → Modération**, saisis un mot ou une expression par ligne. Tu peux
aussi les séparer par des virgules. Le filtre concerne tout le salon. Les variantes
phonétiques aident avec les erreurs de transcription. Désactive-les si des mots
proches déclenchent trop de faux positifs.

- **Une fois par phrase** compte une seule infraction, même en cas de répétition.
  **Chaque occurrence** compte chaque répétition. Une expression composée prend
  le dessus sur les mots qu’elle contient.
- **Insultes envers Amadeus** ajoute une infraction au même compteur si le modèle
  détecte une insulte qui lui est adressée et qu’aucun mot interdit n’a déjà compté.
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
