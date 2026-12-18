"""
Application FastAPI principale servant l'API REST, les tâches d'arrière-plan
(fuseau Europe/Paris) et les fichiers statiques de la PWA.
"""

import asyncio
import csv
import io
import os
from contextlib import asynccontextmanager
from datetime import datetime
from fastapi import FastAPI, HTTPException, Body
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, StreamingResponse
from apscheduler.schedulers.asyncio import AsyncIOScheduler
import logging

from manager import manager, now_paris, PARIS_TZ
from services import TempoService, NtfyService

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger("cozytouch_app")

scheduler = AsyncIOScheduler(timezone=PARIS_TZ)


async def scheduled_worker():
    """Tâche exécutée chaque minute (heure de Paris)."""
    if not manager.config.get("enabled", True):
        return

    active_profile = manager.config.get("active_profile", "antigel")
    if active_profile == "planning":
        await manager.apply_planning_for_current_hour()
        return

    now = now_paris()

    # 1. Extinction à l'heure de fin (06h00 par défaut) + double vérification à +5 min (06h05)
    await manager.check_and_stop_active_heating()
    await manager.verify_stop_heating()

    # 2. Déclenchement de l'interrogation pendant l'heure check_hour (23h par défaut)
    check_interval_days = int(manager.config.get("check_interval_days", 1))
    check_hour = int(manager.config.get("check_hour", 23))
    last_sched_str = manager.config.get("last_scheduled_check")

    if now.hour == check_hour:
        should_check = False
        if not last_sched_str:
            should_check = True
        else:
            try:
                last_dt = datetime.fromisoformat(last_sched_str)
                if last_dt.tzinfo is None:
                    last_dt = last_dt.replace(tzinfo=PARIS_TZ)
                else:
                    last_dt = last_dt.astimezone(PARIS_TZ)
                days_diff = (now.date() - last_dt.date()).days
                if days_diff >= check_interval_days:
                    should_check = True
            except Exception:
                should_check = True

        if should_check:
            manager.config["last_scheduled_check"] = now.isoformat()
            logger.info("Déclenchement planifié du relevé de température (Europe/Paris)...")
            asyncio.create_task(manager.run_check_cycle(manual=False))


@asynccontextmanager
async def lifespan(app: FastAPI):
    await manager.init_async()
    scheduler.add_job(scheduled_worker, "interval", minutes=1)
    scheduler.start()
    logger.info("Planificateur démarré (fuseau Europe/Paris).")
    yield
    scheduler.shutdown()
    await manager.client.close()
    logger.info("Planificateur arrêté.")


app = FastAPI(title="Cozytouch Antigel Tempo PWA", lifespan=lifespan)


@app.middleware("http")
async def no_cache_ui_middleware(request, call_next):
    response = await call_next(request)
    path = request.url.path
    if path.endswith((".html", ".js")) or path == "/":
        response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response


STATIC_DIR = os.path.join(os.path.dirname(__file__), "static")
os.makedirs(STATIC_DIR, exist_ok=True)
app.mount("/static", StaticFiles(directory=STATIC_DIR, html=True), name="static")


@app.get("/")
async def root():
    return FileResponse(os.path.join(STATIC_DIR, "index.html"))


@app.api_route("/health", methods=["GET", "HEAD"])
async def health_check():
    """Endpoint pour UptimeRobot / cron-job.org afin de garder Render éveillé 24h/24."""
    return {
        "status": "ok",
        "paris_time": now_paris().isoformat(),
        "supabase_enabled": manager.supabase.enabled,
        "active_heating": bool(manager.config.get("active_heating")),
    }


@app.get("/api/config")
async def get_config():
    cfg = manager.config.copy()
    if cfg.get("password"):
        cfg["password_configured"] = True
        cfg["password"] = "********"
    else:
        cfg["password_configured"] = False
    return cfg


@app.post("/api/config")
async def update_config(payload: dict = Body(...)):
    if payload.get("password") == "********":
        payload.pop("password", None)

    await manager.save_config(payload)
    manager.log("INFO", "⚙️ Configuration mise à jour.")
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

        await manager.save_config({"email": email, "password": password})
        devices = await manager.fetch_devices()
        manager.log("INFO", f"🔑 Connexion réussie : {len(devices)} appareil(s) détecté(s).")
        return {"status": "success", "devices": devices}
    except HTTPException:
        raise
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


@app.get("/api/tempo")
async def get_tempo():
    code, label = await TempoService.get_today_color()
    return {"codeJour": code, "libelle": label}


@app.get("/api/history")
async def get_history(limit: int = 60):
    rows = await manager.get_temperature_history(limit=limit)
    return {"status": "success", "rows": rows, "supabase": manager.supabase.enabled}


@app.delete("/api/history/{row_id}")
async def delete_history_row(row_id: str):
    ok = await manager.delete_temperature_row(row_id)
    if not ok:
        raise HTTPException(status_code=500, detail="Échec de suppression")
    return {"status": "success"}


