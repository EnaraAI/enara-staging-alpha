"""New workspace (MODAL2 token): its volumes and the workspace name (from a tiny deployed web function's address)."""
import subprocess, json
print("VOLUMES_NEW", subprocess.run(["modal", "volume", "list", "--json"], capture_output=True, text=True).stdout[:800])
print("SECRETS_NEW", [r.get("Name") or r.get("name") for r in json.loads(subprocess.run(["modal", "secret", "list", "--json"], capture_output=True, text=True).stdout or "[]")])
