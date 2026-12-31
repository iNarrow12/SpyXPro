"""Constants used by the Worker modules."""

import re
TURN_KV_KEY = "turn:iceServers"
TURN_TTL_SECONDS = 172800  # 48 hours; daily rotation leaves a 24-hour overlap.
# Current Cloudflare endpoint (returns iceServers as an array with STUN and TURN).
# The older "credentials/generate" endpoint returns a single object; normalize_turn_response accepts both.
CLOUDFLARE_TURN_API = (
    "https://rtc.live.cloudflare.com/v1/turn/keys/{key_id}/credentials/generate-ice-servers"
)
FIREBASE_JWK_URL = (
    "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"
)
DEFAULT_JWK_MAX_AGE_SECONDS = 3600
RATE_LIMIT_MAX_REQUESTS = 30
RATE_LIMIT_WINDOW_SECONDS = 60
CLOCK_SKEW_SECONDS = 60

_PROJECT_MEMBERS = {}


MAX_ROOM_MEMBERS = 8
ROOM_ID_RE = re.compile(r"^[A-Za-z0-9_-]{4,64}$")
PERMANENT_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{1,31}$")
PASSWORD_MIN_LENGTH = 4
PASSWORD_MAX_LENGTH = 128
DEFAULT_DISCONNECT_TIMEOUT = 60
MIN_DISCONNECT_TIMEOUT = 10
MAX_DISCONNECT_TIMEOUT = 3600
# Ended/cancelled temporary rooms are purged after this many seconds.
TEMP_ROOM_RETENTION_SECONDS = 86400
# The sweep marks an active room ended after it has had no active participant for this long.
EMPTY_ROOM_GRACE_SECONDS = 900
PBKDF2_ITERATIONS = 100000  # Cloudflare Web Crypto PBKDF2 maximum.
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
FIRESTORE_BASE = (
    "https://firestore.googleapis.com/v1/projects/{project}/databases/(default)/documents"
)
DATSTORE_SCOPE = "https://www.googleapis.com/auth/datastore"
TIMESTAMP_FIELDS = {
    "createdAt",
    "updatedAt",
    "joinedAt",
    "lastSeenAt",
    "disconnectedAt",
    "approvedAt",
}
