"""Scan tracked or staged files for credentials without ever printing secret values."""

from pathlib import Path
import argparse
import re
import subprocess
import sys

SKIP_EXTENSIONS = (
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".ico",
    ".pdf",
    ".woff",
    ".woff2",
    ".ttf",
    ".eot",
    ".lock",
    ".zip",
    ".gz",
)

SENSITIVE_EXTENSIONS = (
    ".pem",
    ".key",
    ".p12",
    ".pfx",
    ".jks",
    ".keystore",
    ".kdbx",
    ".sql.enc",
)

ALLOW_ENV_FILES = {".env.example", ".env.template"}
ALLOW_ASSIGNMENT_FILES = {
    "backend/src/common/config/jwt.config.ts",
    "backend/src/auth/jwt-startup.spec.ts",
}

SAFE_URL_HOSTS = {
    "localhost",
    "127.0.0.1",
    "::1",
    "host",
    "...",
    "db.internal",
    "db.example.internal",
    "db-staging.example.internal",
    "db-prod.example.internal",
    "redis.internal",
    "redis.example.internal",
    "redis-staging.example.internal",
    "redis-prod.example.internal",
    "mail.docmatrix.example",
    "mail.example.test",
    "storage.internal",
    "example.test",
    "api.docmatrix.example",
    "ep-cool-123-pooler.ap-south-1.aws.neon.tech",
    "ep-host.neon.tech",
}

SAFE_URL_PASSWORDS = {"password", "pass", "username", "build", "postgres", "synthetic", "test", "***"}
SYNTHETIC_AWS_KEY_RE = re.compile(r"^(?:AKIABACKUPIDENTITY01|AKIAPRIMRARYIDENTITY|AKIA.*(?:EXAMPLE|TEST|SYNTHETIC))$")
SYNTHETIC_SECRET_RE = re.compile(
    r"^(?:replace[-_]|docmatrix[-_]dev|docmatrix_jwt_development_secret_key_2026|staging[-_]test|synthetic|example|placeholder|test[-_]|dummy|changeme|change[-_]|your[-_]|strong[-_]|random[-_]|minimum[-_]|generated[-_]|<.*>)",
    re.IGNORECASE,
)

PRIVATE_KEY_RE = re.compile(r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----")
AWS_ACCESS_KEY_RE = re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b")
NEON_PASS_RE = re.compile(r"\bnpg_[A-Za-z0-9_-]{8,}\b")
GITHUB_TOKEN_RE = re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}\b")
PROVIDER_TOKEN_RE = re.compile(
    r"\b(?:re_[A-Za-z0-9_]{16,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{35}|xox[baprs]-[0-9A-Za-z-]{10,}|sk_live_[A-Za-z0-9]{16,}|rk_live_[A-Za-z0-9]{16,}|sk-proj-[A-Za-z0-9_-]{20,})\b"
)
CREDENTIAL_URL_RE = re.compile(
    r"\b(?:postgres(?:ql)?|rediss?|mongodb(?:\+srv)?|mysql|amqps?|smtps?)://([^\s\"'`<>@:/]+):([^\s\"'`<>@]+)@([^\s\"'`<>/?#:]+)"
)
SECRET_ASSIGN_RE = re.compile(
    r"\b(?:JWT_SECRET|AUTH_ENCRYPTION_KEY|BACKUP_ENCRYPTION_KEY|AWS_SECRET_ACCESS_KEY|BACKUP_AWS_SECRET_ACCESS_KEY|PASSWORD_RESET_DELIVERY_KEY|ACCOUNT_EMAIL_DELIVERY_KEY|AUDIT_LOG_API_KEY|ALERT_WEBHOOK_API_KEY|SMTP_PASS|SMTP_PASSWORD)\s*[:=]\s*[\"']?([A-Za-z0-9+/=_-]{24,})[\"']?"
)


SAFE_ENV_EXAMPLE_RE = re.compile(r"\.env(?:\.[A-Za-z0-9_-]+)?\.(?:example|template)$")


