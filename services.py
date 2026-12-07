"""
Services externes : API EDF Tempo, Notifications ntfy.sh et persistance Supabase.
"""

import os
import logging
from typing import Any, Dict, List, Optional, Tuple
import httpx

logger = logging.getLogger("cozytouch_services")

TEMPO_API_URL = "https://www.api-couleur-tempo.fr/api/jourTempo/today"
NTFY_SERVER = os.environ.get("NTFY_SERVER", "https://ntfy.sh").rstrip("/")


class TempoService:
    """Interroge l'API publique EDF Tempo pour connaître la couleur du jour."""

    @staticmethod
    async def get_today_color() -> Tuple[Optional[int], str]:
        """
        Retourne (code_jour, libelle).
        code_jour: 1 = Bleu, 2 = Blanc, 3 = Rouge, None = erreur/indisponible.
        """
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.get(TEMPO_API_URL, headers={"Accept": "application/json"})
                if resp.status_code != 200:
                    logger.warning(f"API Tempo HTTP {resp.status_code}: {resp.text}")
                    return None, "Erreur HTTP"
                data = resp.json()
                code = data.get("codeJour")
                if code in (1, 2, 3):
                    labels = {1: "Bleu", 2: "Blanc", 3: "Rouge"}
                    return code, labels[code]
                logger.warning(f"Code Tempo inconnu reçu: {data}")
                return None, "Inconnu"
        except Exception as e:
            logger.error(f"Erreur réseau API Tempo: {e}")
            return None, "Injoignable"


class NtfyService:
    """Envoie des notifications push légères via ntfy.sh."""

    @staticmethod
    async def send(
        topic: str,
        title: str,
        message: str,
        priority: str = "high",
        tags: str = "thermometer,warning",
        click_url: Optional[str] = None,
    ) -> bool:
        if not topic:
            logger.warning("Notification ntfy ignorée : NTFY_TOPIC non configuré.")
            return False

        url = f"{NTFY_SERVER}/{topic.strip()}"
        headers = {
            "Title": title.encode("utf-8"),
            "Priority": priority,
            "Tags": tags,
        }
        if click_url:
            headers["Click"] = click_url
            headers["Actions"] = f"view, Ouvrir la PWA, {click_url}"

        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.post(url, content=message.encode("utf-8"), headers=headers)
                if resp.status_code in (200, 201):
                    logger.info(f"Notification ntfy envoyée sur '{topic}': {title}")
                    return True
                logger.error(f"Échec envoi ntfy ({resp.status_code}): {resp.text}")
                return False
        except Exception as e:
            logger.error(f"Exception envoi ntfy: {e}")
            return False


class SupabaseService:
    """Client léger pour Supabase (PostgREST) sans dépendance lourde."""

    def __init__(self):
        raw_url = os.environ.get("SUPABASE_URL", "").strip().rstrip("/")
        if raw_url.endswith("/rest/v1"):
            raw_url = raw_url[:-8]
        self.url = raw_url
        self.key = os.environ.get("SUPABASE_KEY", "").strip()

    @property
    def enabled(self) -> bool:
        return bool(self.url and self.key)

    def _headers(self, prefer: Optional[str] = None) -> Dict[str, str]:
        h = {
            "apikey": self.key,
            "Content-Type": "application/json",
        }
        # Les nouvelles clés sb_secret_ ne doivent PAS être envoyées en Bearer JWT
        if not self.key.startswith("sb_"):
            h["Authorization"] = f"Bearer {self.key}"
        if prefer:
            h["Prefer"] = prefer
        return h

    async def load_state(self) -> Optional[Dict[str, Any]]:
        if not self.enabled:
            return None
        endpoint = f"{self.url}/rest/v1/app_state?id=eq.1&select=data"
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.get(endpoint, headers=self._headers())
                if resp.status_code == 200:
                    rows = resp.json()
                    if rows:
                        return rows[0].get("data")
                else:
                    logger.warning(f"Supabase load_state HTTP {resp.status_code}: {resp.text}")
        except Exception as e:
            logger.error(f"Erreur Supabase load_state: {e}")
        return None

    async def save_state(self, state_data: Dict[str, Any]) -> bool:
        if not self.enabled:
            return False
        endpoint = f"{self.url}/rest/v1/app_state"
        payload = {"id": 1, "data": state_data}
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.post(
                    endpoint,
                    json=payload,
                    headers=self._headers(prefer="resolution=merge-duplicates"),
                )
                if resp.status_code in (200, 201, 204):
                    return True
                logger.warning(f"Supabase save_state HTTP {resp.status_code}: {resp.text}")
        except Exception as e:
            logger.error(f"Erreur Supabase save_state: {e}")
        return False

    async def insert_temperature_row(self, row: Dict[str, Any]) -> bool:
        if not self.enabled:
            return False
        endpoint = f"{self.url}/rest/v1/temperature_logs"
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.post(endpoint, json=row, headers=self._headers())
                if resp.status_code in (200, 201):
                    return True
                # Repli si la colonne 'readings' n'a pas encore été ajoutée dans Supabase
                if resp.status_code == 400 and "readings" in row:
                    fallback_row = {k: v for k, v in row.items() if k != "readings"}
                    resp2 = await client.post(endpoint, json=fallback_row, headers=self._headers())
                    if resp2.status_code in (200, 201):
                        return True
                logger.warning(f"Supabase insert_temperature_row HTTP {resp.status_code}: {resp.text}")
        except Exception as e:
            logger.error(f"Erreur Supabase insert_temperature_row: {e}")
        return False

    async def delete_temperature_row(self, row_id: str) -> bool:
        if not self.enabled:
            return False
        # Supporte suppression par id numérique ou par recorded_at
        if str(row_id).isdigit():
            query = f"id=eq.{row_id}"
        else:
            query = f"recorded_at=eq.{row_id}"
        endpoint = f"{self.url}/rest/v1/temperature_logs?{query}"
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.delete(endpoint, headers=self._headers())
                if resp.status_code in (200, 204):
                    return True
                logger.warning(f"Supabase delete_temperature_row HTTP {resp.status_code}: {resp.text}")
        except Exception as e:
            logger.error(f"Erreur Supabase delete_temperature_row: {e}")
        return False

    async def get_temperature_rows(self, limit: int = 100) -> List[Dict[str, Any]]:
        if not self.enabled:
            return []
        endpoint = f"{self.url}/rest/v1/temperature_logs?select=*&order=recorded_at.desc&limit={limit}"
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.get(endpoint, headers=self._headers())
                if resp.status_code == 200:
                    return resp.json()
                logger.warning(f"Supabase get_temperature_rows HTTP {resp.status_code}: {resp.text}")
        except Exception as e:
            logger.error(f"Erreur Supabase get_temperature_rows: {e}")
        return []
