# Catalogue des commandes Jeedom par équipement

Inventaire des commandes (`info` / `action`) générées par **daikintomqtt** et matérialisées automatiquement dans le plugin **daikinRCCloud**.

Source de vérité : les gateways TypeScript + [`converter/jeedom.ts`](../src/modules/converter/jeedom.ts).  
Ce document sert de base pour définir les `generic_type` Jeedom ; **aucune application de nouveaux types génériques n’est faite ici** (voir [annexe](#annexe--lacunes-generic_type)).

## Sommaire

1. [Conventions communes](#1-conventions-communes)
2. [BRP069A4x / B4x / C4x — clim mono-zone étendue](#2-brp069a4x--b4x--c4x--clim-mono-zone-étendue)
3. [BRP069C41 / C8x — clim mono-zone simple](#3-brp069c41--c8x--clim-mono-zone-simple)
4. [BRP069A78 — multi-zone (Main + Tank)](#4-brp069a78--multi-zone-main--tank)
5. [BRP069A61 / A62 — dual-zone heat pump](#5-brp069a61--a62--dual-zone-heat-pump)
6. [Packs conditionnels](#6-packs-conditionnels)
7. [Pont SystemBridge](#7-pont-systembridge)
8. [Support / diagnostics + DynamicGateway](#8-support--diagnostics--dynamicgateway)
9. [Annexe — lacunes `generic_type`](#annexe--lacunes-generic_type)

---

## 1. Conventions communes

### Flux

```
Gateway (catalog / BRP069*) → état MQTT {deviceId}
                           → generateCMD() → jeedom/{deviceId}
                           → daikinRCCloud::generateCMD() → cmd Jeedom
```

Il n’existe qu’un seul `eqType` Jeedom : `daikinRCCloud`. Les « types d’équipement » correspondent aux **familles de gateway** du daemon.

### Liaison info ↔ action

| Type caractéristique | Info (`logicalId`) | Sous-type info | Actions générées | Sous-type action | Lien |
|----------------------|--------------------|----------------|------------------|------------------|------|
| Binary settable | `_foo` | `binary` | `_foo_ON`, `_foo_OFF` | `other` | `value` = logicalId de l’info |
| Numeric settable | `_foo` | `numeric` | `_foo_Slider` | `slider` | idem |
| String / enum settable | `_foo` | `string` | `_foo_Select` | `select` | idem (`listValue` = `val\|val;…`) |
| Read-only | `_foo` | selon type | — | — | — |

Côté PHP, le lien est stocké via `$cmd->setValue($infoCmdId)`. À l’exécution, le suffixe est retiré et le daemon reçoit `{ "_foo": value }` sur `{deviceId}/set`.

### `generic_type` déjà posés (code actuel)

| Cmd | `generic_type` |
|-----|----------------|
| Infos binary settable « State / Eco / Powerful / … » (selon gateway) | `ENERGY_STATE` |
| Actions `*_ON` | `ENERGY_ON` (toujours, via `jeedom.ts`) |
| Actions `*_OFF` | `ENERGY_OFF` (toujours, via `jeedom.ts`) |
| Autres | *aucun* |

### Colonnes des tableaux

| Colonne | Signification |
|---------|---------------|
| **logicalId** | Clé MQTT / `logicalID` Jeedom de l’**info** |
| **Sous-type** | `binary` / `numeric` / `string` |
| **W** | Writable (`settable`) → actions générées |
| **Actions** | Suffixes créés si W |
| **generic_type** | Valeur actuelle sur l’**info** (les ON/OFF ont toujours ENERGY_ON/OFF) |
| **Description** | Rôle fonctionnel |
| **Notes** | Conditionnel, valeurs enum, unité, particularités |

---

## 2. BRP069A4x / B4x / C4x — clim mono-zone étendue

| | |
|--|--|
| **Modèles API** | `BRP069A4*`, `BRP069B4*`, `BRP069C4*` (sauf C41) |
| **Gateway** | `ExtendedMonoZoneClimateGateway` (`BRP069A4x` / `B4x` / `C4x`) |
| **MP principal** | `climateControl` |

### Matrice des différences A4x / B4x / C4x

| Caractéristique | A4x | B4x | C4x |
|-----------------|-----|-----|-----|
| `_isInWarningState` | oui | — | oui |
| `_isInCautionState` | oui | — | oui |
| `_isCoolHeatMaster` | — | — | oui |
| `_econoMode` | — | W | W |
| `_streamerMode` | — | W | W |
| `_intelligentEyeMode` | — | — | W |
| `_outdoorSilentMode` | — | — | W |
| `_fanHorizontal` | — | W | W |
| `_fanVertical` | W | W | W |
| Room temp range fixe 10–30 °C | oui | min/max API | min/max API |

Tous incluent aussi : [`gatewayDiagnosticsPack`](#61-gateway-diagnostics), indoor/outdoor **si présents** sur le device ([§6.2](#62-unité-intérieure--extérieure)).

### Commandes communes (base + options)

| logicalId | Sous-type | W | Actions | generic_type | Description | Notes |
|-----------|-----------|---|---------|--------------|-------------|-------|
| `_isHolidayModeActive` | binary | — | — | — | Mode absence / holiday actif | RO |
| `_isInErrorState` | binary | — | — | — | Appareil en erreur | RO |
| `_isInWarningState` | binary | — | — | — | Avertissement | A4x, C4x |
| `_isInModeConflict` | binary | — | — | — | Conflit de mode | RO |
| `_isInCautionState` | binary | — | — | — | Caution | A4x, C4x |
| `_isCoolHeatMaster` | binary | — | — | — | Unité maître froid/chaud | C4x |
| `_operationMode` | string | oui | `_Select` | — | Mode de fonctionnement | `fanOnly`, `heating`, `cooling`, `auto`, `dry` |
| `_onOffMode` | binary | oui | `_ON` / `_OFF` | `ENERGY_STATE` | Marche / arrêt | |
| `_econoMode` | binary | oui | `_ON` / `_OFF` | `ENERGY_STATE` | Mode éco | B4x, C4x |
| `_powerfulMode` | binary | oui | `_ON` / `_OFF` | `ENERGY_STATE` | Mode puissant (consigne) | |
| `_isPowerfulModeActive` | binary | — | — | — | Mode puissant réellement actif | RO |
| `_streamerMode` | binary | oui | `_ON` / `_OFF` | `ENERGY_STATE` | Purification streamer | B4x, C4x |
| `_intelligentEyeMode` | binary | oui | `_ON` / `_OFF` | `ENERGY_STATE` | Détection présence | C4x |
| `_roomTemperature` | numeric | — | — | — | Température pièce | °C |
| `_roomHumidity` | numeric | — | — | — | Humidité pièce | % |
| `_outdoorTemperature` | numeric | — | — | — | Température extérieure | °C |
| `_outdoorSilentMode` | binary | oui | `_ON` / `_OFF` | `ENERGY_STATE` | Silence extérieur | C4x |
| `_temperatureControl` | numeric | oui | `_Slider` | — | Consigne température pièce | °C, dépend de `operationMode` |
| `_fanCurrentMode` | string | oui | `_Select` | — | Mode ventilateur | `auto`, `quiet`, `fixed` (si fan pack) |
| `_fanFixed` | numeric | oui | `_Slider` | — | Vitesse fixe ventilateur | si fan pack |
| `_fanHorizontal` | string | oui | `_Select` | — | Direction horizontale | `stop`, `swing` — B4x/C4x |
| `_fanVertical` | string | oui | `_Select` | — | Direction verticale | `stop`, `swing`, `windNice` |
| `_heatingConsumptionD` | numeric | — | — | — | Conso chauffage jour | kWh |
| `_heatingConsumptionW` | numeric | — | — | — | Conso chauffage semaine | kWh |
| `_heatingConsumptionM` | numeric | — | — | — | Conso chauffage mois | kWh |
| `_coolingConsumptionD` | numeric | — | — | — | Conso froid jour | kWh |
| `_coolingConsumptionW` | numeric | — | — | — | Conso froid semaine | kWh |
| `_coolingConsumptionM` | numeric | — | — | — | Conso froid mois | kWh |
| `_isLockFunctionEnabled` | binary | oui | `_ON` / `_OFF` | — | Verrouillage fonctions | |
| `_demandControlCurrentMode` | string | oui | `_Select` | — | Mode demande électrique | `off`, `auto`, `fixed`, `scheduled` |
| `_demandControlFixed` | numeric | oui | `_Slider` | — | Niveau demande fixe | |

---

## 3. BRP069C41 / C8x — clim mono-zone simple

| | |
|--|--|
| **Modèles API** | `BRP069C41`, `BRP069C8*` |
| **Gateway** | `MonoZoneClimateGateway` |
| **MP** | `climateControl` |

Pas de packs gateway / indoor / outdoor / demandControl / humidité / `_isPowerfulModeActive`.

| logicalId | Sous-type | W | Actions | generic_type | Description | Notes |
|-----------|-----------|---|---------|--------------|-------------|-------|
| `_isHolidayModeActive` | binary | — | — | — | Mode holiday | RO |
| `_isInErrorState` | binary | — | — | — | Erreur | RO |
| `_isInModeConflict` | binary | — | — | — | Conflit de mode | RO |
| `_operationMode` | string | oui | `_Select` | — | Mode | `auto`, `dry`, `cooling`, `heating`, `fanOnly` |
| `_onOffMode` | binary | oui | `_ON` / `_OFF` | `ENERGY_STATE` | Marche / arrêt | |
| `_roomTemperature` | numeric | — | — | — | Température pièce | °C |
| `_outdoorTemperature` | numeric | — | — | — | Température extérieure | °C |
| `_temperatureControl` | numeric | oui | `_Slider` | — | Consigne | °C |
| `_fanCurrentMode` | string | oui | `_Select` | — | Mode ventilateur | `auto`, `quiet`, `fixed` |
| `_fanFixed` | numeric | oui | `_Slider` | — | Vitesse fixe | |
| `_powerfulMode` | binary | oui | `_ON` / `_OFF` | `ENERGY_STATE` | Mode puissant | sans info « active » |
| `_heatingConsumptionD/W/M` | numeric | — | — | — | Conso chauffage | kWh |
| `_coolingConsumptionD/W/M` | numeric | — | — | — | Conso froid | kWh |

---

## 4. BRP069A78 — multi-zone (Main + Tank)

| | |
|--|--|
| **Modèle API** | `BRP069A78` |
| **Gateway** | `MultiZoneClimateGateway` |
| **MP** | `climateControlMainZone`, `domesticHotWaterTank` |

Packs conditionnels : gateway diagnostics, hydro/UI, outdoor ([§6](#6-packs-conditionnels)).

### Zone principale (`Main`)

| logicalId | Sous-type | W | Actions | generic_type | Description | Notes |
|-----------|-----------|---|---------|--------------|-------------|-------|
| `_controlModeMain` | string | — | — | — | Mode de contrôle | RO |
| `_errorCodeMain` | string | — | — | — | Code erreur zone | RO |
| `_isHolidayModeActiveMain` | binary | — | — | — | Holiday | RO |
| `_isInEmergencyStateMain` | binary | — | — | — | Urgence | RO |
| `_isInErrorStateMain` | binary | — | — | — | Erreur | RO |
| `_isInInstallerStateMain` | binary | — | — | — | Mode installateur | RO |
| `_isInWarningStateMain` | binary | — | — | — | Warning | RO |
| `_onOffModeMain` | binary | oui | `_ON` / `_OFF` | `ENERGY_STATE` | Marche / arrêt zone | |
| `_operationModeMain` | string | oui | `_Select` | — | Mode opération | `heating` |
| `_roomTemperatureMain` | numeric | — | — | — | Température pièce | °C |
| `_outdoorTemperatureMain` | numeric | — | — | — | Température extérieure | °C |
| `_leavingWaterTemperatureMain` | numeric | — | — | — | Temp. eau départ | °C |
| `_leavingWaterOffsetMain` | numeric | — | — | — | Offset eau départ (mesure) | °C |
| `_setpointModeMain` | string | — | — | — | Mode de consigne | RO |
| `_temperatureControlMain` | numeric | oui | `_Slider` | — | Consigne pièce | °C |
| `_temperatureControlWaterMain` | numeric | oui | `_Slider` | — | Consigne eau départ | °C |
| `_temperatureControlWaterOffsetMain` | numeric | oui | `_Slider` | — | Consigne offset eau | °C |
| `_heatingConsumption{D,W,M}Main` | numeric | — | — | — | Conso chauffage | kWh |
| `_coolingConsumption{D,W,M}Main` | numeric | — | — | — | Conso froid | kWh |

### Ballon ECS (`Tank`)

| logicalId | Sous-type | W | Actions | generic_type | Description | Notes |
|-----------|-----------|---|---------|--------------|-------------|-------|
| `_nameTank` | string | — | — | — | Nom ballon | RO |
| `_errorCodeTank` | string | — | — | — | Code erreur | RO |
| `_heatupModeTank` | string | — | — | — | Mode montée en température | RO |
| `_isHolidayModeActiveTank` | binary | — | — | — | Holiday | RO |
| `_isInEmergencyStatTank` | binary | — | — | — | Urgence | **typo historique** `Stat` (pas `State`) |
| `_isInErrorStateTank` | binary | — | — | — | Erreur | RO |
| `_isInInstallerStateTank` | binary | — | — | — | Installateur | RO |
| `_isInWarningStateTank` | binary | — | — | — | Warning | RO |
| `_onOffModeTank` | binary | oui | `_ON` / `_OFF` | `ENERGY_STATE` | Marche / arrêt ECS | |
| `_operationModeTank` | string | oui | `_Select` | — | Mode | `heating` |
| `_powerfulModeTank` | binary | oui | `_ON` / `_OFF` | `ENERGY_STATE` | Boost ECS | |
| `_isPowerfulModeActiveTank` | binary | — | — | — | Boost actif | RO |
| `_tankTemperatureTank` | numeric | — | — | — | Température ballon | °C |
| `_setpointModeTank` | string | — | — | — | Mode consigne | RO |
| `_domesticHotWaterTemperatureTank` | numeric | oui | `_Slider` | — | Consigne ECS | °C, path fixe `heating` |
| `_powerInputHeating{HeatPump,Backup,Booster}Avg4mTank` | numeric | — | — | — | Puissance ECS PAC / appoint / booster (moy. 4 min) | W |

---

## 5. BRP069A61 / A62 — dual-zone heat pump

| | |
|--|--|
| **Modèles API** | `BRP069A61`, `BRP069A62` |
| **Gateway** | `DualZoneHeatPumpGateway` |
| **MP** | `"0"` gateway, `"1"` chauffage, `"2"` ECS |

A62 = zone 1 étendue (`zone1Extended: true`). Diagnostics gateway réduits (pas le pack complet).

### Zone 1 (chauffage)

| logicalId | Sous-type | W | Actions | generic_type | Description | A61 | A62 |
|-----------|-----------|---|---------|--------------|-------------|-----|-----|
| `_name1` | string | — | — | — | Nom zone | oui | oui |
| `_isHolidayModeActive1` | binary | — | — | — | Holiday | oui | oui |
| `_isInErrorState1` | binary | — | — | — | Erreur | oui | oui |
| `_isInWarningState1` | binary | — | — | — | Warning | oui | oui |
| `_isInInstallerState1` | binary | — | — | — | Installateur | oui | oui |
| `_isInEmergencyState1` | binary | — | — | — | Urgence | oui | oui |
| `_operationMode1` | string | oui | `_Select` | — | Mode (`heating`) | — | oui |
| `_onOffMode1` | binary | oui | `_ON` / `_OFF` | `ENERGY_STATE` | Marche / arrêt | oui | oui |
| `_setpointMode1` | string | — | — | — | Mode consigne | oui | oui |
| `_controlMode1` | string | — | — | — | Mode contrôle | oui | oui |
| `_outdoorTemperature1` | numeric | — | — | — | T° extérieure | oui | oui |
| `_roomTemperature1` | numeric | — | — | — | T° pièce | — | oui |
| `_leavingWaterTemperature1` | numeric | — | — | — | T° eau départ | — | oui |
| `_leavingWaterOffset1` | numeric | — | — | — | Offset eau (mesure) | — | oui |
| `_temperatureControl1` | numeric | oui | `_Slider` | — | Consigne pièce | — | oui |
| `_temperatureControlWaterOffset1` | numeric | oui | `_Slider` | — | Consigne offset eau | — | oui |
| `_targetTemperature1` | numeric | oui | `_Slider` | — | Température cible | — | oui |

### Zone 2 (ECS) — commun A61 / A62

| logicalId | Sous-type | W | Actions | generic_type | Description | Notes |
|-----------|-----------|---|---------|--------------|-------------|-------|
| `_name2` | string | — | — | — | Nom ECS | RO |
| `_errorCode2` | string | — | — | — | Code erreur | RO |
| `_isHolidayModeActive2` … `_isInEmergencyState2` | binary | — | — | — | Statuts zone | `zoneStatusPack` |
| `_onOffMode2` | binary | oui | `_ON` / `_OFF` | `ENERGY_STATE` | Marche / arrêt ECS | |
| `_operationMode2` | string | — | — | — | Mode opération | **RO** (pas settable) |
| `_powerfulMode` | binary | oui | `_ON` / `_OFF` | `ENERGY_STATE` | Boost | **sans** suffixe `2` |
| `_isPowerfulModeActive2` | binary | — | — | — | Boost actif | RO |
| `_heatupMode2` | string | — | — | — | Mode montée T° | RO |
| `_tankTemperature2` | numeric | — | — | — | Température ballon | °C |
| `_temperatureControl` | numeric | — | — | — | Consigne ECS (mesure path) | **RO** (pas `fixedHeatingPath`) |
| `_setpointMode2` | string | — | — | — | Mode consigne | RO |
| `_heating/coolingConsumption{D,W,M}2` | numeric | — | — | — | Consommations | kWh |

### Gateway / aux DualZone

| logicalId | Sous-type | W | Description | Notes |
|-----------|-----------|---|-------------|-------|
| `_gatewayFirmwareUpdateSupported` | binary | — | MAJ firmware supportée | MP `"0"` |
| `_gatewayErrorCode` | string | — | Code erreur gateway | |
| `_aux3ModelInfo` / `_aux3SoftwareVersion` | string | — | Unité 3 | si MP `"3"` présent |
| `_aux4…` / `_aux5…` | string | — | Unités 4 / 5 | si MP présents |

---

## 6. Packs conditionnels

Ajoutés seulement si le management point existe sur le device cloud (sauf gateway diagnostics toujours ajouté sur Extended / A78).

### 6.1 Gateway diagnostics

Utilisé par Extended mono-zone et A78.

| logicalId | Sous-type | W | Actions | Description |
|-----------|-----------|---|---------|-------------|
| `_gatewayDaylightSaving` | binary | oui | `_ON` / `_OFF` | Heure d’été |
| `_gatewayLedEnabled` | binary | oui | `_ON` / `_OFF` | LED gateway |
| `_gatewayRegionCode` | string | — | — | Code région |
| `_gatewayFirmwareUpdateSupported` | binary | — | — | MAJ firmware supportée |
| `_gatewayIsInErrorState` | binary | — | — | Gateway en erreur |
| `_gatewayErrorCode` | string | — | — | Code erreur gateway |
| `_gatewayName` | string | — | — | Nom gateway |

### 6.2 Unité intérieure / extérieure

| logicalId | Sous-type | W | Actions | Description |
|-----------|-----------|---|---------|-------------|
| `_indoorUnitName` | string | — | — | Nom UI |
| `_indoorUnitModelInfo` | string | — | — | Modèle UI |
| `_indoorUnitSerialNumber` | string | — | — | N° série UI |
| `_indoorUnitEepromVersion` | string | — | — | Version EEPROM |
| `_indoorUnitDryKeepSetting` | binary | oui | `_ON` / `_OFF` | Dry keep |
| `_indoorUnitIsInThermoOnState` | binary | — | — | Thermo ON |
| `_indoorUnitFrontPanelSetting` | string | oui | `_Select` | Panneau avant |
| `_indoorUnitInstallationPosition` | string | — | — | Position installation |
| `_outdoorUnitName` | string | — | — | Nom UE |
| `_outdoorUnitModelInfo` | string | — | — | Modèle UE |
| `_outdoorUnitSerialNumber` | string | — | — | N° série UE |
| `_outdoorUnitSoftwareVersion` | string | — | — | Soft UE |
| `_outdoorUnitErrorCode` | string | — | — | Code erreur UE |
| `_outdoorUnitIsInErrorState` | binary | — | — | Erreur UE |
| `_outdoorUnitIsInWarningState` | binary | — | — | Warning UE |
| `_outdoorUnitIsInCautionState` | binary | — | — | Caution UE |
| `_outdoorUnitIsInDefrostState` | binary | — | — | Dégivrage |

### 6.3 Hydro + User Interface (A78)

Préfixe `_aux` + suffixe dérivé du MP (`indoorUnitHydro` → `indoorUnitHydro`, `userInterface` → `userInterface`).

| logicalId (exemples) | Sous-type | W | Description |
|----------------------|-----------|---|-------------|
| `_auxindoorUnitHydroModelInfo` | string | — | Modèle hydro |
| `_auxindoorUnitHydroSoftwareVersion` | string | — | Soft hydro |
| `_auxindoorUnitHydroName` | string | — | Nom hydro |
| `_auxindoorUnitHydroEepromVersion` | string | — | EEPROM |
| `_auxindoorUnitHydroDemandOperationMode` | string | — | Demande : `noDemand`, `heating`, `cooling`, `dhw`, `heatingDHW`, `coolingDHW` |
| `_auxindoorUnitHydroEmergencyMode` | binary | — | Mode urgence hydro |
| `_powerInput{HeatingHeatPump,HeatingBackup,CoolingHeatPump}Avg4mHydro` | numeric | — | Puissance hydro chauffage PAC / appoint / froid PAC (moy. 4 min, W) |
| `_auxuserInterfaceModelInfo` … `_auxuserInterfaceMiconId` | string/numeric | — | Infos interface utilisateur (dateTime, firmware, miconId…) |

### 6.4 Consommation (`consumptionPack`)

Pattern : `_heatingConsumption{D|W|M}{suffix}` et `_coolingConsumption{D|W|M}{suffix}` — numeric RO, unité `kWh`.

---

## 7. Pont SystemBridge

Équipement Jeedom unique `logicalId` = `960adb71-4632-4f53-bf47-8ffa5abd7581` (Daikin2MQTT Bridge).  
Classe : [`SystemBridge.ts`](../src/modules/gateway/SystemBridge.ts).

| logicalId | Sous-type | W | Actions | Description |
|-----------|-----------|---|---------|-------------|
| `_rateLimitMinute` | numeric | — | — | Limite req/min |
| `_rateRemainingMinute` | numeric | — | — | Restant req/min |
| `_rateLimitDay` | numeric | — | — | Limite req/jour |
| `_rateRemainingDay` | numeric | — | — | Restant req/jour |
| `_modulesCount` | numeric | — | — | Nombre de modules |
| `_modulesList` | string | — | — | Liste JSON des modules |
| `_unsupportedModulesCount` | numeric | — | — | Modules non supportés |
| `_unsupportedModulesList` | string | — | — | Liste non supportés |
| `_refreshAllDevices` | binary | oui | `_ON` / `_OFF` | Rafraîchir tous les devices cloud |
| `_authorizationUrl` | string | — | — | URL OAuth |
| `_authorizationRequest` | binary | — | — | Demande d’auth en cours |
| `_authorizationTimeout` | binary | — | — | Timeout auth |
| `_apiBudgetStatus` | string | — | — | Statut budget API (`ok`, …) |
| `_nextPollingAt` | numeric | — | — | Prochain poll (ms) |
| `_skippedRefreshCount` | numeric | — | — | Refreshs sautés |
| `_authMode` | string | — | — | Mode auth |
| `_webSocketConnected` | binary | — | — | WebSocket connecté |
| `_dailyQuotaLimit` | numeric | — | — | Quota journalier |

Aucun `generic_type` n’est défini sur le pont.

---

## 8. Support / diagnostics + DynamicGateway

### Commandes support (conditionnelles)

Publiées seulement si `needsSupportReporting` (`supportStatus !== 'full'` ou `configCoverage === 'incomplete'`).  
Côté Jeedom : forcées **invisibles** ; purgées si absentes du prochain discovery.

| logicalId | Sous-type | W | Description |
|-----------|-----------|---|-------------|
| `_supportStatus` | string | — | `full` / `partial` / `unsupported` |
| `_configCoverage` | string | — | `complete` / `incomplete` |
| `_configCoverageDetail` | string | — | Détail couverture |
| `_supportMessage` | string | — | Message utilisateur |
| `_debugReport` | string | — | Rapport debug (tronqué) |
| `_unmappedDatapoints` | string | — | Datapoints non mappés (résumé) |
| `_unmappedDatapointsDetail` | string | — | Détail non mappés |
| `_settableMismatches` | string | — | Écarts settable API vs MQTT |
| `_settableMismatchesDetail` | string | — | Détail mismatches |
| `_apiDatapointsDetail` | string | — | Inventaire feuilles API |
| `_unitModels` | string | — | Modèles des unités |
| `_managementPointsList` | string | — | Liste des MP |
| `_githubIssueUrl` | string | — | Lien création issue GitHub |

### Métadonnées `_device` (pas des cmd)

`ipAddress`, `macAddress`, `wifiConnectionSSID`, `modelInfo`, `accessMode`, `controlPath`, etc. vivent dans l’objet `_device` — **pas** de commandes Jeedom séparées.

### `iconId` (plus de commandes Jeedom)

Depuis le fix couverture API (`61120ed`) : toutes les leaves Onecta `iconId` (gateway, climateControl, zones Main/Tank, indoor/outdoor/hydro/UI) sont **audit-only** via `EXTRA_DEVICE_DATAPOINTS` + `SETTABLE_MISMATCH_EXCEPTIONS`.  
Plus de publication MQTT ni de CMD Jeedom (`_iconId`, `_iconIdMain`, `_iconIdTank`, `_gatewayIconId`, `_outdoorUnitIconId`, `_aux*IconId` retirés). Voir aussi [`mapping-datapoints.md`](mapping-datapoints.md).

### DynamicGateway

Modèle non résolu → clés dynamiques `_{mp}_{dp}_{pathSegment}`. Hors catalogue fixe.  
Commandes spéciales possibles : `_triggerFirmwareUpdate`, `_setPresetAway`, `_{zone}_scheduleEnabled` (voir [mqtt-contract.md](workflows/mqtt-contract.md)).

---

## Annexe — lacunes `generic_type`

État actuel : seuls les binary « énergie / modes » listés ci-dessus portent `ENERGY_STATE` ; les actions binary reçoivent `ENERGY_ON` / `ENERGY_OFF`. **Tout le reste n’a pas de `generic_type`.**

### Candidats recommandés (passe suivante — non appliqués)

| Famille de cmd | Exemples logicalId | Candidat Jeedom typique | Rôle |
|----------------|--------------------|-------------------------|------|
| Consigne T° | `_temperatureControl`, `…Main`, `…1`, `_domesticHotWaterTemperatureTank`, `_targetTemperature1` | `THERMOSTAT_SETPOINT` (info) + action slider associée | Scénarios thermostat |
| T° ambiante | `_roomTemperature*` | `THERMOSTAT_TEMPERATURE` | Mesure pièce |
| T° extérieure | `_outdoorTemperature*` | `TEMPERATURE` | Capteur |
| Humidité | `_roomHumidity` | `HUMIDITY` | Capteur |
| Mode clim | `_operationMode*` | `THERMOSTAT_MODE` (info) + select | Mode HVAC |
| Ventilo mode | `_fanCurrentMode` | `FAN_MODE` / `MODE_VALUE` | Ventilation |
| Ventilo vitesse | `_fanFixed` | — (slider custom) | Vitesse |
| Consommation | `_heatingConsumption*`, `_coolingConsumption*` | `POWER` / `CONSUMPTION` selon usage Jeedom | Historique conso |
| États alarme | `_isInErrorState*`, `_isInWarningState*` | `ALARM` / `SIREN_STATE` | Alertes |
| Marche / arrêt | `_onOffMode*` | déjà `ENERGY_STATE` / ON / OFF — à valider vs `THERMOSTAT_STATE` | Cohérence type générique |
| Modes binary secondaires | `_econoMode`, `_streamerMode`, `_powerfulMode*` | souvent mieux en `MODE` / sans type — `ENERGY_*` est discutable | Revoir sémantique |
| Pont SystemBridge | `_refreshAllDevices`, quotas | `GENERIC_ACTION` / aucun | Éviter pollution génériques |
| Support diagnostics | `_supportStatus`, … | aucun | Rester invisibles |

### Points d’attention pour la passe `generic_type`

1. Les ON/OFF de **tous** les binary settable reçoivent déjà `ENERGY_ON`/`ENERGY_OFF` dans `jeedom.ts` — y compris LED gateway, lock, dry keep, refresh. À corriger ou spécialiser avant d’étendre les types.
2. Les sliders / selects **n’ont actuellement aucun** `generic_type` action.
3. Les suffixes de zone (`Main`, `Tank`, `1`, `2`) doivent recevoir le **même** generic_type que leur équivalent mono-zone pour que les équipements génériques Jeedom restent cohérents.
4. Ne pas casser le contrat MQTT : seuls les champs `generic_type` du discovery changent ; les `logicalID` restent stables.

### Fichiers à toucher pour une future application

- Définitions : `catalog.ts`, `*Gateway.ts`, `SystemBridge.ts`
- Génération actions : `converter/jeedom.ts` (ON/OFF / Slider / Select)
- Aucun changement **daikinRCCloud** requis (auto-discovery)

---

## Références

| Document / fichier | Rôle |
|--------------------|------|
| [mqtt-contract.md](workflows/mqtt-contract.md) | Contrat MQTT stable |
| [mapping-datapoints.md](mapping-datapoints.md) | Ajout de datapoints |
| `src/modules/gateway/characteristics/catalog.ts` | Packs réutilisables |
| `src/modules/converter/jeedom.ts` | Génération CMD info/action |
| `src/modules/gateway/supportMetadata.ts` | Cmd support |
