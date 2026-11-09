"""验证原始命令日志的归档与秘密扫描；作者：Sam（@sam）。"""
import hashlib
import json
from pathlib import Path
import re
import tarfile

folder = Path(__file__).resolve().parent
report = json.loads((folder / 'report.json').read_text())
archive = folder / 'raw-output.tar.gz'
assert hashlib.sha256(archive.read_bytes()).hexdigest() == report['rawArchive']['sha256']
expected = report['rawArchive']['members']
patterns = [
    re.compile(r'-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----'),
    re.compile(r'\bsk-[A-Za-z0-9_-]{20,}\b'),
    re.compile(r'\b(?:ghp|gho|github_pat)_[A-Za-z0-9_]{20,}\b'),
    re.compile(r'\bxox[baprs]-[A-Za-z0-9-]{20,}\b'),
    re.compile(r'(?i)(?:api[_-]?key|access[_-]?token|password)\s*[:=]\s*[\"\']?[A-Za-z0-9_/-]{16,}'),
    re.compile(r'(?i)authorization\s*[:=]\s*[\"\']?bearer\s+[A-Za-z0-9._-]{16,}'),
]
total_bytes = 0
with tarfile.open(archive, 'r:gz') as bundle:
    members = bundle.getmembers()
    assert len(members) == len(expected)
    assert {member.name for member in members} == set(expected)
    for member in members:
        assert member.isfile() and Path(member.name).name == member.name
        data = bundle.extractfile(member).read()
        assert hashlib.sha256(data).hexdigest() == expected[member.name]
        text = data.decode('utf-8')
        assert not any(pattern.search(text) for pattern in patterns), member.name
        total_bytes += len(data)
print(json.dumps({'archiveMembers': len(members), 'verifiedBytes': total_bytes, 'secretPatternHits': 0}))
