# Mishkat retrain step 4 (owner go, 1 Dec 2026; only after the bar passes): the candidate bundle becomes the Arabic bundle that lms-test's
# Mishkat service serves. The bundle serving now is archived first (/archive/<its version>), so rollback = promote that archive back.
# Volume mishkat-bundles only; nothing else is touched. test.enara.app never uses Mishkat.
import json, pathlib, shutil
import modal

bundles = modal.Volume.from_name('mishkat-bundles')
app = modal.App('mishkat-rt-promote', image=modal.Image.debian_slim(python_version='3.11'))

@app.function(volumes={'/bundles': bundles}, timeout=600)
def promote(lang: str, version: str) -> dict:
    assert lang in ('ar', 'en') and version.startswith(f'mishkat-{lang}-') and '/' not in version
    bundles.reload()
    src = next((p for p in (pathlib.Path(f'/bundles/candidates/{version}'), pathlib.Path(f'/bundles/archive/{version}')) if (p / 'manifest.json').is_file()), None)
    if src is None: raise SystemExit(f'no candidate or archive named {version}')
    dst = pathlib.Path(f'/bundles/{lang}'); out = {'promoted': version, 'from': str(src)}
    if (dst / 'manifest.json').is_file():
        old = json.loads((dst / 'manifest.json').read_text())['version']
        arch = pathlib.Path(f'/bundles/archive/{old}')
        if not arch.exists(): shutil.copytree(dst, arch)
        out['archived'] = old
        shutil.rmtree(dst)
    shutil.copytree(src, dst); bundles.commit()
    out['serving'] = json.loads((dst / 'manifest.json').read_text())['version']
    return out

@app.local_entrypoint()
def main(lang: str, version: str):
    print(json.dumps(promote.remote(lang, version)))
