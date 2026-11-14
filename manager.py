"""
Gestionnaire d'état, de persistance et de planification automatique.
"""

import json
import os
import asyncio
from datetime import datetime, timedelta
from typing import Dict, Any, List, Optional
import logging
from cozytouch_client import CozytouchClient

logger = logging.getLogger("cozytouch_manager")

DATA_DIR = os.path.join(os.path.dirname(__file__), "data")
CONFIG_FILE = os.path.join(DATA_DIR, "config.json")
LOGS_FILE = os.path.join(DATA_DIR, "logs.json")


def ensure_data_dir():
    os.makedirs(DATA_DIR, exist_ok=True)


DEFAULT_CONFIG: Dict[str, Any] = {
    "email": "",
    "password": "",
    "selected_device_urls": [],
    "temp_threshold": 4.0,           # Déclenchement si < 4°C
    "duration_hours": 2.0,            # Durée de fonctionnement nocturne (m heures)
    "check_interval_days": 2,         # Vérification tous les n jours
    "check_hour": 18,                 # Heure du relevé (ex: 18h avant la nuit)
    "night_start_hour": 3,            # Heure d'allumage la nuit (03:00)
    "heating_mode_on": "comfort",     # Mode lors de la chauffe
    "heating_mode_off": "off",        # Extinction complète à la fin des m heures
    "enabled": True,                  # Automatisation activée
    "last_check": None,
    "pending_heaters": [],            # Liste des radiateurs à allumer la nuit suivante
    "active_heating": None,           # Session de chauffe en cours
}


