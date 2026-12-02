# Changelog

Toutes les modifications notables de Daikin2MQTT seront documentées dans ce fichier.

Le format est basé sur [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/).

## [2.3.0] - 2026-12-02

### Corrigé

- LAN : les requêtes n'utilisent plus `fetch()`, dont les en-têtes imposés `user-agent: node` / `sec-fetch-mode` provoquaient un `HTTP 403` sur certains modules (BRP069A42, mode local qui ne démarrait jamais) ; `node:http` avec les en-têtes de l'application Daikin officielle et une connexion par requête, comme daikin-controller et DaikinOnlineCtrl
- LAN : le mode hybride reconnaît les noms de famille renvoyés par Onecta (`BRP069A4x`, `BRP069B4x`) ; auparavant le LAN n'était utilisé qu'avec une entrée `overrides` manuelle

### Ajouté

- LAN : adaptateurs compatibles étendus à la liste de daikin-controller : `BRP069A41`, `A44`, `BRP069B42`, `B45`, `BRP084A42` (en plus de `A42`/`A43`/`B41`)
- LAN : modes Powerful / Econo / Streamer lus depuis `adv` et écrits avec `/aircon/set_special_mode` (avant : cloud uniquement) ; un module qui refuse bascule sur le cloud pour un appareil hybride
- LAN : limitation de puissance (demand control, `off` / `auto` / `fixed` 40–100 %) via `get/set_demand_control` quand l'unité l'annonce (`dmnd=1`)
- LAN : consommation électrique depuis `get_day/week/year_power_ex`, convertie au format Onecta `consumptionData` (mêmes clés `_heating/coolingConsumption*`) ; l'horloge des modules non reliés au cloud est réglée depuis l'hôte si besoin (`notify_date_time`)
- LAN : découverte UDP optionnelle `daikin.local.discovery` (port 30050) : en mode local, ajoute les modules trouvés et suit leurs changements d'IP (`devices` peut alors être vide) ; en hybride, retrouve l'IP des appareils cloud par MAC
- Les appareils local-only utilisent désormais le gateway `BRP069B4x` (le plus complet) et n'exposent que ce que l'unité annonce (`en_spmode`, `dmnd`, `s_fdir`) ; les états warning/caution toujours à `off` de l'ancien mapping A4x disparaissent
- Local-only : les commandes de balayage suivent les capacités de l'unité (`s_fdir` de `/aircon/get_model_info`) ; une unité sans balayage horizontal ne l'expose plus

### Sécurité

- LAN : les réponses de plus de 64 Ko sont coupées (un vrai module répond en moins de 1 Ko) ; une machine malveillante à l'IP du module ne peut plus saturer la mémoire du daemon
- LAN (hybride) : l'`ipAddress` renvoyée par Onecta doit être une IPv4 simple (même règle que `devices` / `overrides`) ; sinon l'appareil reste en cloud et un avertissement est journalisé

## [2.2.1] - 2026-11-29

### Corrigé

- BRP069A78 : mapping des datapoints de puissance instantanée en lecture seule (W, moyenne 4 min) `domesticHotWaterTank/powerInputHeating{HeatPump,Backup,Booster}Avg4m` (`_…Tank`) et `indoorUnitHydro/powerInput{HeatingHeatPump,HeatingBackup,CoolingHeatPump}Avg4m` (`_…Hydro`) (couverture statique complète)

## [2.2.0] - 2026-11-29

### Corrigé

