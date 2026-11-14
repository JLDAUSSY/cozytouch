"""
Application FastAPI principale servant l'API REST, les tâches d'arrière-plan
et les fichiers statiques de la PWA.
"""

import os
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from fastapi import FastAPI, HTTPException, Body
from fastapi.staticfiles import StaticFiles
from fastapi.responses import RedirectResponse, JSONResponse
from apscheduler.schedulers.asyncio import AsyncIOScheduler
import logging

from manager import manager

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger("cozytouch_app")

scheduler = AsyncIOScheduler()


async def scheduled_worker():
    """Tâche d'arrière-plan exécutée toutes les minutes pour surveiller le cycle."""
    if not manager.config.get("enabled", True):
        return

    now = datetime.now()

    # 1. Vérification de l'extinction d'une session de chauffe en cours
    await manager.check_and_stop_active_heating()

    # 2. Vérification du déclenchement nocturne
    await manager.check_and_execute_night_heating()

    # 3. Vérification du cycle périodique des températures (tous les N jours à check_hour)
    check_interval_days = int(manager.config.get("check_interval_days", 2))
    check_hour = int(manager.config.get("check_hour", 18))
    last_check_str = manager.config.get("last_check")

    should_check = False
    if not last_check_str:
        # Premier démarrage sans vérification préalable, si l'heure correspond
        if now.hour == check_hour and now.minute == 0:
            should_check = True
    else:
        try:
            last_check_dt = datetime.fromisoformat(last_check_str)
            days_elapsed = (now - last_check_dt).total_seconds() / 86400.0
            if days_elapsed >= check_interval_days and now.hour == check_hour and now.minute == 0:
                should_check = True
        except Exception:
            pass

    if should_check:
        logger.info("Déclenchement planifié du relevé de température...")
        await manager.run_check_cycle(manual=False)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Démarrage du planificateur
    scheduler.add_job(scheduled_worker, "interval", minutes=1)
    scheduler.start()
    logger.info("Planificateur en arrière-plan démarré.")
    yield
    scheduler.shutdown()
    await manager.client.close()
    logger.info("Planificateur arrêté.")


app = FastAPI(title="Cozytouch Antigel PWA", lifespan=lifespan)

# Servir les fichiers statiques (PWA)
STATIC_DIR = os.path.join(os.path.dirname(__file__), "static")
os.makedirs(STATIC_DIR, exist_ok=True)
app.mount("/static", StaticFiles(directory=STATIC_DIR, html=True), name="static")


@app.get("/")
async def root():
    return RedirectResponse(url="/static/index.html")


@app.get("/health")
async def health_check():
    """Endpoint utilisé par UptimeRobot ou cron-job.org pour garder le serveur actif 24h/24."""
    return {
        "status": "ok",
        "timestamp": datetime.now().isoformat(),
        "active_heating": bool(manager.config.get("active_heating")),
        "pending_heaters_count": len(manager.config.get("pending_heaters", [])),
    }


@app.get("/api/config")
async def get_config():
    cfg = manager.config.copy()
    # On masque le mot de passe pour la sécurité de l'affichage
    if cfg.get("password"):
        cfg["password_configured"] = True
        cfg["password"] = "********"
    else:
        cfg["password_configured"] = False
    return cfg


@app.post("/api/config")
async def update_config(payload: dict = Body(...)):
    # Si le mot de passe reçu est masqué, on ne l'écrase pas
    if payload.get("password") == "********":
        payload.pop("password", None)

    manager.save_config(payload)
    manager.log("INFO", "⚙️ Configuration mise à jour avec succès.")
    return {"status": "success", "config": await get_config()}


@app.post("/api/login")
async def test_login(credentials: dict = Body(...)):
    email = credentials.get("email")
    password = credentials.get("password")

    if not email or not password:
        raise HTTPException(status_code=400, detail="Email et mot de passe requis")

    try:
        ok = await manager.client.login(email, password)
        if not ok:
            raise HTTPException(status_code=401, detail="Identifiants Cozytouch incorrects")

        # Sauvegarde automatique des identifiants valides
        manager.save_config({"email": email, "password": password})
        devices = await manager.fetch_devices()
        manager.log("INFO", f"🔑 Connexion réussie : {len(devices)} appareil(s) détecté(s).")
        return {"status": "success", "devices": devices}
    except Exception as e:
        manager.log("ERROR", f"Erreur de connexion : {str(e)}")
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/api/devices")
async def get_devices():
    try:
        devices = await manager.fetch_devices()
        return {"status": "success", "devices": devices}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/api/status")
async def get_status():
    logs = manager.get_logs()
    active_heating = manager.config.get("active_heating")
    pending = manager.config.get("pending_heaters", [])
    last_check = manager.config.get("last_check")

    return {
        "active_heating": active_heating,
        "pending_heaters": pending,
        "last_check": last_check,
        "logs": logs[:50],
        "enabled": manager.config.get("enabled", True),
    }


@app.post("/api/action/check-now")
async def trigger_manual_check():
    """Déclenche immédiatement la vérification des températures."""
    await manager.run_check_cycle(manual=True)
    return {"status": "success", "message": "Vérification terminée"}


@app.post("/api/action/test-heat")
async def test_heat(payload: dict = Body(default={})):
    """Lance un test d'allumage court (5 minutes par défaut)."""
    minutes = int(payload.get("minutes", 5))
    try:
        await manager.manual_heat_test(duration_minutes=minutes)
        return {"status": "success", "message": f"Chauffe de test démarrée pour {minutes} min"}
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/action/force-stop")
async def force_stop():
    """Stoppe immédiatement toute chauffe et remet en sécurité."""
    await manager.force_stop_all()
    return {"status": "success", "message": "Tous les radiateurs ont été coupés"}


if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", 8000))
    uvicorn.run("app:app", host="0.0.0.0", port=port, reload=True)