class AutomationManager:
    def __init__(self):
        ensure_data_dir()
        self.config: Dict[str, Any] = self.load_config()
        self.client = CozytouchClient()
        self.devices_cache: List[Dict[str, Any]] = []

    def load_config(self) -> Dict[str, Any]:
        if os.path.exists(CONFIG_FILE):
            try:
                with open(CONFIG_FILE, "r", encoding="utf-8") as f:
                    saved = json.load(f)
                    cfg = {**DEFAULT_CONFIG, **saved}
                    return cfg
            except Exception as e:
                logger.error(f"Erreur chargement config: {e}")
        return DEFAULT_CONFIG.copy()

    def save_config(self, new_config: Optional[Dict[str, Any]] = None):
        if new_config:
            self.config.update(new_config)
        with open(CONFIG_FILE, "w", encoding="utf-8") as f:
            json.dump(self.config, f, indent=2, ensure_ascii=False)

    def log(self, level: str, message: str):
        entry = {
            "timestamp": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "level": level,
            "message": message,
        }
        logs = self.get_logs()
        logs.insert(0, entry)
        # Garde les 200 derniers logs
        logs = logs[:200]
        with open(LOGS_FILE, "w", encoding="utf-8") as f:
            json.dump(logs, f, indent=2, ensure_ascii=False)
        logger.info(f"[{level}] {message}")

    def get_logs(self) -> List[Dict[str, Any]]:
        if os.path.exists(LOGS_FILE):
            try:
                with open(LOGS_FILE, "r", encoding="utf-8") as f:
                    return json.load(f)
            except Exception:
                return []
        return []

    async def fetch_devices(self) -> List[Dict[str, Any]]:
        email = self.config.get("email")
        password = self.config.get("password")
        if not email or not password:
            return []
        try:
            devices = await self.client.get_devices(email, password)
            self.devices_cache = devices
            return devices
        except Exception as e:
            self.log("ERROR", f"Échec de récupération des appareils: {e}")
            raise

    async def run_check_cycle(self, manual: bool = False):
        """Vérifie la température de tous les radiateurs sélectionnés."""
        self.log("INFO", f"🔍 Début de la vérification des températures ({'Manuelle' if manual else 'Automatique'})...")
        try:
            devices = await self.fetch_devices()
        except Exception as e:
            self.log("ERROR", f"Impossible de joindre Cozytouch: {e}")
            return

        selected_urls = set(self.config.get("selected_device_urls", []))
        if not selected_urls:
            self.log("WARNING", "Aucun radiateur n'est sélectionné dans la configuration.")
            return

        threshold = float(self.config.get("temp_threshold", 4.0))
        pending_list = []

        for d in devices:
            url = d.get("deviceURL")
            if url in selected_urls:
                label = d.get("label", url)
                temp = d.get("currentTemperature")

                if temp is None:
                    self.log("WARNING", f"Radiateur '{label}' : Aucune température relevée actuellement.")
                    continue

                temp = float(temp)
                self.log("INFO", f"Radiateur '{label}' : Température mesurée = {temp}°C (Seuil = {threshold}°C)")

                if temp < threshold:
                    self.log(
                        "ALERT",
                        f"⚠️ ALERTE : '{label}' est à {temp}°C (< {threshold}°C) ! Allumage programmé pour la nuit suivante."
                    )
                    pending_list.append({
                        "deviceURL": url,
                        "label": label,
                        "temperature": temp,
                        "detected_at": datetime.now().isoformat()
                    })

        self.config["pending_heaters"] = pending_list
        self.config["last_check"] = datetime.now().isoformat()
        self.save_config()

        if pending_list:
            self.log(
                "INFO",
                f"✅ Bilan vérification : {len(pending_list)} radiateur(s) sous le seuil, en attente du déclenchement nocturne à {self.config.get('night_start_hour')}h00."
            )
        else:
            self.log("INFO", "✅ Bilan vérification : Tous les radiateurs sélectionnés sont à une température normale.")

    async def check_and_execute_night_heating(self):
        """Vérifie s'il faut lancer la chauffe nocturne."""
        now = datetime.now()
        night_hour = int(self.config.get("night_start_hour", 3))
        pending = self.config.get("pending_heaters", [])
        active = self.config.get("active_heating")

        # Déclenchement si l'heure correspond et qu'il y a des radiateurs en attente
        if now.hour == night_hour and pending and not active:
            duration = float(self.config.get("duration_hours", 2.0))
            mode_on = self.config.get("heating_mode_on", "comfort")
            stop_time = now + timedelta(hours=duration)

            self.log("ALERT", f"🔥 DÉCLENCHEMENT NOCTURNE : Allumage de {len(pending)} radiateur(s) pendant {duration}h (Mode: {mode_on})")

            activated_urls = []
            for item in pending:
                url = item["deviceURL"]
                label = item.get("label", url)
                ok = await self.client.set_heating_mode(url, mode_on)
                if ok:
                    activated_urls.append(url)
                    self.log("INFO", f"🔥 '{label}' allumé en mode '{mode_on}'.")
                else:
                    self.log("ERROR", f"❌ Échec de commande d'allumage pour '{label}'.")

            if activated_urls:
                self.config["active_heating"] = {
                    "deviceURLs": activated_urls,
                    "started_at": now.isoformat(),
                    "stop_at": stop_time.isoformat(),
                    "duration_hours": duration
                }
                # Vide la liste d'attente
                self.config["pending_heaters"] = []
                self.save_config()

    async def check_and_stop_active_heating(self):
        """Vérifie si la session de chauffe est terminée pour couper les radiateurs."""
        active = self.config.get("active_heating")
        if not active:
            return

        now = datetime.now()
        stop_at = datetime.fromisoformat(active["stop_at"])

        if now >= stop_at:
            mode_off = self.config.get("heating_mode_off", "frostprotection")
            urls = active.get("deviceURLs", [])
            duration = active.get("duration_hours", 2.0)

            self.log("INFO", f"🛑 FIN DE LA PÉRIODE DE CHAUFFE ({duration}h écoulées). Extinction / Passage en mode '{mode_off}'...")

            for url in urls:
                ok = await self.client.set_heating_mode(url, mode_off)
                if ok:
                    self.log("INFO", f"🛑 Radiateur {url} remis en mode '{mode_off}'.")
                else:
                    self.log("ERROR", f"❌ Échec remise en veille pour {url} !")

            self.config["active_heating"] = None
            self.save_config()

    async def manual_heat_test(self, duration_minutes: int = 5):
        """Permet de tester immédiatement l'allumage puis l'extinction sécurisée."""
        selected_urls = self.config.get("selected_device_urls", [])
        if not selected_urls:
            raise ValueError("Aucun radiateur sélectionné.")

        mode_on = self.config.get("heating_mode_on", "comfort")
        self.log("INFO", f"🧪 TEST MANUEL : Allumage de {len(selected_urls)} radiateur(s) pour {duration_minutes} min...")

        for url in selected_urls:
            await self.client.set_heating_mode(url, mode_on)

        now = datetime.now()
        self.config["active_heating"] = {
            "deviceURLs": selected_urls,
            "started_at": now.isoformat(),
            "stop_at": (now + timedelta(minutes=duration_minutes)).isoformat(),
            "duration_hours": duration_minutes / 60.0,
            "is_test": True
        }
        self.save_config()

    async def force_stop_all(self):
        """Force l'extinction immédiate de tous les radiateurs suivis."""
        selected_urls = self.config.get("selected_device_urls", [])
        mode_off = self.config.get("heating_mode_off", "frostprotection")
        self.log("WARNING", f"🛑 ARRÊT FORCÉ MANUEL : Remise de tous les radiateurs en mode '{mode_off}'")

        for url in selected_urls:
            await self.client.set_heating_mode(url, mode_off)

        self.config["active_heating"] = None
        self.config["pending_heaters"] = []
        self.save_config()


manager = AutomationManager()
