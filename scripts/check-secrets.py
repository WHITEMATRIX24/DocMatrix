"""Scan tracked files without printing matches or secret values."""
from pathlib import Path
import re, subprocess, sys
patterns = [re.compile(rb'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----'), re.compile(rb'AKIA[A-Z0-9]{16}'), re.compile(rb'(?:JWT_SECRET|AWS_SECRET_ACCESS_KEY|BACKUP_ENCRYPTION_KEY|AUTH_ENCRYPTION_KEY)\s*=\s*[\"\x27]?[A-Za-z0-9+/]{32,}')]
uri_pattern = re.compile(rb'(?:postgres(?:ql)?|mongodb(?:\+srv)?)://([^\s:/]+):([^\s@]+)@([^\s/]+)')
def has_remote_database_credential(data):
    for match in uri_pattern.finditer(data):
        host = match.group(3).split(b':')[0].lower()
        password = match.group(2)
        if host in (b'127.0.0.1', b'localhost', b'[::1]') or b'${' in password or b'example' in host or b'<' in password:
            continue
        return True
    return False
violations=[]
for name in subprocess.check_output(['git','ls-files','--cached','--others','--exclude-standard','-z']).decode().split('\0'):
    if not name or name.endswith(('.env.example','.png','.jpg','.pdf','.woff2')): continue
    path=Path(name)
    if not path.is_file(): continue
    if path.name == '.env' or any(p.search(path.read_bytes()) for p in patterns) or has_remote_database_credential(path.read_bytes()): violations.append(name)
if violations:
    print('Credential scan rejected these paths:\n'+'\n'.join(violations)); sys.exit(1)
print('Tracked-file credential scan passed.')