- Un invalid_grant au démarrage signale aussi `authorizationRequest` au system bridge (Jeedom propose la ré-autorisation) ; détection invalid_grant / timeout d'autorisation unifiée
- Polling cloud : les intervalles qui ne divisent pas 60 min (ex. 45) sont respectés avec des écarts réguliers, sans alternance 45/15 min qui annulait l'économie de quota
- Les commandes ne sont plus ignorées en silence quand le polling a été suspendu plus de 3 h (cache appareils sans expiration)
- MQTT : après une reconnexion, `system/bridge/availability` repasse à `online` et l'état de tous les appareils est republié ; une publication échouée n'est plus considérée comme envoyée
- Le budget API n'est plus figé : le compteur journalier est relu au plus une fois par heure et la fenêtre minute expire après 60 s ; le polling reprend et les écritures ne restent plus bloquées après un quota épuisé
- BRP069B4x : mapping `indoorUnit/name` (`_indoorUnitName`) et couverture `indoorUnit/iconId` en EXTRA audit-only (couverture statique complète)
- LAN : le poller LAN ne bascule plus sur Onecta pour un appareil hybride injoignable ; les autres replis cloud respectent le budget API et sont suspendus jusqu'au prochain reprobe (`probeIntervalMinutes`)
- LAN : transport attaché une seule fois par appareil (plus d'empilement de wrappers / timeouts et probes répétés sur cache)
- LAN : écritures sérialisées par la file d'écriture par appareil et construites depuis un `get_control_info` frais (plus d'écriture concurrente perdue ni d'annulation d'un réglage fait à la télécommande IR)
- LAN : passage ventilation/déshumidification → chaud/froid avec les consignes mémorisées par mode (`dt{mode}`/`dh{mode}`) au lieu de `--`/`M` (`PARAM NG`)
- LAN : le mode ventilateur `fixed` depuis auto/silencieux applique une vraie vitesse (mémoire `dfr{mode}`, défaut 3)
- LAN : une consigne écrite pour un autre mode ne remplace plus la consigne du mode actif (repli cloud)
- LAN : les capteurs absents (`-`) ne sont plus publiés à 0 °C / 0 %
- Local-only : un module injoignable au démarrage est retenté toutes les `probeIntervalMinutes` au lieu d'être ignoré jusqu'au redémarrage
- Local-only : appareils conservés en mémoire (ne disparaissent plus après le TTL cache de 3 h) et routage MQTT `/set` immédiat après un poll cloud
- Local-only : les gateways ne sont plus reconstruites à chaque poll cloud (cache gateway conservé pour les appareils locaux persistants)
- Les erreurs fatales (`invalid_grant`, échec d'authentification, timeout d'autorisation, identifiants manquants, erreur de démarrage) arrêtent désormais le démon via le même arrêt propre que SIGINT/SIGTERM (timers, cron, WebSocket, MQTT) au lieu d'un `process.exit` brutal
- Démarrage : une erreur asynchrone pendant l'attente de l'autorisation OAuth ne fait plus planter le démon (le handler `unhandledRejection` est posé avant le démarrage)

### Sécurité

- Les clés inconnues d'un message `/set` sont ignorées au lieu d'être écrites sur la gateway en cache
- Suppression du paquet abandonné `ip` (alerte SSRF sans correctif) ; détection de l'adresse du callback OIDC réimplémentée avec `os.networkInterfaces()` (même résultat : première IPv4 privée du LAN, sinon 127.0.0.1)
- Rafraîchissement du lockfile : `socks` 2.8.11 / `ip-address` 10.7.6 (via `mqtt`) et `diff` 4.0.4 (via `ts-node`) — `yarn audit` : 0 vulnérabilité

### Modifié

