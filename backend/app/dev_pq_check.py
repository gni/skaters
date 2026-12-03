"""Read-only acceptance probe for the isolated PQ development backend."""
import os
from sqlalchemy import text
from app.shared.db.session import engine
from app.modules.rides.encryption import encryption_mode, validate_configuration


def main():
    if os.environ.get('SKATERS_PQ_DEV') != '1':
        raise SystemExit('Only for the isolated PQ development stack')
    with engine.connect() as connection:
        row = connection.execute(text('SELECT ssl, version, cipher, client_dn FROM pg_stat_ssl WHERE pid = pg_backend_pid()')).one()
        if not row.ssl or row.version != 'TLSv1.3' or row.cipher not in {'TLS_AES_256_GCM_SHA384', 'TLS_CHACHA20_POLY1305_SHA256'} or not row.client_dn:
            raise SystemExit('Database TLS policy not established')

    if os.environ.get('SKATERS_REDIS_TLS') != 'required' or encryption_mode() != 'required':
        raise SystemExit('Redis or ride encryption policy is not required')
    validate_configuration()
    # The authenticated /readyz probe also exercises Redis readiness.
    # The privileged server group policy is checked separately by make pq-check.
    print('Database TLS 1.3, cipher and client certificate verified; ride encryption required.')


if __name__ == '__main__':
    main()
