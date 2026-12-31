"""JWT, RSA and password helpers shared by auth and rooms."""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
from typing import Any, Optional

from .constants import PBKDF2_ITERATIONS

_DIGEST_INFO_SHA256 = bytes.fromhex("3031300d060960864801650304020105000420")


def _b64url_decode(value: str) -> Optional[bytes]:
    if not isinstance(value, str) or not value:
        return None
    padded = value + "=" * (-len(value) % 4)
    try:
        return base64.urlsafe_b64decode(padded.encode("ascii"))
    except (ValueError, TypeError, binascii.Error):
        return None


def _decode_jwt_json(part: str) -> Optional[dict]:
    raw = _b64url_decode(part)
    if raw is None:
        return None
    try:
        decoded = json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return None
    return decoded if isinstance(decoded, dict) else None


def _verify_rs256(signing_input: str, signature: bytes, modulus: int, exponent: int) -> bool:
    """Verifies RSASSA-PKCS1-v1_5 with SHA-256 using only integer math."""
    if modulus <= 0 or exponent <= 0:
        return False
    key_size = (modulus.bit_length() + 7) // 8
    digest = hashlib.sha256(signing_input.encode("ascii")).digest()
    if len(signature) != key_size or key_size < len(_DIGEST_INFO_SHA256) + len(digest) + 11:
        return False
    signature_int = int.from_bytes(signature, "big")
    if signature_int >= modulus:
        return False
    encoded = pow(signature_int, exponent, modulus).to_bytes(key_size, "big")
    padding_length = key_size - len(_DIGEST_INFO_SHA256) - len(digest) - 3
    expected = (
        b"\x00\x01"
        + b"\xff" * padding_length
        + b"\x00"
        + _DIGEST_INFO_SHA256
        + digest
    )
    return hmac.compare_digest(encoded, expected)


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _der_read_tlv(data: bytes, offset: int) -> tuple[int, bytes, int]:
    if offset + 2 > len(data):
        raise ValueError("truncated DER")
    tag = data[offset]
    offset += 1
    first = data[offset]
    offset += 1
    if first & 0x80:
        count = first & 0x7F
        if count == 0 or count > 4 or offset + count > len(data):
            raise ValueError("bad DER length")
        length = int.from_bytes(data[offset : offset + count], "big")
        offset += count
    else:
        length = first
    if offset + length > len(data):
        raise ValueError("truncated DER value")
    return tag, data[offset : offset + length], offset + length


def _parse_rsa_private_key(pem: str) -> tuple[int, int, int, int, int, int, int, int]:
    """Parses a PKCS#1 or PKCS#8 PEM RSA key: (n, e, d, p, q, dp, dq, qinv)."""
    if not isinstance(pem, str) or "PRIVATE KEY" not in pem:
        raise ValueError("private key is missing")
    body = "".join(
        line.strip() for line in pem.strip().splitlines() if line.strip() and not line.startswith("-----")
    )
    der = base64.b64decode(body)
    tag, seq, _ = _der_read_tlv(der, 0)
    if tag != 0x30:
        raise ValueError("bad key")
    offset = 0
    parts: list[tuple[int, bytes]] = []
    while offset < len(seq):
        part_tag, content, offset = _der_read_tlv(seq, offset)
        parts.append((part_tag, content))
    if not parts:
        raise ValueError("bad key")
    if parts[0][0] == 0x02 and len(parts) >= 3 and parts[1][0] == 0x30 and parts[2][0] == 0x04:
        # PKCS#8: the OCTET STRING contains the PKCS#1 RSAPrivateKey SEQUENCE.
        inner_tag, inner_seq, _ = _der_read_tlv(parts[2][1], 0)
        if inner_tag != 0x30:
            raise ValueError("bad key")
        seq = inner_seq
        offset = 0
        parts = []
        while offset < len(seq):
            part_tag, content, offset = _der_read_tlv(seq, offset)
            parts.append((part_tag, content))
    ints: list[int] = []
    for part_tag, content in parts:
        if part_tag == 0x02:
            ints.append(int.from_bytes(content, "big"))
    if len(ints) < 9:
        raise ValueError("bad RSA key")
    # version, n, e, d, p, q, dp, dq, qinv
    return (ints[1], ints[2], ints[3], ints[4], ints[5], ints[6], ints[7], ints[8])


def _rsa_sign_sha256(signing_input: str, key: tuple[int, ...]) -> bytes:
    n, _e, d, p, q, dp, dq, qinv = key
    key_size = (n.bit_length() + 7) // 8
    digest = hashlib.sha256(signing_input.encode("ascii")).digest()
    padding = b"\xff" * (key_size - len(_DIGEST_INFO_SHA256) - len(digest) - 3)
    encoded = b"\x00\x01" + padding + b"\x00" + _DIGEST_INFO_SHA256 + digest
    m = int.from_bytes(encoded, "big")
    if p > 1 and q > 1:
        m1 = pow(m, dp, p)
        m2 = pow(m, dq, q)
        h = (qinv * (m1 - m2)) % p
        signature = m2 + h * q
    else:
        signature = pow(m, d, n)
    return signature.to_bytes(key_size, "big")


async def _hash_password(password: str, salt_hex: str, iterations: int = PBKDF2_ITERATIONS) -> str:
    """PBKDF2-HMAC-SHA256. CPython uses hashlib; Workers (Pyodide) uses Web Crypto."""
    try:
        return hashlib.pbkdf2_hmac(
            "sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), iterations
        ).hex()
    except (AttributeError, NotImplementedError):
        pass
    # The Cloudflare Python runtime has no OpenSSL PBKDF2. Use Web Crypto instead.
    import js  # type: ignore

    salt_bytes = bytes.fromhex(salt_hex)
    encoder = js.TextEncoder.new()
    key = await js.crypto.subtle.importKey(
        "raw", encoder.encode(password), "PBKDF2", False, js.Array.of("deriveBits")
    )
    params = js.Object.new()
    params.name = "PBKDF2"
    params.hash = "SHA-256"
    params.salt = js.Uint8Array.new([value for value in salt_bytes])
    params.iterations = min(int(iterations), PBKDF2_ITERATIONS)
    bits = await js.crypto.subtle.deriveBits(params, key, 256)
    view = js.Uint8Array.new(bits)
    return "".join(f"{int(view[index]):02x}" for index in range(int(view.length)))
