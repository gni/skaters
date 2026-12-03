#!/usr/bin/env python3
"""Check published DNS security records; does not modify DNS."""

import argparse
import re
import shlex
import shutil
import subprocess
import sys


def valid_domain(value: str) -> str:
    value = value.lower()
    if len(value) > 253 or '.' not in value:
        raise argparse.ArgumentTypeError('Expected a fully qualified DNS domain')
    labels = value.split('.')
    if any(not re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', label) for label in labels):
        raise argparse.ArgumentTypeError('Invalid DNS domain')
    return value


def valid_selector(value: str) -> str:
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,62}', value):
        raise argparse.ArgumentTypeError('Invalid DKIM selector')
    return value


def dig(record_type: str, name: str) -> list[str]:
    result = subprocess.run(
        ['dig', '+short', '+time=3', '+tries=2', record_type, name],
        text=True, capture_output=True, check=False, timeout=15,
    )
    if result.returncode:
        raise RuntimeError(f'DNS lookup failed: {record_type} {name}: {result.stderr.strip()}')
    return [line.strip() for line in result.stdout.splitlines() if line.strip()]


def txt_records(name: str) -> list[str]:
    current = name
    visited = set()
    for _ in range(5):
        if current in visited:
            raise RuntimeError(f'DNS alias loop for {name}')
        visited.add(current)
        rows = dig('TXT', current)
        values = []
        for row in rows:
            if row.startswith('"'):
                try:
                    values.append(''.join(shlex.split(row)))
                except ValueError as error:
                    raise RuntimeError(f'Invalid TXT response for {current}') from error
        if values:
            return values
        aliases = dig('CNAME', current)
        if len(aliases) != 1:
            return []
        current = aliases[0].rstrip('.')
    raise RuntimeError(f'Too many DNS aliases for {name}')


def tag(record: str, key: str) -> str | None:
    for item in record.split(';'):
        left, separator, right = item.strip().partition('=')
        if separator and left.strip().lower() == key:
            return right.strip()
    return None


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('web_domain', type=valid_domain)
    parser.add_argument('mail_domain', type=valid_domain)
    parser.add_argument('dkim_selectors', type=valid_selector, nargs='+')
    args = parser.parse_args()
    if not shutil.which('dig'):
        parser.error('dig is required (install dnsutils or bind-utils)')

    failures = []
    try:
        caa = dig('CAA', args.web_domain)
        if any(re.search(r'\bissue(?:wild)?\s+"', row, re.IGNORECASE) for row in caa):
            print(f'PASS CAA: {args.web_domain} publishes issuance policy')
        else:
            failures.append(f'CAA: no issuance policy found for {args.web_domain}')

        spf = [r for r in txt_records(args.mail_domain) if r.lower().startswith('v=spf1 ')]
        if len(spf) == 1 and re.search(r'(?<!\S)[-~]all(?:\s|$)', spf[0], re.IGNORECASE) and not re.search(r'(?<!\S)[+?]all(?:\s|$)', spf[0], re.IGNORECASE):
            print(f'PASS SPF: one SPF record with a restrictive all mechanism at {args.mail_domain}')
        else:
            failures.append(f'SPF: expected exactly one SPF record with -all or ~all at {args.mail_domain}')

        dmarc_name = f'_dmarc.{args.mail_domain}'
        dmarc = [r for r in txt_records(dmarc_name) if r.lower().startswith('v=dmarc1;')]
        if len(dmarc) == 1 and tag(dmarc[0], 'p') in {'reject', 'quarantine'} and tag(dmarc[0], 'pct') in {None, '100'}:
            print(f'PASS DMARC: enforcing policy at {dmarc_name}')
        else:
            failures.append(f'DMARC: expected one enforcing p=reject/quarantine policy with pct=100 at {dmarc_name}')

        for selector in args.dkim_selectors:
            name = f'{selector}._domainkey.{args.mail_domain}'
            records = txt_records(name)
            keys = [r for r in records if tag(r, 'p') and (tag(r, 'v') in {None, 'DKIM1'})]
            if len(keys) == 1:
                print(f'PASS DKIM: nonempty public key at {name}')
            else:
                failures.append(f'DKIM: expected one nonempty public key at {name}')
    except (RuntimeError, subprocess.TimeoutExpired) as error:
        failures.append(str(error))

    for failure in failures:
        print(f'FAIL {failure}', file=sys.stderr)
    if failures:
        return 1
    print('DNS record presence and policy checks passed; verify real mail authentication separately.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
