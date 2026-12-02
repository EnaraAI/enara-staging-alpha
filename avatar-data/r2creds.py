"""Derive S3 credentials for the private R2 bucket from a Cloudflare API token, for the Actions runner.

R2's S3 API accepts a Cloudflare API token as: access key id = the token's id, secret = SHA-256 of the token.
Tries the token/account secret names the repo has, keeps the first pair that can list the bucket, and writes
R2_KEY_ID / R2_SECRET / R2_ENDPOINT to $GITHUB_ENV after masking them. Prints only names and status, never a value.

    python avatar-data/r2creds.py            # in Actions (env holds the candidate secrets)
"""
import hashlib
import json
import os
import sys
import urllib.request

BUCKET = "enara-avatar-assets"
TOKENS = ["CLOUDFLARE_API_TOKEN", "CF_API_TOKEN", "CLOUDFLARE_TOKEN", "CF_TOKEN"]
ACCOUNTS = ["R2_ACCOUNT_ID", "CLOUDFLARE_ACCOUNT_ID", "CF_ACCOUNT_ID"]


def _token_id(token: str, acc: str):
    for url in (f"https://api.cloudflare.com/client/v4/accounts/{acc}/tokens/verify",
                "https://api.cloudflare.com/client/v4/user/tokens/verify"):
        try:
            req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
            r = json.load(urllib.request.urlopen(req, timeout=20)).get("result") or {}
            if r.get("status") == "active" and r.get("id"):
                return r["id"]
        except Exception:
            pass
    return None


def _works(kid: str, sec: str, acc: str) -> bool:
    import boto3

    try:
        s3 = boto3.client("s3", endpoint_url=f"https://{acc}.r2.cloudflarestorage.com", aws_access_key_id=kid,
                          aws_secret_access_key=sec, region_name="auto")
        s3.list_objects_v2(Bucket=BUCKET, Prefix="datasets/", MaxKeys=1)
        return True
    except Exception as e:
        print(f"  s3 check failed: {type(e).__name__}")
        return False


def main() -> int:
    accs = [a for a in ACCOUNTS if os.environ.get(a, "").strip()]
    toks = [t for t in TOKENS if os.environ.get(t, "").strip()]
    print(f"account names set: {accs}; token names set: {toks}")
    for t in toks:
        for a in accs:
            tok, acc = os.environ[t].strip(), os.environ[a].strip()
            kid = _token_id(tok, acc)
            if not kid:
                print(f"{t} x {a}: token not active for this account")
                continue
            sec = hashlib.sha256(tok.encode()).hexdigest()
            if _works(kid, sec, acc):
                print(f"{t} x {a}: R2 bucket reachable")
                out = os.environ.get("GITHUB_ENV")
                if out:
                    for v in (kid, sec, acc):
                        print(f"::add-mask::{v}")
                    with open(out, "a") as f:
                        f.write(f"R2_KEY_ID={kid}\nR2_SECRET={sec}\nR2_ENDPOINT=https://{acc}.r2.cloudflarestorage.com\n")
                return 0
            print(f"{t} x {a}: token active but no R2 access")
    print("no working R2 credentials")
    return 1


if __name__ == "__main__":
    sys.exit(main())
