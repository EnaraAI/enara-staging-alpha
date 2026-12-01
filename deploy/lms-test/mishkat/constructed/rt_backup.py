# Mishkat retrain (LMS session requirement, 1 Dec 2026): copy the Arabic bundle serving now to /archive/<its version> on the Volume
# mishkat-bundles, BEFORE any new Arabic bundle is written, so a rollback needs no retraining. Copy only; /ar is not changed.
import json, pathlib, shutil
import modal

bundles = modal.Volume.from_name('mishkat-bundles')
app = modal.App('mishkat-rt-backup', image=modal.Image.debian_slim(python_version='3.11'))

@app.function(volumes={'/bundles': bundles}, timeout=600)
def backup(lang: str) -> dict:
    bundles.reload()
    src = pathlib.Path(f'/bundles/{lang}')
    man = json.loads((src / 'manifest.json').read_text()); v = man['version']
    dst = pathlib.Path(f'/bundles/archive/{v}')
    if not (dst / 'manifest.json').is_file():
        if dst.exists(): shutil.rmtree(dst)
        dst.parent.mkdir(parents=True, exist_ok=True); shutil.copytree(src, dst); bundles.commit()
    files = sorted(str(p.relative_to(dst)) for p in dst.rglob('*') if p.is_file())
    return {'serving': v, 'backup': f'mishkat-bundles:/archive/{v}', 'files': files, 'same': all((src / f).read_bytes() == (dst / f).read_bytes() for f in files)}

@app.local_entrypoint()
def main(lang: str = 'ar'):
    print(json.dumps(backup.remote(lang)))
