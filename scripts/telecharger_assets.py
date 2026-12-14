#!/usr/bin/env python3
"""
Télécharge les textures, l'HDRI et quelques modèles CC0 de Poly Haven (https://polyhaven.com,
licence CC0) utilisés par la visite 3D, puis écrit le manifeste lu par visite/textures.js.

    python3 scripts/telecharger_assets.py            # résolution 1k (≈ 60 Mo)
    python3 scripts/telecharger_assets.py --res 2k   # plus net, plus lourd

À lancer une fois sur une machine qui a accès à Internet, puis reconstruire la supervision :
    docker compose up -d --build supervision
Un asset introuvable est simplement ignoré : la visite utilise alors sa texture générée.
"""
import argparse
import json
import os
import sys
import urllib.request

API = "https://api.polyhaven.com"
DEST = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "services", "supervision", "static", "visite", "assets")
TEXTURES = ["concrete_floor_painted", "concrete_floor_02", "granite_tile", "floor_tiles_06", "anti_skid_tiles",
            "asphalt_02", "concrete_block_wall", "corrugated_iron_02", "beige_wall_001"]
HDRIS = ["empty_warehouse_01", "industrial_workshop_foundry", "abandoned_workshop"]
MODELS = ["Barrel_01", "Barrel_02", "WetFloorSign_01", "Shelf_01", "potted_plant_01"]
MAPS = {"diff": ("diffuse", "diff"), "nor_gl": ("nor_gl",), "rough": ("rough", "roughness")}
UA = {"User-Agent": "usine-cyber-assets/1.0 (pedagogique)"}


def get_json(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30) as r:
        return json.load(r)


def download(url, rel):
    path = os.path.join(DEST, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if not os.path.exists(path):
        with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120) as r, open(path, "wb") as f:
            f.write(r.read())
    return rel.replace(os.sep, "/")


def pick(files, names):
    for k, v in files.items():
        if k.lower() in names:
            return v
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--res", default="1k", choices=["1k", "2k"])
    res = ap.parse_args().res
    manifest = {"licence": "CC0 — Poly Haven", "textures": {}, "hdri": None, "models": {}}

    for tid in TEXTURES:
        try:
            files = get_json(f"{API}/files/{tid}")
            entry = {}
            for key, names in MAPS.items():
                m = pick(files, names)
                url = m and m.get(res, {}).get("jpg", {}).get("url")
                if url:
                    entry[key] = download(url, f"textures/{tid}/{os.path.basename(url)}")
            if entry.get("diff"):
                manifest["textures"][tid] = entry
                print(f"texture  {tid:28s} ok")
        except Exception as e:  # noqa: BLE001 — un asset manquant ne doit pas tout arrêter
            print(f"texture  {tid:28s} ignorée ({e})")

    for hid in HDRIS:
        try:
            url = get_json(f"{API}/files/{hid}")["hdri"][res]["hdr"]["url"]
            manifest["hdri"] = download(url, f"hdri/{os.path.basename(url)}")
            print(f"hdri     {hid:28s} ok")
            break
        except Exception as e:  # noqa: BLE001
            print(f"hdri     {hid:28s} ignorée ({e})")

    for mid in MODELS:
        try:
            g = get_json(f"{API}/files/{mid}")["gltf"][res]["gltf"]
            main_rel = download(g["url"], f"models/{mid}/{os.path.basename(g['url'])}")
            for rel, inc in (g.get("include") or {}).items():
                download(inc["url"], f"models/{mid}/{rel}")
            manifest["models"][mid] = main_rel
            print(f"modèle   {mid:28s} ok")
        except Exception as e:  # noqa: BLE001
            print(f"modèle   {mid:28s} ignoré ({e})")

    os.makedirs(DEST, exist_ok=True)
    with open(os.path.join(DEST, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    print(f"\n{len(manifest['textures'])} textures, HDRI {'oui' if manifest['hdri'] else 'non'}, "
          f"{len(manifest['models'])} modèles → {os.path.normpath(DEST)}")
    print("Reconstruire ensuite : docker compose up -d --build supervision")


if __name__ == "__main__":
    sys.exit(main())
