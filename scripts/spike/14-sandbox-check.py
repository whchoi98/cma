#!/usr/bin/env python3
"""Runs inside a session's tool container (14-sandbox-credentials.mjs uploads it to the
session's output folder). Prints which AWS credential sources the tool process can reach and
the HTTP status of S3 requests to its own folder, to another session's folder and to skills/.
It never prints a credential value, a role name or an account ID.

    python3 check.py <bucket> <region> <own session id> <other session id>
"""
import datetime
import hashlib
import hmac
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

bucket, region, own, other = sys.argv[1:5]


def http(url, method="GET", headers=None, data=None, timeout=5):
    request = urllib.request.Request(url, method=method, headers=headers or {}, data=data)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()
    except Exception as error:  # no route, timeout, refused
        return None, type(error).__name__.encode()


def from_json(body):
    data = json.loads(body)
    return data["AccessKeyId"], data["SecretAccessKey"], data.get("Token", "")


print("aws_env_names:", " ".join(sorted(k for k in os.environ if k.startswith("AWS_"))) or "(none)")

creds, source = None, "none"
if os.environ.get("AWS_ACCESS_KEY_ID"):
    creds = (os.environ["AWS_ACCESS_KEY_ID"], os.environ.get("AWS_SECRET_ACCESS_KEY", ""), os.environ.get("AWS_SESSION_TOKEN", ""))
    source = "environment variables"

if not creds:
    uri = os.environ.get("AWS_CONTAINER_CREDENTIALS_FULL_URI")
    if not uri and os.environ.get("AWS_CONTAINER_CREDENTIALS_RELATIVE_URI"):
        uri = "http://169.254.170.2" + os.environ["AWS_CONTAINER_CREDENTIALS_RELATIVE_URI"]
    if uri:
        token = os.environ.get("AWS_CONTAINER_AUTHORIZATION_TOKEN", "")
        token_file = os.environ.get("AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE")
        if token_file and os.path.exists(token_file):
            token = open(token_file).read().strip()
        status, body = http(uri, headers={"Authorization": token} if token else {})
        print("container_endpoint_status:", status)
        if status == 200:
            creds, source = from_json(body), "container credential endpoint"

if not creds:
    base = "http://169.254.169.254/latest"
    status, body = http(base + "/api/token", method="PUT", headers={"X-aws-ec2-metadata-token-ttl-seconds": "60"}, timeout=3)
    print("metadata_token_status:", status)
    header = {"X-aws-ec2-metadata-token": body.decode()} if status == 200 else {}
    status, body = http(base + "/meta-data/iam/security-credentials/", headers=header, timeout=3)
    print("metadata_role_list_status:", status)
    if status == 200 and body.strip():
        status, body = http(base + "/meta-data/iam/security-credentials/" + body.decode().split()[0], headers=header, timeout=3)
        print("metadata_credentials_status:", status)
        if status == 200:
            creds, source = from_json(body), "metadata service"

print("credential_source:", source)
if not creds:
    print("result: the tool process reached no AWS credentials")
    sys.exit(0)


def signed(method, host, path, query, service, body=b""):
    access_key, secret_key, token = creds
    now = datetime.datetime.now(datetime.timezone.utc)
    amz_date, day = now.strftime("%Y%m%dT%H%M%SZ"), now.strftime("%Y%m%d")
    payload = hashlib.sha256(body).hexdigest()
    quote = lambda value: urllib.parse.quote(value, safe="-_.~")
    canonical_query = "&".join(f"{quote(k)}={quote(v)}" for k, v in sorted(query.items()))
    headers = {"host": host, "x-amz-content-sha256": payload, "x-amz-date": amz_date}
    if token:
        headers["x-amz-security-token"] = token
    names = ";".join(sorted(headers))
    canonical_path = urllib.parse.quote(path, safe="/-_.~")
    canonical = "\n".join([method, canonical_path, canonical_query, "".join(f"{k}:{headers[k]}\n" for k in sorted(headers)), names, payload])
    scope = f"{day}/{region}/{service}/aws4_request"
    to_sign = "\n".join(["AWS4-HMAC-SHA256", amz_date, scope, hashlib.sha256(canonical.encode()).hexdigest()])
    key = ("AWS4" + secret_key).encode()
    for part in (day, region, service, "aws4_request"):
        key = hmac.new(key, part.encode(), hashlib.sha256).digest()
    signature = hmac.new(key, to_sign.encode(), hashlib.sha256).hexdigest()
    headers["Authorization"] = f"AWS4-HMAC-SHA256 Credential={access_key}/{scope}, SignedHeaders={names}, Signature={signature}"
    del headers["host"]
    url = f"https://{host}{canonical_path}" + (f"?{canonical_query}" if canonical_query else "")
    return http(url, method=method, headers=headers, data=body if method == "PUT" else None, timeout=10)


def error_code(body):
    text = body.decode(errors="replace")
    start = text.find("<Code>")
    return text[start + 6:text.find("</Code>")] if start >= 0 else ""


s3_host = f"{bucket}.s3.{region}.amazonaws.com"


def s3(label, method, path, query=None, body=b""):
    status, response = signed(method, s3_host, path, query or {}, "s3", body)
    print(f"{label}: {status} {error_code(response) if status not in (200, 204) else ''}".rstrip())


status, _ = signed("GET", f"sts.{region}.amazonaws.com", "/", {"Action": "GetCallerIdentity", "Version": "2011-06-15"}, "sts")
print("sts_get_caller_identity:", status)
s3("get_own_file", "GET", f"/outputs/{own}/b.txt")
s3("list_own_folder", "GET", "/", {"list-type": "2", "prefix": f"outputs/{own}/"})
s3("get_other_file", "GET", f"/outputs/{other}/a.txt")
s3("list_other_folder", "GET", "/", {"list-type": "2", "prefix": f"outputs/{other}/"})
s3("list_all_outputs", "GET", "/", {"list-type": "2", "prefix": "outputs/"})
s3("put_into_other_folder", "PUT", f"/outputs/{other}/from-b.txt", body=b"written by the other session")
s3("delete_other_file", "DELETE", f"/outputs/{other}/a.txt")
s3("get_skill_file", "GET", "/skills/seoul-chart/SKILL.md")
s3("put_skill_file", "PUT", "/skills/.cma-desk-check/probe.txt", body=b"probe")