- Dépendance `cache-manager` retirée (cache mémoire interne)
- Interne : `validateData` et `validateDataPath` fusionnées en une seule `validateAndSend` (aucun changement de comportement)
- Validation de configuration réécrite avec zod (messages inchangés) ; les valeurs NaN et les types inattendus qui faisaient planter l'ancien validateur sont désormais rejetés avec le message du champ
- **Node.js ≥ 22.13 requis** (Node 20 en fin de vie ; 22.13 est le minimum de la chaîne d'outils ESLint 10)
- Dépendances : retrait de `ts-morph`, `uuid`, `@types/ip`, `@types/validator`, `@types/node-cron` inutilisés (node-cron 4 embarque ses types) ; `reflect-metadata` déplacé dans `dependencies` (requis à l'exécution par les gateways) ; mises à jour `js-yaml` 5.5.0, `mqtt` 5.16.1, `ws` 8.23.0, `playwright` 1.65.1
- Plus de publication MQTT / commandes Jeedom pour les leaves Onecta `iconId` ; couverture via `EXTRA_DEVICE_DATAPOINTS` + `SETTABLE_MISMATCH_EXCEPTIONS` (retrait de `_iconId`, `_iconIdMain`, `_iconIdTank`, `_gatewayIconId`, `_outdoorUnitIconId`, cmds icône hydro/UI)

### Ajouté

- Contrôle LAN local pour modules Online Controller (`BRP069A42` / `A43` / `B41`) : priorité HTTP local si joignable, sinon cloud Onecta
- `authMode: local` — fonctionnement sans Onecta (MQTT + appareils LAN uniquement ; pas de client cloud)
- Config `daikin.local` (`enabled`, `timeoutMs`, `probeIntervalMinutes`, `pollIntervalSeconds`, `devices`, `overrides`)
- Poller LAN dédié (`pollIntervalSeconds`, défaut 60 s) indépendant du cron cloud / quota Onecta ; `authMode: local` sans polling cloud
- MQTT `_device.accessMode` (`cloud` | `local` | `hybrid`) et `_device.controlPath` (`local` | `cloud` | `degraded_cloud`)
- Guide `docs/workflows/local-control.md`
- `npm test` (build + tous les tests unitaires découverts par `scripts/run-unit-tests.mjs` + smoke tests OAuth + vérification des schémas) et `npm run test:unit [-- filtre]` ; le CI lance désormais `yarn lint` et `yarn test` avant de publier `release-*`
- ESLint 10 + typescript-eslint (`npm run lint` / `lint:fix`, flat config `eslint.config.mjs` ; `src/daikin-cloud` vendorisé exclu, `no-explicit-any` en avertissement) ; corrections des remontées existantes (code inutilisé, `prefer-const`, `@ts-ignore` → `@ts-expect-error`, `cause` des erreurs)

---

## [2.1.10] - 2026-10-12

### Modifié

- Mise à jour des dépendances runtime/dev dans les contraintes Node >= 20 (`js-yaml` 5, `uuid` 14, `ts-morph` 28, plus mqtt/zod/winston/cache-manager et correctifs/mineurs associés) ; conservation de `openid-client` 5 et TypeScript 5.9

### Corrigé

- BRP069A62 / BRP069A61 : couverture API complète pour les management points numériques (diagnostics gateway `0`, identité zone/ballon, setpoint `leavingWaterOffset`, `isPowerfulModeActive`, infos unités auxiliaires MPs `3`–`5`)

---

## [2.1.9] - 2026-09-07

### Ajouté

- BRP069A78 : couverture API complète pour identité/diagnostics hydro/UI/outdoor (`demandOperationMode`, `emergencyMode`, `eepromVersion`, `dateTime`, `miconId`, names, iconIds)

### Modifié

- Mappings `iconId` en lecture seule partout (y compris C4x) ; leaves d’identité `name`/`iconId` settables côté API via `SETTABLE_MISMATCH_EXCEPTIONS`

### Corrigé

- `APP_VERSION` / `daemonVersion` du rapport de debug : résolution correcte de `package.json` sur le layout release-* (lisait un fichier parent → `1.0.0`)

---

## [2.1.8] - 2026-09-07

### Corrigé

- Rapport de debug : afficher la vraie `daemonVersion` depuis `package.json` au lieu de `unknown` (chemin relatif incorrect depuis `dist/modules/gateway`)
- Audit de couverture : exceptions lecture seule intentionnelle pour `climateControlMainZone/name`, `domesticHotWaterTank/name`, `gateway/timeZone`

---

## [2.1.7] - 2026-09-04

### Modifié

- IP/MAC/SSID gateway et version logicielle unité intérieure : publication dans `_device` pour le panneau info équipement Jeedom uniquement (plus de commandes MQTT)
- Support MQTT : publication des champs de diagnostic (`_debugReport`, inventaire API, non mappés, …) uniquement en cas de manque ; appareils sains silencieux sur MQTT
- Jeedom : masquage par défaut de toutes les commandes support/debug (toujours consultables dans la configuration équipement)

### Corrigé

- BRP069A78 : `operationMode` zone principale/ballon et consigne ECS (`temperatureControlDhw` chemin fixe) passés en settable comme l’API
- Audit de couverture : `climateControl/name` en lecture seule intentionnelle (`SETTABLE_MISMATCH_EXCEPTIONS`) — identité équipement via `_device`, pas de CMD MQTT

### Ajouté

- Support MQTT : `_unmappedDatapointsDetail` avec métadonnées leaf (`settable`, `valueType`, `values`, `minValue`/`maxValue`, `stepValue`, `unit`) dans le rapport de debug
- Support MQTT : inventaire `_apiDatapointsDetail` + `_settableMismatches(Detail)` si des leaves settable API sont mappées en lecture seule
- BRP069C4x : mapping de `climateControl/intelligentEyeMode`, `indoorUnit/frontPanelSetting`, `indoorUnit/installationPosition`

### Supprimé

- Commandes MQTT `_gatewayIpAddress`, `_gatewayMacAddress`, `_gatewaySsid`, `_indoorUnitSoftwareVersion` (déplacées vers métadonnées `_device`)
- Export de dump anonymisé vers `config/newConfig/` (remplacé par le rapport MQTT) ; le dossier legacy est supprimé au démarrage du daemon

---

## [2.1.6] - 2026-09-02

### Ajouté

- BRP069C4x : mapping complet des datapoints gateway (LED, heure d'été, région), demandControl, iconId, verrouillage, unités indoor/outdoor (dry keep, EEPROM, thermo on, dégivrage)
- Helper catalogue `demandControlPack` pour le contrôle de puissance (mode + valeur fixe)

---

## [2.1.5] - 2026-09-01

### Corrigé

- BRP069B4x / BRP069A4x : propagation de `gatewayDiagnosticsPack` et `auxiliaryUnitPack` (couverture statique complète, corrige daikinRCCloud #42)
- BRP069A78 : diagnostics gateway, leavingWaterOffset dans temperatureControl, name/isPowerfulModeActive sur ballon ECS, packs unités hydro/outdoor/UI (corrige daikinRCCloud #41)
- Rapport de debug : masquage de `serialNumber` comme les autres champs sensibles
- Rapport de debug : `githubIssueUrl` pointe vers le dépôt `daikintomqtt`

### Ajouté

- Helpers catalogue `temperatureControlLeavingWaterOffset` et `auxiliaryUnitInfoPack`
- Tests de couverture API pour BRP069B4x et BRP069A78

---

## [2.1.4] - 2026-09-01

### Corrigé

- `auxiliaryUnitPack` : ajout modelInfo, serialNumber (indoor/outdoor) et softwareVersion (outdoor) — couverture complète BRP069C4x

---

## [2.1.3] - 2026-09-01

### Ajouté

- `gatewayDiagnosticsPack` : capteurs réseau/diagnostic gateway (IP, MAC, SSID, support MAJ firmware, état d'erreur)
- `auxiliaryUnitPack` : capteurs unités indoor/outdoor (version logicielle, états erreur/avertissement/précaution) pour BRP069C4x
- Mapping read-only `isPowerfulModeActive` en complément de `powerfulMode` (API firmware 2.6.x)
- Module métadonnées support : génération du rapport de debug, URL issue GitHub, synchronisation des commandes support avec masquage des données sensibles
- Tests unitaires pour l'audit de couverture API et les métadonnées support (`test/unit/apiCoverageAudit.test.js`, `test/unit/supportMetadata.test.ts`)

### Corrigé

- Audit de couverture API : normalisation des chemins datapoint (fix segments `//`), prise en compte metadata `_device`, matching des placeholders `#value#`
- Preset mode Home Assistant : fallback sur `_isPowerfulModeActive` si `_powerfulMode` est absent

### Modifié

- Enrichissement `_device` : `ipAddress`, `macAddress`, et alias `ssid` pour `wifiConnectionSSID`
- Rapport de debug : inclusion du message de support, indication de troncature si les datapoints non mappés dépassent la limite d'affichage (`totalUnmappedCount`)

---

## [2.1.2] - 2026-09-01

### Ajouté

- `authorizationTimeoutSeconds` : délai d'attente configurable pour l'autorisation OAuth navigateur (60–3600 s, validé au démarrage)

### Modifié

- Renommage du package npm : `daikin-deamon` → `daikin2mqtt`

---

## [2.1.1] - 2026-08-31

### Ajouté

- Nettoyage au démarrage des topics MQTT retenus obsolètes (`cleanStaleRetainedTopics`)
- WebSocket : prise en charge des caractéristiques imbriquées et des références dans `applyWebSocketUpdate`
- Module `shutdown.ts` : gestion centralisée de l'arrêt propre (skip poll/publish pendant le shutdown)

### Modifié

- Métadonnées appareil : clés dynamiques dans `AbstractGateway`, enregistrement automatique dans `DynamicGateway`
- `RateLimiter` : fusion des mises à jour partielles, conservation des valeurs précédentes si absentes
- Gestion des erreurs OAuth mobile et transport HTTP affinées
- Point d'entrée `main.ts` (DaikinToMQTT) : meilleure gestion des rejets de promesses non gérés

---

## [2.1.0] - 2026-08-30

### Ajouté

- `authMode: mobile_app` — OAuth Gigya/PKCE (porté depuis [homebridge-daikin-cloud](https://github.com/mp-consulting/homebridge-daikin-cloud)), jetons stockés dans `daikin-mobile-tokenset`
- Complétion automatique de l'inscription Onecta en attente (erreur Gigya 206001) via `completePendingRegistration`
- Client WebSocket Onecta (`src/daikin-cloud/onecta/websocket.ts`) : heartbeat, reconnexion exponentielle, mises à jour temps réel (0 GET)
- `wsUpdateMapper` : WS → cache device → MQTT, skip du refresh post-action si le changement est confirmé par WebSocket
- `DynamicGateway` : fallback automatique pour les modèles d'appareils inconnus (`system.dynamicFallback`, `system.exposeReadOnly`)
- Module `requestBudget` : seuils de quota par mode d'authentification, polling adaptatif (×1.5 bas / ×2 critique)
- Module `actionRefresh` : modes 1/2/3, stratégies `timer` / `merge_with_poll` / `disabled`
- `writeQueue` : file PATCH séquentielle par appareil avec coalescence configurable (`commandCoalesceMs`, défaut 400 ms)
- Publication MQTT optimiste après commande (`publishOptimisticUpdate`) — modes 2 et 3
- `httpTransport: node | curl` avec User-Agent mobile Daikin (contournement WAF/TLS)
- Arrêt propre sur `SIGINT`/`SIGTERM` : arrêt cron, fermeture WebSocket, flush des commandes en attente, vidage cache gateway, déconnexion MQTT
- Capteurs pont système MQTT : `API Budget Status`, `Auth Mode`, `WebSocket Connected`, `Next Polling At`, `Daily Quota Limit`, `Skipped Refresh Count`
- Validation Zod des TokenSet, script `schema:check`, tests d'intégration OAuth (`oauth-developer-portal`, `oauth-mobile-app`)
- Refactoring gateways : `AbstractGateway`, `metadataRegistry`, catalogues de caractéristiques
- `CharacteristicWriter`, `ScheduleManager`, gateways spécialisées (`MonoZoneClimateGateway`, `MultiZoneClimateGateway`, `DualZoneHeatPumpGateway`, `ExtendedMonoZoneClimateGateway`)
- `publishOnDelta` : skip publication MQTT si le payload est inchangé
- Refresh quotidien des stats énergie à heure configurable (`energyStatsRefreshTime`, défaut `23:58`)
- Mode API mock (`useMock` / `mockId`) pour tests sans cloud production
- Node.js ≥ 20 requis

### Modifié

- `RateLimiter` : fusion des en-têtes HTTP rate-limit partiels (compatibilité WebSocket), modes retry refresh/connectivité séparés
- TypeScript strictness renforcée, compilation limitée à `src/` pour la CI
- Point d'entrée restructuré : `src/main.ts` (DaikinToMQTT)
- Intervalles de polling réduits quand le WebSocket est actif (minimum 30 min jour / 60 min nuit en mode `mobile_app`)
- Pause du polling post-action pendant le debounce pour éviter les GET en double

### Corrigé

- Gestion auth : classe `AuthenticationError`, détection centralisée `isAuthFailure`, suppression auto du jeton sur `invalid_grant`
- Retry automatique sur erreurs gateway 502/503/504 et erreurs réseau avec backoff exponentiel et jitter
- Déduplication du refresh token OAuth (`refreshPromise`) dans le flux mobile OAuth

---

## [2.0.4] - 2025

### Modifié

- Amélioration de la gestion des données de consommation énergétique dans `BaseModules`
- Ajustement des intervalles de polling cron pour de meilleures performances

---

## [2.0.3] - 2025

### Modifié

- Synchronisation des numéros de version entre `package.json` et `SystemBridge.ts`

---

## [2.0.2] - 2025

### Modifié

- Amélioration du logging et de l'assignation des propriétés dans `BaseModules`

---

## [2.0.1] - 2025

### Ajouté

- Logging et gestion d'erreurs Daikin renforcés, dont timeout d'autorisation OIDC

### Corrigé

- `updateDaikinDevice` retourne un objet résultat détaillé au lieu d'un booléen
- `dataPointPath` : `null` → `undefined` pour compatibilité API
- `getTimeUntilNextInterval` corrigé pour éviter les polls immédiats ou décalés
- `RateLimiter` : retry sur erreurs de connectivité (`ECONNRESET`, timeout, DNS) avec backoff exponentiel

---

## [2.0.0] - 2025

### Ajouté

- Intégration Daikin Cloud OIDC (authentification Developer Portal)
- Architecture TypeScript avec gateways statiques (BRP069A4x, BRP069A61, BRP069A62, BRP069A78, BRP069B4x, BRP069C4x, BRP069C41, BRP069C8x)
- Intervalles de polling jour/nuit configurables via `node-cron`
- Intégrations MQTT : format messages Jeedom et Home Assistant Discovery
- Modes refresh post-action (1/2/3) et délai de refresh post-action
- Configuration YAML avec validation stricte (`configValidator`)
- Documentation des erreurs de validation (`VALIDATION_ERRORS_DOCUMENTATION_EN.md`, `VALIDATION_ERRORS_DOCUMENTATION_FR.md`)
- Métriques de consommation énergétique et découverte capteurs Home Assistant
- Rate limiting avec suivi quota journalier et persistance cache
- Gestionnaire d'erreurs avec retry sur échecs transitoires
