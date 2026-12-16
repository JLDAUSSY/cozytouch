"""
Gestionnaire d'état, de persistance (Supabase + repli local) et d'automatisation
Cozytouch + EDF Tempo + Notifications ntfy.sh (fuseau Europe/Paris).
"""

import json
import os
import asyncio
import unicodedata
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
from typing import Dict, Any, List, Optional
import logging

from cozytouch_client import CozytouchClient
from services import TempoService, NtfyService, SupabaseService

logger = logging.getLogger("cozytouch_manager")

PARIS_TZ = ZoneInfo("Europe/Paris")

DATA_DIR = os.path.join(os.path.dirname(__file__), "data")
STATE_FILE = os.path.join(DATA_DIR, "state.json")
LOGS_FILE = os.path.join(DATA_DIR, "logs.json")
TEMP_HISTORY_FILE = os.path.join(DATA_DIR, "temperature_history.json")

TARGET_RADIATOR_COLUMNS = {
    "1er ch a la mee": "ch_a_la_mee",
    "1er ch legende hirondelles": "ch_legende_hirondelles",
    "rdc ch verger": "rdc_ch_verger",
    "rdc cuisine": "rdc_cuisine",
}

DEFAULT_RADIATOR_LABELS = [
    "1er Ch à la mée",
    "1er Ch légende hirondelles",
    "RdC Ch verger",
    "RdC Cuisine",
]


def now_paris() -> datetime:
    return datetime.now(PARIS_TZ)


def normalize_name(name: str) -> str:
    nfkd = unicodedata.normalize("NFKD", name or "")
    ascii_str = "".join(c for c in nfkd if not unicodedata.combining(c))
    return " ".join(ascii_str.lower().strip().split())


def ensure_data_dir():
    os.makedirs(DATA_DIR, exist_ok=True)


DEFAULT_CONFIG: Dict[str, Any] = {
    "email": os.environ.get("COZYTOUCH_EMAIL", ""),
    "password": os.environ.get("COZYTOUCH_PASSWORD", ""),
    "selected_device_urls": [],
    "temp_threshold": 3.0,            # Déclenchement si <= 3°C
    "extreme_frost_threshold": 1.0,   # Alerte ntfy si <= 1°C en jour rouge (ou blanc exclu)
    "exclude_white_days": False,      # Si True, ne chauffe pas non plus les jours Tempo Blancs
    "check_interval_days": 1,         # Vérification tous les n jours (1 = tous les jours)
    "check_hour": 23,                 # Heure de relevé & début de chauffe (23h00)
    "night_end_hour": 6,              # Heure d'extinction le lendemain (06h00)
    "heating_mode_on": "basic",       # Mode lors de la chauffe (basic + consigne 7°C)
    "target_temp_on": 7.0,            # Température cible en mode basic (°C)
    "heating_mode_off": "off",        # Extinction complète
    "ntfy_topic": os.environ.get("NTFY_TOPIC", ""),
    "pwa_url": os.environ.get("PWA_URL", ""),
    "enabled": True,
    "last_check": None,
    "last_scheduled_check": None,
    "active_heating": None,
    "pending_stop_verification": None,
    "tempo_consecutive_failures": 0,
    "last_tempo_color": None,
    "active_profile": "antigel",      # "antigel" (absence) ou "planning" (présence)
    "planning": {
        "temps": {},                  # { deviceURL: { "eco": 16.0, "normal": 19.0 } }
        "schedule": {},               # { "0".."6": { deviceURL: { "0".."23": "eco"|"normal"|"off" } } }
        "last_applied_hour": None,
        "last_red_alert_date": None,
    },
}


