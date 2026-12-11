"""
Client asynchrone pour l'API Overkiz / Atlantic Cozytouch.
Gère l'authentification, la découverte des radiateurs, la lecture des températures
et l'exécution des ordres de chauffe.
"""

from typing import Any, Dict, List, Optional
import httpx
import logging

logger = logging.getLogger("cozytouch_client")

# Serveur par défaut utilisé par les passerelles et l'application Atlantic Cozytouch
DEFAULT_OVERKIZ_SERVER = "https://ha110-1.overkiz.com/enduser-mobile-web/enduserAPI"
ATLANTIC_TOKEN_URL = "https://apis.groupe-atlantic.com/token"
ATLANTIC_JWT_URLS = [
    "https://apis.groupe-atlantic.com/magellan/accounts/jwt",
    "https://apis.groupe-atlantic.com/gacoma/gacomawcfservice/accounts/jwt",
]
ATLANTIC_BASIC_AUTH = "Basic Q3RfMUpWeVRtSUxYOEllZkE3YVVOQmpGblpVYToyRWNORHpfZHkzNDJVSnFvMlo3cFNKTnZVdjBh"


class CozytouchClient:
    def __init__(self, base_url: str = DEFAULT_OVERKIZ_SERVER):
        self.base_url = base_url.rstrip("/")
        self.session: Optional[httpx.AsyncClient] = None
        self.is_authenticated = False
        self.user_id = ""

    async def _get_session(self) -> httpx.AsyncClient:
        if self.session is None or self.session.is_closed:
            self.session = httpx.AsyncClient(
                headers={
                    "User-Agent": "Cozytouch-PWA/1.0 (HomeAutomation; +https://github.com)",
                    "Accept": "application/json",
                },
                timeout=20.0,
                follow_redirects=True,
            )
        return self.session

    async def close(self):
        if self.session and not self.session.is_closed:
            await self.session.aclose()
            self.session = None
            self.is_authenticated = False

    async def _login_atlantic_oauth(self, session: httpx.AsyncClient, email: str, password: str) -> Optional[str]:
        """Authentification OAuth2 Groupe Atlantic -> récupération du JWT Overkiz."""
        token_resp = await session.post(
            ATLANTIC_TOKEN_URL,
            headers={
                "Authorization": ATLANTIC_BASIC_AUTH,
                "Content-Type": "application/x-www-form-urlencoded",
            },
            data={
                "grant_type": "password",
                "username": email,
                "password": password,
            },
        )
        if token_resp.status_code != 200:
            logger.warning(f"Atlantic /token ({token_resp.status_code}): {token_resp.text}")
            return None

        access_token = token_resp.json().get("access_token")
        if not access_token:
            return None

        for jwt_url in ATLANTIC_JWT_URLS:
            jwt_resp = await session.get(
                jwt_url,
                headers={"Authorization": f"Bearer {access_token}"},
            )
            if jwt_resp.status_code == 200:
                jwt_token = jwt_resp.text.strip().strip('"')
                if jwt_token:
                    return jwt_token
            else:
                logger.warning(f"Atlantic JWT {jwt_url} ({jwt_resp.status_code}): {jwt_resp.text}")

        return None

    async def login(self, email: str, password: str) -> bool:
        """
        Authentifie l'utilisateur auprès de Cozytouch :
        1) Flux OAuth2 Groupe Atlantic -> JWT -> Overkiz /login
        2) Repli sur l'authentification directe Overkiz (anciens comptes)
        """
        session = await self._get_session()
        login_url = f"{self.base_url}/login"

        try:
            # 1. Flux moderne Groupe Atlantic (OAuth2 + JWT)
            jwt_token = await self._login_atlantic_oauth(session, email, password)
            if jwt_token:
                resp_jwt = await session.post(login_url, data={"jwt": jwt_token})
                if resp_jwt.status_code == 200:
                    self.is_authenticated = True
                    self.user_id = email
                    logger.info(f"Connexion réussie à Cozytouch (OAuth Atlantic) pour {email}")
                    return True
                logger.warning(f"Échec Overkiz /login avec JWT ({resp_jwt.status_code}): {resp_jwt.text}")

            # 2. Repli : authentification directe Overkiz
            response = await session.post(login_url, data={"userId": email, "userPassword": password})
            if response.status_code == 200:
                self.is_authenticated = True
                self.user_id = email
                logger.info(f"Connexion réussie à Cozytouch (Overkiz direct) pour {email}")
                return True

            logger.warning(f"Échec de connexion Cozytouch ({response.status_code}): {response.text}")
            self.is_authenticated = False
            return False
        except Exception as e:
            logger.error(f"Erreur réseau lors du login Cozytouch: {e}")
            self.is_authenticated = False
            raise

    async def get_devices(self, email: Optional[str] = None, password: Optional[str] = None) -> List[Dict[str, Any]]:
        """Récupère la configuration et extrait tous les radiateurs/systèmes de chauffage."""
        if not self.is_authenticated:
            if email and password:
                ok = await self.login(email, password)
                if not ok:
                    raise ValueError("Identifiants Cozytouch incorrects.")
            else:
                raise ValueError("Client non authentifié et aucun identifiant fourni.")

        session = await self._get_session()
        setup_url = f"{self.base_url}/setup"
        response = await session.get(setup_url)

        if response.status_code == 401:
            # Reconnexion si session expirée
            if email and password:
                await self.login(email, password)
                response = await session.get(setup_url)
            else:
                raise ValueError("Session expirée, reconnexion requise.")

        if response.status_code != 200:
            raise RuntimeError(f"Erreur récupération /setup ({response.status_code}): {response.text}")

        data = response.json()
        raw_devices = data.get("devices", [])

        # Construction du mapping placeOID -> nom de la pièce depuis rootPlace
        places_map: Dict[str, str] = {}

        def _collect_places(place: Optional[Dict[str, Any]], is_root: bool = False):
            if not place:
                return
            oid = place.get("oid")
            p_label = place.get("label", "").strip()
            if oid and p_label and not is_root:
                places_map[oid] = p_label
            for sub in place.get("subPlaces", []) or []:
                _collect_places(sub, is_root=False)

        _collect_places(data.get("rootPlace"), is_root=True)

        # Regroupement des sous-appareils (#1 radiateur + #2 sonde) par radiateur physique
        grouped: Dict[str, Dict[str, Any]] = {}

        for d in raw_devices:
            ui_class = d.get("uiClass", "")
            widget = d.get("widget", "")
            label = (d.get("label") or "").strip()
            device_url = d.get("deviceURL", "")
            place_oid = d.get("placeOID", "")

            states_dict = {
                s.get("name"): s.get("value")
                for s in d.get("states", [])
                if s.get("name")
            }
            attrs_dict = {
                a.get("name"): a.get("value")
                for a in d.get("attributes", [])
                if a.get("name")
            }
            commands = [
                cmd.get("commandName")
                for cmd in d.get("definition", {}).get("commands", [])
                if cmd.get("commandName")
            ]

            is_heating = (
                ui_class in ["HeatingSystem", "Thermostat", "Climate", "WaterHeatingSystem", "TemperatureSensor"]
                or "Heater" in widget
                or "Heating" in widget
                or "Thermostat" in widget
                or "Temperature" in widget
                or "core:TemperatureState" in states_dict
                or "core:RoomTemperatureState" in states_dict
                or "io:TargetHeatingLevelState" in states_dict
            )

            if not is_heating or not device_url:
                continue

            base_id = device_url.split("#")[0]
            if base_id not in grouped:
                grouped[base_id] = {
                    "actuator_url": None,
                    "fallback_url": device_url,
                    "room_name": None,
                    "custom_label": None,
                    "currentTemperature": None,
                    "targetTemperature": None,
                    "heatingMode": None,
                    "uiClass": ui_class,
                    "widget": widget,
                    "availableCommands": [],
                    "allStates": {},
                }

            entry = grouped[base_id]
            entry["allStates"].update(states_dict)

            # Nom de pièce via placeOID
            if place_oid and place_oid in places_map and not entry["room_name"]:
                entry["room_name"] = places_map[place_oid]

            # Nom personnalisé éventuel (on ignore les noms génériques Overkiz)
            is_generic = (
                not label
                or label.lower() in ("radiateur", "heater", "sensor", "temperature")
                or label.upper().startswith("IO (")
            )
            if not is_generic and not entry["custom_label"]:
                entry["custom_label"] = label
            elif attrs_dict.get("core:NameAttribute") and not entry["custom_label"]:
                entry["custom_label"] = str(attrs_dict["core:NameAttribute"])

            # Est-ce l'actionneur principal (#1) ?
            is_actuator = (
                "setHeatingLevel" in commands
                or "setOperatingMode" in commands
                or ui_class in ["HeatingSystem", "Thermostat", "Climate", "WaterHeatingSystem"]
            )
            if is_actuator:
                entry["actuator_url"] = device_url
                entry["uiClass"] = ui_class
                entry["widget"] = widget
                entry["availableCommands"] = commands

            # Température mesurée (souvent sur #2)
            temp = (
                states_dict.get("core:TemperatureState")
                or states_dict.get("core:RoomTemperatureState")
                or states_dict.get("core:WaterTemperatureState")
            )
            if temp is not None:
                entry["currentTemperature"] = temp

            # Mode de chauffe (souvent sur #1)
            mode = (
                states_dict.get("io:TargetHeatingLevelState")
                or states_dict.get("core:HeatingLevelState")
                or states_dict.get("core:OperatingModeState")
            )
            if mode is not None:
                entry["heatingMode"] = mode

            if states_dict.get("core:TargetTemperatureState") is not None:
                entry["targetTemperature"] = states_dict.get("core:TargetTemperatureState")

        heating_devices = []
        for base_id, entry in grouped.items():
            # On ignore les capteurs isolés sans aucun actionneur si besoin,
            # mais on garde si actuator_url existe (ou fallback_url)
            final_url = entry["actuator_url"] or entry["fallback_url"]
            room = entry["room_name"]
            custom = entry["custom_label"]

            if room and custom and room.lower() != custom.lower():
                final_label = f"{room} ({custom})"
            else:
                final_label = room or custom or f"Radiateur ({base_id.split('/')[-1]})"

            heating_devices.append({
                "deviceURL": final_url,
                "label": final_label,
                "roomName": room,
                "uiClass": entry["uiClass"],
                "widget": entry["widget"],
                "currentTemperature": entry["currentTemperature"],
                "targetTemperature": entry["targetTemperature"],
                "heatingMode": entry["heatingMode"] or "inconnu",
                "availableCommands": entry["availableCommands"],
                "allStates": entry["allStates"],
            })

        return heating_devices

    async def set_heating_mode(self, device_url: str, mode: str = "comfort") -> bool:
        """
        Envoie un ordre de changement de mode de chauffe (ex: 'comfort', 'eco', 'frostprotection', 'off').
        Si 'off' est demandé, éteint complètement le radiateur.
        """
        session = await self._get_session()
        exec_url = f"{self.base_url}/exec/apply"

        # Commande standard setHeatingLevel
        payload = {
            "label": f"Cozytouch-PWA {mode}",
            "actions": [
                {
                    "deviceURL": device_url,
                    "commands": [
                        {
                            "name": "setHeatingLevel",
                            "parameters": [mode],
                        }
                    ],
                }
            ],
        }

        try:
            if mode == "off":
                # Pour les modèles EQUATEUR 4 (sortie du mode basic) ET EMOTION 3 :
                # on envoie setOperatingMode("off") ET setHeatingLevel("off").
                ok_any = False
                for cmd_name in ("setOperatingMode", "setHeatingLevel"):
                    off_payload = {
                        "label": f"Cozytouch-PWA Off ({cmd_name})",
                        "actions": [
                            {
                                "deviceURL": device_url,
                                "commands": [{"name": cmd_name, "parameters": ["off"]}],
                            }
                        ],
                    }
                    r = await session.post(exec_url, json=off_payload)
                    if r.status_code in [200, 201]:
                        ok_any = True
                        logger.info(f"Extinction '{cmd_name}(off)' envoyée pour {device_url}")
                    else:
                        logger.warning(f"Extinction '{cmd_name}(off)' ({r.status_code}) pour {device_url}: {r.text}")
                return ok_any

            response = await session.post(exec_url, json=payload)
            if response.status_code in [200, 201]:
                logger.info(f"Ordre '{mode}' envoyé avec succès au radiateur {device_url}")
                return True

            logger.error(f"Erreur d'envoi commande ({response.status_code}): {response.text}")
            return False
        except Exception as e:
            logger.error(f"Exception lors de l'envoi de la commande à {device_url}: {e}")
            return False

    async def turn_on_basic(self, device_url: str, temperature: float = 7.0) -> bool:
        """
        Allume le radiateur en mode 'basic' avec une consigne de température (ex: 7.0°C).
        Repli automatique sur 'manual' si le modèle n'accepte pas 'basic'.
        """
        session = await self._get_session()
        exec_url = f"{self.base_url}/exec/apply"
        temp_val = float(temperature)

        for op_mode in ("basic", "manual"):
            payload = {
                "label": f"Cozytouch-PWA {op_mode} {temp_val}C",
                "actions": [
                    {
                        "deviceURL": device_url,
                        "commands": [
                            {"name": "setOperatingMode", "parameters": [op_mode]},
                            {"name": "setTargetTemperature", "parameters": [temp_val]},
                        ],
                    }
                ],
            }
            try:
                resp = await session.post(exec_url, json=payload)
                if resp.status_code in [200, 201]:
                    logger.info(f"Allumage '{op_mode}' à {temp_val}°C réussi pour {device_url}")
                    return True
                logger.warning(f"Échec '{op_mode}' ({resp.status_code}) pour {device_url}: {resp.text}")
            except Exception as e:
                logger.error(f"Exception turn_on_basic ({op_mode}) pour {device_url}: {e}")

        # Dernier repli : mode hors-gel si setOperatingMode refusé
        return await self.set_heating_mode(device_url, "frostprotection")

    async def set_target_temperature(self, device_url: str, temperature: float) -> bool:
        """Pour les radiateurs acceptant une consigne numérique en degrés."""
        session = await self._get_session()
        exec_url = f"{self.base_url}/exec/apply"

        payload = {
            "label": f"Cozytouch-PWA Consigne {temperature}C",
            "actions": [
                {
                    "deviceURL": device_url,
                    "commands": [
                        {
                            "name": "setTargetTemperature",
                            "parameters": [float(temperature)],
                        }
                    ],
                }
            ],
        }

        try:
            response = await session.post(exec_url, json=payload)
            return response.status_code in [200, 201]
        except Exception as e:
            logger.error(f"Exception consigne temp pour {device_url}: {e}")
            return False