@app.get("/api/history/csv")
async def export_history_csv():
    rows = await manager.get_temperature_history(limit=500)
    # Collecter toutes les colonnes de radiateurs présentes
    legacy_map = {
        "1er Ch à la mée": "ch_a_la_mee",
        "1er Ch légende hirondelles": "ch_legende_hirondelles",
        "RdC Ch verger": "rdc_ch_verger",
        "RdC Cuisine": "rdc_cuisine",
    }
    radiator_cols = list(legacy_map.keys())
    for r in rows:
        for name in (r.get("readings") or {}).keys():
            if not name.startswith("__") and name not in radiator_cols:
                radiator_cols.append(name)

    output = io.StringIO()
    writer = csv.writer(output, delimiter=";")
    writer.writerow(["Date"] + radiator_cols + ["Tempo EDF", "Action"])
    for r in rows:
        readings = r.get("readings") or {}
        vals = []
        for col_name in radiator_cols:
            v = readings.get(col_name)
            if v is None and col_name in legacy_map:
                v = r.get(legacy_map[col_name])
            vals.append("" if v is None else v)
        writer.writerow([r.get("recorded_at", "")] + vals + [r.get("tempo_color", ""), r.get("action_taken", "")])
    output.seek(0)
    return StreamingResponse(
        iter([output.getvalue().encode("utf-8-sig")]),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=releves_cozytouch.csv"},
    )


@app.get("/api/status")
async def get_status():
    logs = manager.get_logs()
    return {
        "active_heating": manager.config.get("active_heating"),
        "last_check": manager.config.get("last_check"),
        "last_tempo_color": manager.config.get("last_tempo_color"),
        "tempo_consecutive_failures": manager.config.get("tempo_consecutive_failures", 0),
        "supabase_enabled": manager.supabase.enabled,
        "logs": logs[:50],
        "enabled": manager.config.get("enabled", True),
        "active_profile": manager.config.get("active_profile", "antigel"),
    }


@app.get("/api/planning")
async def get_planning():
    return {
        "active_profile": manager.config.get("active_profile", "antigel"),
        "planning": manager.config.get("planning", {"temps": {}, "schedule": {}}),
    }


@app.post("/api/planning")
async def save_planning(payload: dict = Body(...)):
    planning = manager.config.setdefault("planning", {"temps": {}, "schedule": {}})
    if "temps" in payload:
        planning["temps"] = payload["temps"]
    if "schedule" in payload:
        planning["schedule"] = payload["schedule"]
    await manager.save_config()
    manager.log("INFO", "📅 Planning horaire enregistré.")
    if payload.get("apply_now") and manager.config.get("active_profile") == "planning":
        await manager.apply_planning_for_current_hour(force=True)
    return {"status": "success", "planning": planning}


@app.post("/api/action/profile")
async def switch_profile(payload: dict = Body(...)):
    profile = payload.get("profile", "antigel")
    try:
        await manager.set_active_profile(profile)
        return {"status": "success", "active_profile": profile}
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/action/check-now")
async def trigger_manual_check():
    await manager.run_check_cycle(manual=True)
    return {"status": "success", "message": "Relevé terminé"}


@app.post("/api/action/force-heat")
async def force_heat():
    try:
        await manager.force_heat_eco_now()
        return {"status": "success", "message": "Radiateurs allumés en mode Éco jusqu'à l'heure de fin."}
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/action/bypass")
async def toggle_bypass(payload: dict = Body(...)):
    enabled = bool(payload.get("enabled", True))
    await manager.set_bypass(enabled)
    msg = "Antigel réactivé." if enabled else "Antigel débrayé (en pause) : vous avez la main sur l'appli Cozytouch."
    return {"status": "success", "enabled": enabled, "message": msg}


@app.post("/api/action/force-stop")
async def force_stop():
    await manager.force_stop_all()
    return {"status": "success", "message": "Tous les radiateurs ont été éteints."}


@app.post("/api/action/test-ntfy")
async def test_ntfy():
    topic = manager.config.get("ntfy_topic", "")
    if not topic:
        raise HTTPException(status_code=400, detail="Veuillez renseigner un sujet ntfy (topic) dans les paramètres.")
    ok = await NtfyService.send(
        topic=topic,
        title="Test Cozytouch Antigel",
        message="Votre système d'alerte ntfy fonctionne correctement !",
        priority="default",
        tags="white_check_mark",
        click_url=manager.config.get("pwa_url") or None,
    )
    if not ok:
        raise HTTPException(status_code=500, detail="Échec d'envoi vers ntfy.sh")
    return {"status": "success", "message": "Notification de test envoyée !"}


if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", 8000))
    uvicorn.run("app:app", host="0.0.0.0", port=port, reload=True)