class AutomationManager:
    def __init__(self):
        ensure_data_dir()
        self.config: Dict[str, Any] = DEFAULT_CONFIG.copy()
        self.client = CozytouchClient()
        self.supabase = SupabaseService()
        self.devices_cache: List[Dict[str, Any]] = []
        self._check_lock = asyncio.Lock()
        self._load_local_state()

    def _load_local_state(self):
        if os.path.exists(STATE_FILE):
            try:
                with open(STATE_FILE, "r", encoding="utf-8") as f:
                    saved = json.load(f)
                    self.config = {**DEFAULT_CONFIG, **saved}
            except Exception as e:
                logger.error(f"Erreur chargement state local: {e}")

        # Les variables d'environnement ont priorité si le champ est vide
        if not self.config.get("email") and os.environ.get("COZYTOUCH_EMAIL"):
            self.config["email"] = os.environ["COZYTOUCH_EMAIL"]
        if not self.config.get("password") and os.environ.get("COZYTOUCH_PASSWORD"):
            self.config["password"] = os.environ["COZYTOUCH_PASSWORD"]
        if not self.config.get("ntfy_topic") and os.environ.get("NTFY_TOPIC"):
            self.config["ntfy_topic"] = os.environ["NTFY_TOPIC"]
        if not self.config.get("pwa_url") and os.environ.get("PWA_URL"):
            self.config["pwa_url"] = os.environ["PWA_URL"]

    async def init_async(self):
        """Charge l'état depuis Supabase au démarrage et vérifie les sécurités."""
        if self.supabase.enabled:
            remote_state = await self.supabase.load_state()
            if remote_state:
                # Préserver les env vars si absentes de Supabase
                merged = {**DEFAULT_CONFIG, **remote_state}
                if os.environ.get("COZYTOUCH_EMAIL") and not merged.get("email"):
                    merged["email"] = os.environ["COZYTOUCH_EMAIL"]
                if os.environ.get("COZYTOUCH_PASSWORD") and not merged.get("password"):
                    merged["password"] = os.environ["COZYTOUCH_PASSWORD"]
                if os.environ.get("NTFY_TOPIC") and not merged.get("ntfy_topic"):
                    merged["ntfy_topic"] = os.environ["NTFY_TOPIC"]
                if os.environ.get("PWA_URL") and not merged.get("pwa_url"):
                    merged["pwa_url"] = os.environ["PWA_URL"]
                self.config = merged
                self._save_local_state()
                logger.info("État chargé depuis Supabase.")
            else:
                await self.supabase.save_state(self.config)
                logger.info("État initial sauvegardé dans Supabase.")

        # Sécurité au démarrage : si une chauffe était en cours et que l'heure de fin est dépassée
        await self.check_and_stop_active_heating()

    def _save_local_state(self):
        with open(STATE_FILE, "w", encoding="utf-8") as f:
            json.dump(self.config, f, indent=2, ensure_ascii=False)

    async def save_config(self, new_config: Optional[Dict[str, Any]] = None):
        if new_config:
            self.config.update(new_config)
        self._save_local_state()
        if self.supabase.enabled:
            await self.supabase.save_state(self.config)

    def log(self, level: str, message: str):
        entry = {
            "timestamp": now_paris().strftime("%Y-%m-%d %H:%M:%S"),
            "level": level,
            "message": message,
        }
        logs = self.get_logs()
        logs.insert(0, entry)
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

    async def get_temperature_history(self, limit: int = 100) -> List[Dict[str, Any]]:
        if self.supabase.enabled:
            rows = await self.supabase.get_temperature_rows(limit=limit)
            if rows is not None:
                return rows
        if os.path.exists(TEMP_HISTORY_FILE):
            try:
                with open(TEMP_HISTORY_FILE, "r", encoding="utf-8") as f:
                    return json.load(f)[:limit]
            except Exception:
                return []
        return []

    async def _save_temperature_row(self, row: Dict[str, Any]):
        # Repli local
        history = []
        if os.path.exists(TEMP_HISTORY_FILE):
            try:
                with open(TEMP_HISTORY_FILE, "r", encoding="utf-8") as f:
                    history = json.load(f)
            except Exception:
                history = []
        history.insert(0, row)
        history = history[:500]
        with open(TEMP_HISTORY_FILE, "w", encoding="utf-8") as f:
            json.dump(history, f, indent=2, ensure_ascii=False)

        # Supabase
        if self.supabase.enabled:
            await self.supabase.insert_temperature_row(row)

    async def delete_temperature_row(self, row_id: str) -> bool:
        # Suppression locale
        if os.path.exists(TEMP_HISTORY_FILE):
            try:
                with open(TEMP_HISTORY_FILE, "r", encoding="utf-8") as f:
                    history = json.load(f)
                new_history = [
                    r for r in history
                    if str(r.get("id", "")) != str(row_id) and str(r.get("recorded_at", "")) != str(row_id)
                ]
                with open(TEMP_HISTORY_FILE, "w", encoding="utf-8") as f:
                    json.dump(new_history, f, indent=2, ensure_ascii=False)
            except Exception as e:
                logger.error(f"Erreur suppression locale: {e}")

        # Suppression Supabase
        if self.supabase.enabled:
            return await self.supabase.delete_temperature_row(row_id)
        return True

    async def fetch_devices(self) -> List[Dict[str, Any]]:
        email = self.config.get("email")
        password = self.config.get("password")
        if not email or not password:
            return []
        try:
            devices = await self.client.get_devices(email, password)
            self.devices_cache = devices

            # Auto-sélection des 4 radiateurs cibles si aucune sélection enregistrée
            if not self.config.get("selected_device_urls") and devices:
                auto_selected = []
                for d in devices:
                    norm = normalize_name(d.get("label", ""))
                    if norm in TARGET_RADIATOR_COLUMNS:
                        auto_selected.append(d["deviceURL"])
                if auto_selected:
                    await self.save_config({"selected_device_urls": auto_selected})
                    self.log("INFO", f"🎯 {len(auto_selected)} radiateur(s) cible(s) sélectionné(s) automatiquement.")

            return devices
        except Exception as e:
            self.log("ERROR", f"Échec de récupération des appareils: {e}")
            raise

    def _compute_stop_time(self, start_dt: datetime) -> datetime:
        """Calcule l'heure d'extinction (ex: 06h00 le lendemain)."""
        end_hour = int(self.config.get("night_end_hour", 6))
        stop_dt = start_dt.replace(hour=end_hour, minute=0, second=0, microsecond=0)
        if stop_dt <= start_dt:
            stop_dt += timedelta(days=1)
        return stop_dt

    async def _get_tempo_with_retries(self, allow_retries: bool = True) -> tuple[Optional[int], str]:
        """
        Interroge l'API Tempo. En cas d'échec et si allow_retries=True,
        réessaie 2 fois à 5 minutes d'intervalle.
        """
        attempts = 3 if allow_retries else 1
        for attempt in range(1, attempts + 1):
            code, label = await TempoService.get_today_color()
            if code is not None:
                return code, label

            if attempt < attempts:
                self.log(
                    "WARNING",
                    f"⏳ API Tempo indisponible (tentative {attempt}/{attempts}). Nouvel essai dans 5 minutes...",
                )
                await asyncio.sleep(300)

        return None, "Indisponible"

    async def run_check_cycle(self, manual: bool = False):
        """
        1. Interroge Cozytouch (lecture seule) pour récupérer les températures.
        2. Stocke les 4 températures dans le tableau (Supabase).
        3. Si T° <= seuil (3°C), vérifie EDF Tempo (avec 2 réessais à 5 min si échec).
        4. Si non rouge -> allume en mode Eco jusqu'à 06h00 le lendemain.
        5. Si rouge et T° <= 1°C -> envoie un message ntfy proposant d'allumer.
        """
        if self._check_lock.locked():
            self.log("WARNING", "Une vérification est déjà en cours.")
            return

        async with self._check_lock:
            now = now_paris()
            self.log(
                "INFO",
                f"🔍 Relevé des températures ({'Manuel' if manual else 'Planifié 23h'})...",
            )

            try:
                devices = await self.fetch_devices()
            except Exception as e:
                self.log("ERROR", f"Impossible de joindre Cozytouch: {e}")
                return

            selected_urls = set(self.config.get("selected_device_urls", []))
            threshold = float(self.config.get("temp_threshold", 3.0))
            extreme_threshold = float(self.config.get("extreme_frost_threshold", 1.0))

            # Extraction des températures pour le tableau et détection des pièces froides
            row: Dict[str, Any] = {
                "recorded_at": now.isoformat(),
                "ch_a_la_mee": None,
                "ch_legende_hirondelles": None,
                "rdc_ch_verger": None,
                "rdc_cuisine": None,
                "tempo_color": None,
                "action_taken": "Aucune (T° normale)",
                "readings": {},
            }

            cold_heaters: List[Dict[str, Any]] = []
            extreme_cold_heaters: List[Dict[str, Any]] = []

            for d in devices:
                url = d.get("deviceURL")
                label = d.get("label", url)
                norm = normalize_name(label)
                temp = d.get("currentTemperature")

                if temp is not None:
                    temp = float(temp)
                    if norm in TARGET_RADIATOR_COLUMNS:
                        col = TARGET_RADIATOR_COLUMNS[norm]
                        row[col] = temp

                # Vérification uniquement sur les radiateurs surveillés (sélectionnés)
                if selected_urls and url not in selected_urls:
                    continue
                if not selected_urls and norm not in TARGET_RADIATOR_COLUMNS:
                    continue

                if temp is None:
                    self.log("WARNING", f"Radiateur '{label}' : température indisponible.")
                    continue

                row["readings"][label] = temp
                self.log("INFO", f"🌡️ '{label}' : {temp}°C (seuil ≤ {threshold}°C)")

                if temp <= threshold:
                    cold_heaters.append({"deviceURL": url, "label": label, "temperature": temp})
                if temp <= extreme_threshold:
                    extreme_cold_heaters.append({"deviceURL": url, "label": label, "temperature": temp})

            # Mise à jour date dernier relevé (un relevé manuel ne bloque pas le relevé automatique de 23h)
            self.config["last_check"] = now.isoformat()
            if not manual:
                self.config["last_scheduled_check"] = now.isoformat()

            # Un relevé manuel ne déclenche JAMAIS d'allumage (lecture seule + enregistrement tableau)
            if manual:
                code_jour, tempo_label = await TempoService.get_today_color()
                if code_jour is not None:
                    row["tempo_color"] = tempo_label
                row["action_taken"] = "Relevé manuel (Rien)"
                await self._save_temperature_row(row)
                await self.save_config()
                self.log("INFO", "📊 Relevé manuel enregistré dans le tableau (aucun allumage en mode manuel).")
                return

            if not cold_heaters:
                code_jour, tempo_label = await TempoService.get_today_color()
                if code_jour is not None:
                    row["tempo_color"] = tempo_label
                await self._save_temperature_row(row)
                await self.save_config()
                self.log("INFO", "✅ Toutes les pièces sont au-dessus du seuil. Radiateurs laissés éteints.")
                return

            # Sécurité horaire stricte : aucun allumage automatique en dehors de l'heure programmée (23h)
            check_hour = int(self.config.get("check_hour", 23))
            if now.hour != check_hour or not self.config.get("enabled", True):
                row["action_taken"] = "Hors plage horaire (Rien)"
                await self._save_temperature_row(row)
                await self.save_config()
                self.log("WARNING", f"⏰ Allumage bloqué : hors de la plage horaire ({check_hour}h) ou antigel débrayé.")
                return

            # Au moins une pièce est <= 3°C : vérification Tempo EDF
            cold_names = ", ".join(f"{h['label']} ({h['temperature']}°C)" for h in cold_heaters)
            self.log("ALERT", f"❄️ Seuil atteint pour : {cold_names}. Vérification EDF Tempo...")

            code_jour, tempo_label = await self._get_tempo_with_retries(allow_retries=not manual)
            row["tempo_color"] = tempo_label

            if code_jour is None:
                # Échec après les 2 réessais
                failures = int(self.config.get("tempo_consecutive_failures", 0)) + 1
                self.config["tempo_consecutive_failures"] = failures
                row["action_taken"] = f"API Tempo HS (échec {failures}j)"
                await self._save_temperature_row(row)
                await self.save_config()

                self.log("ERROR", f"❌ API Tempo sans réponse après réessais ({failures} jour(s) de suite). Attente jusqu'à demain.")

                if failures >= 2:
                    await NtfyService.send(
                        topic=self.config.get("ntfy_topic", ""),
                        title="Cozytouch : API Tempo muette (2 jours)",
                        message=(
                            f"L'API EDF Tempo n'a pas répondu depuis {failures} jours consécutifs.\n"
                            f"Pièces froides détectées : {cold_names}.\n"
                            f"Aucun radiateur n'a été allumé automatiquement."
                        ),
                        priority="high",
                        tags="warning,zap",
                        click_url=self.config.get("pwa_url") or None,
                    )
                return

            # API Tempo OK -> réinitialisation du compteur d'échecs
            self.config["tempo_consecutive_failures"] = 0
            self.config["last_tempo_color"] = tempo_label

            exclude_white = bool(self.config.get("exclude_white_days", False))
            if code_jour == 3 or (code_jour == 2 and exclude_white):
                # Jour ROUGE (ou BLANC si exclu) -> pas d'allumage automatique
                color_upper = "ROUGE" if code_jour == 3 else "BLANC"
                color_icon = "🔴" if code_jour == 3 else "⚪"
                row["action_taken"] = f"Jour {color_upper} : laissé éteint"
                self.log("WARNING", f"{color_icon} Jour Tempo {color_upper} : pas d'allumage automatique pour {cold_names}.")

                if extreme_cold_heaters:
                    ext_names = ", ".join(f"{h['label']} ({h['temperature']}°C)" for h in extreme_cold_heaters)
                    row["action_taken"] = f"Jour {color_upper} + Gel extrême : alerte envoyée"
                    self.log("ALERT", f"🚨 GEL EXTRÊME (≤ {extreme_threshold}°C) en jour {color_upper} : {ext_names}. Envoi notification...")
                    await NtfyService.send(
                        topic=self.config.get("ntfy_topic", ""),
                        title=f"🚨 Gel extrême en Jour {color_upper}",
                        message=(
                            f"Température critique détectée : {ext_names} (≤ {extreme_threshold}°C).\n"
                            f"Aujourd'hui est un jour Tempo {color_upper} : les radiateurs sont restés éteints.\n"
                            f"Voulez-vous forcer l'allumage depuis l'application ?"
                        ),
                        priority="urgent",
                        tags="cold_face,rotating_light",
                        click_url=self.config.get("pwa_url") or None,
                    )

                await self._save_temperature_row(row)
                await self.save_config()
                return

            # Jour Bleu ou Blanc -> Allumage (mode basic à 7°C par défaut) jusqu'à 06h00 le lendemain
            mode_on = self.config.get("heating_mode_on", "basic")
            target_temp = float(self.config.get("target_temp_on", 7.0))
            mode_desc = f"{mode_on} {target_temp}°C" if mode_on == "basic" else mode_on
            stop_dt = self._compute_stop_time(now)
            activated = []
            activated_labels = []

            for item in cold_heaters:
                ok = await self._turn_on_heater(item["deviceURL"])
                if ok:
                    activated.append(item["deviceURL"])
                    activated_labels.append(item["label"])
                    self.log("INFO", f"🔥 '{item['label']}' allumé ({mode_desc}) jusqu'à {stop_dt.strftime('%H:%M')}.")
                else:
                    self.log("ERROR", f"❌ Échec allumage pour '{item['label']}'.")

            if activated:
                hours_val = round((stop_dt - now).total_seconds() / 3600.0, 1)
                row["readings"]["__heated"] = activated_labels
                row["readings"]["__hours"] = hours_val
                self.config["active_heating"] = {
                    "deviceURLs": activated,
                    "started_at": now.isoformat(),
                    "stop_at": stop_dt.isoformat(),
                    "mode": mode_desc,
                }
                row["action_taken"] = f"Allumé ({mode_desc}) jusqu'à {stop_dt.strftime('%H:%M')}"
            else:
                row["action_taken"] = "Échec commande Cozytouch"

            await self._save_temperature_row(row)
            await self.save_config()

    async def _turn_on_heater(self, device_url: str) -> bool:
        mode_on = self.config.get("heating_mode_on", "basic")
        if mode_on == "basic":
            target_temp = float(self.config.get("target_temp_on", 7.0))
            return await self.client.turn_on_basic(device_url, target_temp)
        return await self.client.set_heating_mode(device_url, mode_on)

    async def check_and_stop_active_heating(self):
        """Éteint les radiateurs dès que l'heure de fin (06h00) est atteinte."""
        active = self.config.get("active_heating")
        if not active:
            return

        now = now_paris()
        stop_at = datetime.fromisoformat(active["stop_at"])
        if stop_at.tzinfo is None:
            stop_at = stop_at.replace(tzinfo=PARIS_TZ)

        if now >= stop_at:
            mode_off = self.config.get("heating_mode_off", "off")
            urls = active.get("deviceURLs", [])
            self.log("INFO", f"🛑 Fin de plage horaire ({stop_at.strftime('%H:%M')}). Extinction des radiateurs ({mode_off})...")

            for url in urls:
                ok = await self.client.set_heating_mode(url, mode_off)
                if ok:
                    self.log("INFO", f"🛑 Radiateur {url} éteint ({mode_off}).")
                else:
                    self.log("ERROR", f"❌ Échec extinction pour {url} !")

            self.config["active_heating"] = None
            # Programme la double vérification 5 minutes plus tard (ex: 06h05)
            self.config["pending_stop_verification"] = {
                "deviceURLs": urls,
                "verify_at": (now + timedelta(minutes=5)).isoformat(),
                "mode_off": mode_off,
            }
            await self.save_config()

    async def verify_stop_heating(self):
        """Double vérification 5 min après 06h00 : s'assure que tous les radiateurs sont bien éteints."""
        pending = self.config.get("pending_stop_verification")
        if not pending:
            return

        now = now_paris()
        verify_at = datetime.fromisoformat(pending["verify_at"])
        if verify_at.tzinfo is None:
            verify_at = verify_at.replace(tzinfo=PARIS_TZ)

        if now < verify_at:
            return

        urls = pending.get("deviceURLs", [])
        mode_off = pending.get("mode_off", "off")
        self.config["pending_stop_verification"] = None

        try:
            devices = await self.fetch_devices()
        except Exception as e:
            self.log("ERROR", f"❌ Double vérification 06h05 impossible (Cozytouch injoignable): {e}")
            await self.save_config()
            await NtfyService.send(
                topic=self.config.get("ntfy_topic", ""),
                title="⚠️ Cozytouch : Vérification 06h05 échouée",
                message=f"Impossible de vérifier l'extinction des radiateurs à {now.strftime('%H:%M')} : {e}",
                priority="high",
                tags="warning",
                click_url=self.config.get("pwa_url") or None,
            )
            return

        dev_by_url = {d.get("deviceURL"): d for d in devices}
        still_on_labels = []
        failed_labels = []

        for url in urls:
            d = dev_by_url.get(url)
            label = d.get("label", url) if d else url
            current_mode = (d.get("heatingMode") or "").lower() if d else ""
            on_off = (d.get("allStates", {}).get("core:OnOffState") or "").lower() if d else ""
            is_still_on = (current_mode not in ("off", "standby", mode_off.lower())) or (on_off == "on")
            if is_still_on:
                still_on_labels.append(label)
                self.log("WARNING", f"🔄 Double vérification : '{label}' encore actif (mode={current_mode}, onOff={on_off}), nouvel envoi '{mode_off}'...")
                ok = await self.client.set_heating_mode(url, mode_off)
                if not ok:
                    failed_labels.append(label)

        await self.save_config()

        if failed_labels:
            names = ", ".join(failed_labels)
            self.log("ERROR", f"❌ Échec persistant d'extinction pour : {names}")
            await NtfyService.send(
                topic=self.config.get("ntfy_topic", ""),
                title="🚨 Cozytouch : Radiateur non éteint",
                message=f"La double vérification a échoué pour : {names}. Vérifiez l'application.",
                priority="urgent",
                tags="rotating_light,warning",
                click_url=self.config.get("pwa_url") or None,
            )
        elif still_on_labels:
            self.log("INFO", f"✅ Double vérification : extinction rattrapée pour {', '.join(still_on_labels)}.")
        else:
            self.log("INFO", "✅ Double vérification 06h05 : tous les radiateurs sont bien éteints.")

    async def force_heat_eco_now(self):
        """Permet à l'utilisateur de forcer l'allumage (ex: suite à alerte jour rouge)."""
        selected_urls = self.config.get("selected_device_urls", [])
        if not selected_urls:
            raise ValueError("Aucun radiateur sélectionné.")

        now = now_paris()
        mode_on = self.config.get("heating_mode_on", "basic")
        target_temp = float(self.config.get("target_temp_on", 7.0))
        mode_desc = f"{mode_on} {target_temp}°C" if mode_on == "basic" else mode_on
        stop_dt = self._compute_stop_time(now)

        self.log("ALERT", f"🔥 ALLUMAGE FORCÉ MANUEL : Passage en '{mode_desc}' jusqu'à {stop_dt.strftime('%H:%M')}...")

        activated = []
        for url in selected_urls:
            if await self._turn_on_heater(url):
                activated.append(url)

        if activated:
            self.config["active_heating"] = {
                "deviceURLs": activated,
                "started_at": now.isoformat(),
                "stop_at": stop_dt.isoformat(),
                "mode": mode_desc,
                "forced": True,
            }
            await self.save_config()

    async def set_bypass(self, enabled: bool):
        """Active ou désactive le mode Débrayage (pause complète de l'antigel)."""
        self.config["enabled"] = bool(enabled)
        if not enabled:
            # Annule toute extinction programmée à 06h00 pour laisser la main à l'appli Cozytouch
            self.config["active_heating"] = None
            self.log("WARNING", "⏸️ DÉBRAYAGE ACTIVÉ : Antigel en pause. L'appli Cozytouch officielle a la main.")
        else:
            self.log("INFO", "▶️ ANTIGEL RÉACTIVÉ : Surveillance automatique reprise.")
        await self.save_config()

    async def force_stop_all(self):
        """Force l'extinction immédiate de tous les radiateurs suivis."""
        selected_urls = self.config.get("selected_device_urls", [])
        mode_off = self.config.get("heating_mode_off", "off")
        self.log("WARNING", f"🛑 ARRÊT FORCÉ MANUEL : Extinction de tous les radiateurs ({mode_off})")

        for url in selected_urls:
            await self.client.set_heating_mode(url, mode_off)

        self.config["active_heating"] = None
        await self.save_config()

    async def set_active_profile(self, profile: str):
        if profile not in ("antigel", "planning"):
            raise ValueError("Profil invalide")
        self.config["active_profile"] = profile
        if profile == "planning":
            # Annule une éventuelle extinction antigel en cours
            self.config["active_heating"] = None
            self.config["pending_stop_verification"] = None
            self.log("INFO", "📅 Passage en mode PLANNING (Présence).")
            await self.save_config()
            await self.apply_planning_for_current_hour(force=True)
        else:
            self.log("INFO", "❄️ Passage en mode ANTIGEL (Absence).")
            await self.save_config()

    async def apply_planning_for_current_hour(self, force: bool = False):
        """Applique la programmation horaire du mode Planning et alerte ntfy si jour Rouge."""
        if not self.config.get("enabled", True) or self.config.get("active_profile") != "planning":
            return

        now = now_paris()
        hour_key = f"{now.date().isoformat()}_{now.hour}"
        planning = self.config.setdefault("planning", {})
        if not force and planning.get("last_applied_hour") == hour_key:
            return

        day_idx = str(now.weekday())  # "0" = Lundi .. "6" = Dimanche
        hour_str = str(now.hour)
        schedule_day = planning.get("schedule", {}).get(day_idx, {})
        temps_map = planning.get("temps", {})

        try:
            devices = await self.fetch_devices()
        except Exception as e:
            self.log("ERROR", f"Planning : impossible de joindre Cozytouch: {e}")
            return

        # Vérification alerte ntfy jour Rouge (1 fois par jour)
        await self._check_red_day_planning_alert(now, day_idx, devices, schedule_day)

        applied_count = 0
        for d in devices:
            url = d.get("deviceURL")
            label = d.get("label", url)
            dev_sched = schedule_day.get(url, {})
            slot_mode = dev_sched.get(hour_str, "off")

            if slot_mode in ("eco", "normal"):
                dev_temps = temps_map.get(url, {})
                target_t = float(dev_temps.get(slot_mode, 16.0 if slot_mode == "eco" else 19.0))
                ok = await self.client.turn_on_basic(url, target_t)
                if ok:
                    applied_count += 1
                    self.log("INFO", f"📅 Planning ({now.hour:02d}h) : '{label}' -> {slot_mode.upper()} ({target_t}°C).")
            else:
                # Éteindre uniquement si le radiateur est actuellement allumé
                current_mode = (d.get("heatingMode") or "").lower()
                on_off = (d.get("allStates", {}).get("core:OnOffState") or "").lower()
                if current_mode not in ("off", "standby") or on_off == "on":
                    ok = await self.client.set_heating_mode(url, "off")
                    if ok:
                        applied_count += 1
                        self.log("INFO", f"📅 Planning ({now.hour:02d}h) : '{label}' -> Éteint (off).")

        planning["last_applied_hour"] = hour_key
        await self.save_config()

    async def _check_red_day_planning_alert(
        self, now: datetime, day_idx: str, devices: List[Dict[str, Any]], schedule_day: Dict[str, Any]
    ):
        planning = self.config.setdefault("planning", {})
        today_str = now.date().isoformat()
        if planning.get("last_red_alert_date") == today_str:
            return

        code_jour, _ = await TempoService.get_today_color()
        exclude_white = bool(self.config.get("exclude_white_days", False))
        if code_jour != 3 and not (code_jour == 2 and exclude_white):
            return

        color_upper = "ROUGE" if code_jour == 3 else "BLANC"
        color_icon = "🔴" if code_jour == 3 else "⚪"

        # Lister les radiateurs ayant au moins 1h programmée en eco ou normal aujourd'hui
        scheduled_items = []
        for d in devices:
            url = d.get("deviceURL")
            label = d.get("label", url)
            dev_sched = schedule_day.get(url, {})
            modes_found = set()
            for h in range(24):
                m = dev_sched.get(str(h), "off")
                if m in ("eco", "normal"):
                    modes_found.add("Éco" if m == "eco" else "Normal")
            if modes_found:
                scheduled_items.append(f"• {label} ({'/'.join(sorted(modes_found))})")

        planning["last_red_alert_date"] = today_str
        await self.save_config()

        if scheduled_items:
            summary = "\n".join(scheduled_items)
            self.log("ALERT", f"{color_icon} Jour Tempo {color_upper} : {len(scheduled_items)} radiateur(s) programmé(s) dans le Planning.")
            await NtfyService.send(
                topic=self.config.get("ntfy_topic", ""),
                title=f"{color_icon} Jour {color_upper} : Planning actif",
                message=(
                    f"Aujourd'hui est un jour Tempo {color_upper}.\n"
                    f"Radiateurs programmés dans votre planning :\n{summary}"
                ),
                priority="high",
                tags="red_circle,thermometer" if code_jour == 3 else "white_circle,thermometer",
                click_url=self.config.get("pwa_url") or None,
            )


manager = AutomationManager()
