"""Web Push 구독 endpoint 검증 및 안전한 송신 세션(SSRF·리다이렉트·타임아웃 방어)."""

from __future__ import annotations

import re
import socket
from ipaddress import IPv4Address, IPv6Address, ip_address
from typing import Any
from urllib.parse import urlsplit

import requests

ALLOWED_PUSH_HOSTS: frozenset[str] = frozenset(
    {
        "fcm.googleapis.com",
        "android.googleapis.com",
        "updates.push.services.mozilla.com",
        "web.push.apple.com",
    }
)

ALLOWED_PUSH_HOST_SUFFIXES: tuple[str, ...] = (
    ".push.services.mozilla.com",
    ".push.apple.com",
    ".notify.windows.com",
    ".push.samsungosp.com",
    ".push.opera.com",
)

# (connect_timeout, read_timeout) 초 단위
PUSH_REQUEST_TIMEOUT: tuple[float, float] = (3.0, 7.0)
_HTTPS_PORT = 443
_MAX_HOSTNAME_LEN = 253
_ASCII_CONTROL_MIN = 0x20
_ASCII_DEL = 0x7F

_DNS_LABEL_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")


class InvalidPushEndpointError(ValueError):
    """허용되지 않거나 안전하지 않은 Web Push endpoint."""


class PushHostResolutionError(OSError):
    """푸시 제공자 호스트의 일시적 DNS 조회 실패."""


def _is_ip_literal(host: str) -> bool:
    try:
        ip_address(host)
    except ValueError:
        return False
    return True


def _is_valid_hostname_labels(host: str) -> bool:
    if (
        not host
        or len(host) > _MAX_HOSTNAME_LEN
        or host.endswith(".")
        or host.startswith(".")
    ):
        return False
    return all(_DNS_LABEL_RE.match(label) is not None for label in host.split("."))


def _is_allowed_push_host(host: str) -> bool:
    if host in ALLOWED_PUSH_HOSTS:
        return True
    for suffix in ALLOWED_PUSH_HOST_SUFFIXES:
        if host.endswith(suffix) and len(host) > len(suffix):
            return True
    return False


def validate_push_endpoint(endpoint: str) -> str:
    """Web Push endpoint가 공인 푸시 제공자의 HTTPS 주소인지 검증한다.

    Returns:
        정규화된 소문자 hostname.
    """
    if not endpoint or endpoint != endpoint.strip():
        raise InvalidPushEndpointError("endpoint must not be empty or padded")
    if any(
        ord(ch) < _ASCII_CONTROL_MIN or ord(ch) == _ASCII_DEL for ch in endpoint
    ):
        raise InvalidPushEndpointError("endpoint contains control characters")

    parsed = urlsplit(endpoint)
    if parsed.scheme.lower() != "https":
        raise InvalidPushEndpointError("endpoint scheme must be https")
    if parsed.username is not None or parsed.password is not None:
        raise InvalidPushEndpointError("endpoint must not include credentials")

    try:
        port = parsed.port
    except ValueError as exc:
        raise InvalidPushEndpointError("endpoint has invalid port") from exc
    if port is not None and port != _HTTPS_PORT:
        raise InvalidPushEndpointError("endpoint port must be 443")

    hostname = (parsed.hostname or "").lower()
    if not _is_valid_hostname_labels(hostname) or _is_ip_literal(hostname):
        raise InvalidPushEndpointError("endpoint hostname is invalid")
    if not _is_allowed_push_host(hostname):
        raise InvalidPushEndpointError("endpoint host is not an allowed push service")

    return hostname


def _is_public_ip(ip: IPv4Address | IPv6Address) -> bool:
    candidate: IPv4Address | IPv6Address = ip
    if isinstance(candidate, IPv6Address) and candidate.ipv4_mapped is not None:
        candidate = candidate.ipv4_mapped
    return bool(
        candidate.is_global
        and not (
            candidate.is_private
            or candidate.is_loopback
            or candidate.is_link_local
            or candidate.is_multicast
            or candidate.is_reserved
            or candidate.is_unspecified
        )
    )


def ensure_public_push_host(hostname: str) -> tuple[str, ...]:
    """호스트 DNS 해석 결과가 모두 공용 IP인지 확인한다."""
    try:
        infos = socket.getaddrinfo(hostname, _HTTPS_PORT, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise PushHostResolutionError("failed to resolve push host") from exc

    resolved: list[str] = []
    for _family, _socktype, _proto, _canonname, sockaddr in infos:
        raw_ip = str(sockaddr[0])
        try:
            parsed_ip = ip_address(raw_ip)
        except ValueError as exc:
            raise InvalidPushEndpointError("invalid resolved IP") from exc
        if not _is_public_ip(parsed_ip):
            raise InvalidPushEndpointError("push host resolved to non-public IP")
        if raw_ip not in resolved:
            resolved.append(raw_ip)

    if not resolved:
        raise InvalidPushEndpointError("push host resolved to no addresses")
    return tuple(resolved)


class NoRedirectPushSession(requests.Session):
    """리다이렉트와 환경 프록시 상속을 차단한 푸시 발송 전용 세션."""

    def __init__(self) -> None:
        super().__init__()
        self.trust_env = False

    def request(
        self,
        method: str,
        url: str | bytes,
        *args: Any,
        **kwargs: Any,
    ) -> requests.Response:
        kwargs["allow_redirects"] = False
        return super().request(method, url, *args, **kwargs)
