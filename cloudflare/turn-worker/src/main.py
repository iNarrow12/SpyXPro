"""Cloudflare Python Worker entry point.

The implementation is split into small files under ``modules/`` so each part
can be read, tested and fixed on its own:

- ``constants.py``      shared values and field names
- ``models.py``         dataclasses, exceptions and type aliases
- ``http_utils.py``     env, header and CORS helpers
- ``crypto_utils.py``   JWT, RSA and password hashing
- ``firebase_auth.py``  Firebase ID-token and Admin auth
- ``turn_service.py``   TURN credentials and rotation
- ``firestore_store.py`` Firestore REST store
- ``room_api.py``       room API routes and rules
- ``worker.py``         routing, rate limits and the Workers entry point

This file re-exports the names used by the unit tests and exports ``Default``
for Cloudflare Workers.
"""

import sys
from pathlib import Path

_SRC_DIR = str(Path(__file__).resolve().parent)
if _SRC_DIR not in sys.path:
    sys.path.insert(0, _SRC_DIR)

from modules import (  # noqa: E402
    constants as _constants,
    crypto_utils as _crypto_utils,
    firebase_auth as _firebase_auth,
    firestore_store as _firestore_store,
    http_utils as _http_utils,
    models as _models,
    room_api as _room_api,
    turn_service as _turn_service,
    worker as _worker,
)
from modules.worker import Default  # noqa: E402,F401

for _module in (
    _constants,
    _models,
    _http_utils,
    _crypto_utils,
    _firebase_auth,
    _turn_service,
    _firestore_store,
    _room_api,
    _worker,
):
    for _name, _value in vars(_module).items():
        if not _name.startswith("__"):
            globals()[_name] = _value
