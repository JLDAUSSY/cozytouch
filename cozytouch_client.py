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

    async def login(self, email: str, password: str) -> bool:
        """Authentifie l'utilisateur auprès du serveur Overkiz / Cozytouch."""
        session = await self._get_session()
        login_url = f"{self.base_url}/login"
        payload = {"userId": email, "userPassword": password}

        try:
            response = await session.post(login_url, data=payload)
            if response.status_code == 200:
                self.is_authenticated = True
                self.user_id = email
                logger.info(f"Connexion réussie à Cozytouch pour {email}")
                return True
            else:
                logger.warning(
                    f"Échec de connexion Cozytouch ({response.status_code}): {response.text}"
                )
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
        heating_devices = []

        for d in raw_devices:
            ui_class = d.get("uiClass", "")
            widget = d.get("widget", "")
            label = d.get("label", "Radiateur sans nom")
            device_url = d.get("deviceURL", "")

            # Extraction des états (températures, modes, etc.)
            states_dict = {}
            for state in d.get("states", []):
                states_dict[state.get("name")] = state.get("value")

            # Est-ce un radiateur ou thermostat ?
            is_heating = (
                ui_class in ["HeatingSystem", "Thermostat", "Climate", "WaterHeatingSystem"]
                or "Heater" in widget
                or "Heating" in widget
                or "Thermostat" in widget
                or "core:TemperatureState" in states_dict
                or "core:RoomTemperatureState" in states_dict
                or "io:TargetHeatingLevelState" in states_dict
            )

            if is_heating:
                # Récupération de la température ambiante mesurée
                current_temp = (
                    states_dict.get("core:TemperatureState")
                    or states_dict.get("core:RoomTemperatureState")
                    or states_dict.get("core:WaterTemperatureState")
                )

                # Mode actuel (confort, eco, frostprotection, off...)
                heating_mode = (
                    states_dict.get("io:TargetHeatingLevelState")
                    or states_dict.get("core:HeatingLevelState")
                    or states_dict.get("core:OperatingModeState")
                    or "inconnu"
                )

                target_temp = states_dict.get("core:TargetTemperatureState")

                heating_devices.append({
                    "deviceURL": device_url,
                    "label": label,
                    "uiClass": ui_class,
                    "widget": widget,
                    "currentTemperature": current_temp,
                    "targetTemperature": target_temp,
                    "heatingMode": heating_mode,
                    "availableCommands": [cmd.get("commandName") for cmd in d.get("definition", {}).get("commands", [])],
                    "allStates": states_dict,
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
            response = await session.post(exec_url, json=payload)
            if response.status_code in [200, 201]:
                logger.info(f"Ordre '{mode}' envoyé avec succès au radiateur {device_url}")
                return True
            
            # Repli pour les radiateurs utilisant setOperatingMode pour l'extinction
            if mode == "off":
                fallback_payload = {
                    "label": "Cozytouch-PWA Off Fallback",
                    "actions": [
                        {
                            "deviceURL": device_url,
                            "commands": [
                                {
                                    "name": "setOperatingMode",
                                    "parameters": ["off"],
                                }
                            ],
                        }
                    ],
                }
                res_fb = await session.post(exec_url, json=fallback_payload)
                if res_fb.status_code in [200, 201]:
                    logger.info(f"Extinction 'off' réussie via setOperatingMode pour {device_url}")
                    return True

            logger.error(f"Erreur d'envoi commande ({response.status_code}): {response.text}")
            return False
        except Exception as e:
            logger.error(f"Exception lors de l'envoi de la commande à {device_url}: {e}")
            return False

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