def is_sensitive_path(rel_path: str) -> bool:
    p = Path(rel_path)
    name = p.name
    if name in ALLOW_ENV_FILES or SAFE_ENV_EXAMPLE_RE.search(name):
        return False
    if name == ".env" or name.startswith(".env."):
        return True
    if name.endswith(".credentials.json") or any(name.endswith(ext) for ext in SENSITIVE_EXTENSIONS):
        return True
    return False


def scan_text(rel_path: str, text: str) -> list[str]:
    findings: list[str] = []
    if SAFE_ENV_EXAMPLE_RE.search(rel_path):
        # Template files may never carry non-placeholder credential URLs or provider tokens
        allow_placeholder_assigns = True
    else:
        allow_placeholder_assigns = rel_path in ALLOW_ASSIGNMENT_FILES

    for lineno, line in enumerate(text.splitlines(), start=1):
        if PRIVATE_KEY_RE.search(line):
            findings.append(f"{rel_path}:{lineno} [PRIVATE_KEY]")
        for m in AWS_ACCESS_KEY_RE.finditer(line):
            if not SYNTHETIC_AWS_KEY_RE.match(m.group(0)):
                findings.append(f"{rel_path}:{lineno} [AWS_ACCESS_KEY]")
        if NEON_PASS_RE.search(line):
            findings.append(f"{rel_path}:{lineno} [NEON_PASSWORD]")
        if GITHUB_TOKEN_RE.search(line):
            findings.append(f"{rel_path}:{lineno} [GITHUB_TOKEN]")
        if PROVIDER_TOKEN_RE.search(line):
            findings.append(f"{rel_path}:{lineno} [PROVIDER_API_KEY]")
        for m in CREDENTIAL_URL_RE.finditer(line):
            _user, password, raw_host = m.group(1), m.group(2), m.group(3).lower()
            host = raw_host.replace("\\.", ".") if rel_path.replace("\\", "/") == ".gitleaks.toml" else raw_host
            if host in SAFE_URL_HOSTS or password.lower() in SAFE_URL_PASSWORDS:
                continue
            if (
                "synthetic" in line.lower()
                or host.endswith(".example.test")
                or host.endswith(".example.internal")
            ):
                continue
            findings.append(f"{rel_path}:{lineno} [CREDENTIAL_URL:{host}]")
        if not allow_placeholder_assigns:
            for m in SECRET_ASSIGN_RE.finditer(line):
                val = m.group(1)
                if not SYNTHETIC_SECRET_RE.match(val):
                    findings.append(f"{rel_path}:{lineno} [SECRET_ASSIGNMENT]")
    return findings


def main() -> int:
    parser = argparse.ArgumentParser(description="Redacted credential scanner for DocMatrix.")
    parser.add_argument("--staged", action="store_true", help="Scan staged index entries instead of all tracked files.")
    args = parser.parse_args()

    if args.staged:
        raw_names = subprocess.check_output(
            ["git", "diff", "--cached", "--name-only", "--diff-filter=ACM", "-z"]
        )
    else:
        raw_names = subprocess.check_output(["git", "ls-files", "-z"])

    names = [n for n in raw_names.decode("utf-8", errors="replace").split("\0") if n]
    violations: list[str] = []

    for rel_path in names:
        if is_sensitive_path(rel_path):
            violations.append(f"{rel_path} [FORBIDDEN_SENSITIVE_FILE]")
            continue
        if rel_path.lower().endswith(SKIP_EXTENSIONS):
            continue
        if args.staged:
            blob = subprocess.check_output(["git", "show", f":{rel_path}"])
        else:
            p = Path(rel_path)
            if not p.is_file():
                continue
            blob = p.read_bytes()
        text = blob.decode("utf-8", errors="replace")
        violations.extend(scan_text(rel_path, text))

    if violations:
        print("Credential scan rejected these redacted locations:\n" + "\n".join(violations))
        return 1

    scope = "Staged" if args.staged else "Tracked-file"
    print(f"{scope} credential scan passed ({len(names)} files checked).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
