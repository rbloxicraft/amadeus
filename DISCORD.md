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
- **Réglages** (appliqués immédiatement) :
  - salon vocal, connexion automatique ;
  - quand elle répond : quand on l'appelle (mots : amadeus, kurisu…), seulement à toi, ou
    à tout le monde ; « suite de conversation » (la personne à qui elle répond peut continuer à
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
- **Modération** (cochée par défaut) : deux sortes d'infractions. Les insultes envers
  Amadeus (le cerveau juge chaque phrase qui lui est adressée ; taquineries et jurons entre
  potes exclus) et les **ban words**, mots interdits que tu listes, dits par n'importe qui
  dans le vocal (reconnus aussi mal écrits par Whisper : « connar », « nique ta mer » ;
  Amadeus ne les dit jamais). 2 infractions
  en moins de 2 min : déconnexion du vocal ; si la personne recommence après être revenue
  (dans les 30 min), mute serveur (2 min par défaut), levé tout seul, même après un
  redémarrage. Le compte Amadeus doit avoir les permissions « Déplacer des membres » et
  « Rendre les membres muets », et un rôle au-dessus des personnes concernées.
- **Mémoire** du serveur : modifiable, effaçable. La section `## KURISU` du profil (son
  personnage) n'est jamais réécrite par le résumé automatique : elle ne change que si tu
  la modifies toi-même.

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
