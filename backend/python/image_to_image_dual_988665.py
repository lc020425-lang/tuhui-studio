# -*- coding: utf-8 -*-
"""ShadowBot image-to-image module for the 988665 gateway.

Protocol selection:
  - nana-banana-2: documented Gemini Native JSON + inlineData protocol.
  - gpt-image-2 with references: legacy gateway compatibility /images/edits.
  - gpt-image-2 without references: documented /images/generations protocol.

The public ShadowBot seam is main(args) -> JSON text. Every dictionary call
starts a fresh child Python process, so concurrent ShadowBot calls do not share
HTTP clients, retry state, temporary payloads, or output reservations.

Python 3.7.4 compatible. No third-party package is mandatory. When installed,
httpx[http2], requests, and Pillow are used automatically. Reference image
optimization emits JPEG or PNG because the documented Nana endpoint rejects
WebP input.
"""

import argparse
import ast
import base64
import binascii
import http.client
import io
import ipaddress
import json
import mimetypes
import os
import random
import re
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

try:
    import httpx  # type: ignore
except Exception:
    httpx = None

try:
    import h2  # type: ignore  # noqa: F401
except Exception:
    h2 = None

try:
    import requests  # type: ignore
    from requests.adapters import HTTPAdapter  # type: ignore
except Exception:
    requests = None
    HTTPAdapter = None

try:
    from PIL import Image, ImageOps  # type: ignore
except Exception:
    Image = None
    ImageOps = None


MODULE_VERSION = "1.0.3"
STANDALONE_VERSION = "1.0.3"
DEFAULT_BASE_URL = "https://988665.xyz/v1"
DEFAULT_MODEL = "gpt-image-2"
DEFAULT_NANA_MODEL = "nana-banana-2"
RETRYABLE_STATUS_CODES = {
    408, 409, 425, 429, 499,
    500, 502, 503, 504,
    520, 521, 522, 523, 524,
}
SUPPORTED_PROTOCOLS = {
    "auto",
    "gemini_native",
    "gpt_compat_edits",
    "gpt_generations",
}
_THREAD_LOCAL = threading.local()


class GatewayError(RuntimeError):
    def __init__(
        self,
        message,
        error_type="gateway_error",
        status_code=None,
        retryable=False,
        details=None,
    ):
        RuntimeError.__init__(self, message)
        self.error_type = error_type
        self.status_code = status_code
        self.retryable = retryable
        self.details = details


def _json_dumps(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _as_bool(value, default=False):
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0
    text = str(value).strip().lower()
    if text in {"1", "true", "yes", "y", "on"}:
        return True
    if text in {"0", "false", "no", "n", "off"}:
        return False
    return default


def _first(mapping, *names, **kwargs):
    default = kwargs.get("default")
    for name in names:
        if name in mapping and mapping[name] is not None:
            return mapping[name]
    return default


def _parse_paths(value):
    if value is None:
        return []
    if isinstance(value, (list, tuple, set)):
        items = value
    elif isinstance(value, os.PathLike):
        items = [os.fspath(value)]
    elif isinstance(value, str):
        text = value.strip()
        if not text:
            return []
        if text.startswith("["):
            try:
                items = json.loads(text)
            except Exception:
                try:
                    items = ast.literal_eval(text)
                except Exception as exc:
                    raise GatewayError(
                        "reference_image_paths is not a valid list.",
                        error_type="invalid_reference_list",
                        details=str(exc),
                    )
            if not isinstance(items, list):
                raise GatewayError(
                    "reference_image_paths must be a list.",
                    error_type="invalid_reference_list",
                )
        elif "\n" in text or "\r" in text:
            items = re.split(r"[\r\n]+", text)
        elif ";" in text:
            items = text.split(";")
        elif "|" in text:
            items = text.split("|")
        else:
            items = [text]
    else:
        raise GatewayError(
            "reference_image_paths must be a list or path string.",
            error_type="invalid_reference_list",
        )

    result = []
    seen = set()
    for item in items:
        if item is None:
            continue
        text = os.path.expandvars(os.path.expanduser(str(item).strip().strip('"')))
        if not text:
            continue
        normalized = os.path.normcase(os.path.abspath(text))
        if normalized not in seen:
            seen.add(normalized)
            result.append(text)
    return result


def _reference_count(value):
    """Return a safe count for the outer result envelope."""
    try:
        return len(_parse_paths(value))
    except Exception:
        return None


def _guess_mime(path, data):
    suffix = Path(path).suffix.lower()
    known = {
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".webp": "image/webp",
        ".gif": "image/gif",
        ".bmp": "image/bmp",
    }
    if suffix in known:
        return known[suffix]
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "image/webp"
    guessed = mimetypes.guess_type(str(path))[0]
    if guessed and guessed.startswith("image/"):
        return guessed
    raise GatewayError(
        "Unsupported reference image format: %s" % path,
        error_type="unsupported_image_format",
    )


def _optimize_bytes(data, mime, enabled, max_side, quality, force_standard_formats=False):
    standard_mimes = {"image/jpeg", "image/png"}
    mime_value = str(mime or "").lower()
    must_convert = bool(force_standard_formats) and mime_value not in standard_mimes
    if (not enabled and not must_convert) or Image is None or ImageOps is None:
        return data, mime, False
    try:
        with Image.open(io.BytesIO(data)) as source:
            if getattr(source, "is_animated", False):
                return data, mime, False
            image = ImageOps.exif_transpose(source)
            image.load()
            resized = False
            limit = int(max_side)
            if limit > 0 and max(image.size) > limit:
                resampling = getattr(getattr(Image, "Resampling", Image), "LANCZOS")
                image.thumbnail((limit, limit), resampling)
                resized = True
            output = io.BytesIO()
            has_alpha = "A" in image.getbands() or "transparency" in source.info
            if has_alpha:
                image.convert("RGBA").save(output, format="PNG", optimize=True)
                output_mime = "image/png"
            else:
                image.convert("RGB").save(
                    output,
                    format="JPEG",
                    quality=max(60, min(100, int(quality))),
                    optimize=True,
                )
                output_mime = "image/jpeg"
            candidate = output.getvalue()
            if candidate and (
                resized
                or len(candidate) < len(data) * 0.97
                or must_convert
            ):
                return candidate, output_mime, True
    except Exception:
        pass
    return data, mime, False


def _prepare_images(
    paths,
    optimize=True,
    max_side=2048,
    quality=90,
    force_standard_formats=False,
):
    if not paths:
        raise GatewayError(
            "At least one reference image is required for image-to-image mode.",
            error_type="missing_reference_images",
        )
    prepared = []
    original_total = 0
    upload_total = 0
    optimized_count = 0
    manifest = []
    for index, raw_path in enumerate(paths, 1):
        if re.match(r"^https?://", raw_path, flags=re.I):
            raise GatewayError(
                "Reference images must be local file paths for this module.",
                error_type="remote_reference_not_supported",
                details=raw_path,
            )
        path = Path(raw_path).expanduser().resolve()
        if not path.is_file():
            raise GatewayError(
                "Reference image does not exist: %s" % path,
                error_type="reference_image_not_found",
            )
        try:
            original = path.read_bytes()
        except OSError as exc:
            raise GatewayError(
                "Cannot read reference image: %s" % path,
                error_type="reference_image_read_error",
                details=str(exc),
            )
        if not original:
            raise GatewayError(
                "Reference image is empty: %s" % path,
                error_type="empty_reference_image",
            )
        original_size = len(original)
        mime = _guess_mime(path, original)
        data, upload_mime, optimized = _optimize_bytes(
            original,
            mime,
            bool(optimize),
            int(max_side),
            int(quality),
            force_standard_formats=bool(force_standard_formats),
        )
        if optimized:
            optimized_count += 1
        original_total += original_size
        upload_total += len(data)
        prepared.append({
            "path": str(path),
            "name": path.name,
            "mime": upload_mime,
            "data": data,
            "base64": base64.b64encode(data).decode("ascii"),
        })
        manifest.append({
            "index": index,
            "source": path.name,
            "original_bytes": original_size,
            "upload_bytes": len(data),
            "mime": upload_mime,
            "optimized": bool(optimized),
        })
    reduction = 0.0
    if original_total:
        reduction = 1.0 - (float(upload_total) / float(original_total))
    return prepared, {
        "local_reference_count": len(prepared),
        "optimized_reference_count": optimized_count,
        "original_reference_bytes": original_total,
        "upload_binary_bytes": upload_total,
        "estimated_base64_bytes": ((upload_total + 2) // 3) * 4,
        "upload_reduction_percent": round(max(0.0, reduction) * 100.0, 2),
        "pillow_available": Image is not None,
        "reference_manifest": manifest,
    }


def _select_transport(requested):
    value = str(requested or "auto").strip().lower()
    if value not in {"auto", "httpx", "requests", "urllib"}:
        raise GatewayError(
            "transport must be auto, httpx, requests, or urllib.",
            error_type="invalid_transport",
        )
    if value == "auto":
        if httpx is not None and h2 is not None:
            return "httpx"
        if requests is not None:
            return "requests"
        return "urllib"
    if value == "httpx" and (httpx is None or h2 is None):
        raise GatewayError(
            'Missing httpx or h2. Install "httpx[http2]==0.24.1" and "h2==4.1.0" for Python 3.7.',
            error_type="missing_transport_dependency",
        )
    if value == "requests" and requests is None:
        raise GatewayError(
            'Missing requests. Install "requests==2.31.0" for Python 3.7.',
            error_type="missing_transport_dependency",
        )
    return value


def _httpx_client():
    if httpx is None:
        return None
    client = getattr(_THREAD_LOCAL, "httpx_client", None)
    if client is None:
        client = httpx.Client(
            http2=True,
            follow_redirects=False,
            limits=httpx.Limits(
                max_connections=4,
                max_keepalive_connections=2,
                keepalive_expiry=90.0,
            ),
            headers={"User-Agent": "ShadowBot-988665-DualImage/1.0"},
        )
        _THREAD_LOCAL.httpx_client = client
    return client


def _requests_session():
    if requests is None:
        return None
    session = getattr(_THREAD_LOCAL, "requests_session", None)
    if session is None:
        session = requests.Session()
        if HTTPAdapter is not None:
            adapter = HTTPAdapter(
                pool_connections=2, pool_maxsize=4, max_retries=0, pool_block=True
            )
            session.mount("https://", adapter)
            session.mount("http://", adapter)
        session.headers.update({"User-Agent": "ShadowBot-988665-DualImage/1.0"})
        _THREAD_LOCAL.requests_session = session
    return session


def _close_clients():
    client = getattr(_THREAD_LOCAL, "httpx_client", None)
    if client is not None:
        try:
            client.close()
        except Exception:
            pass
        try:
            delattr(_THREAD_LOCAL, "httpx_client")
        except AttributeError:
            pass
    session = getattr(_THREAD_LOCAL, "requests_session", None)
    if session is not None:
        try:
            session.close()
        except Exception:
            pass
        try:
            delattr(_THREAD_LOCAL, "requests_session")
        except AttributeError:
            pass


def _error_payload(raw):
    text = raw.decode("utf-8", "replace").strip()
    if not text:
        return "Gateway returned an empty error response.", None
    try:
        parsed = json.loads(text)
    except Exception:
        return text[:2000], text[:5000]
    if isinstance(parsed, dict):
        error = parsed.get("error")
        if isinstance(error, dict):
            message = error.get("message") or error.get("detail") or _json_dumps(error)
        else:
            message = parsed.get("message") or parsed.get("detail") or error
        return str(message or _json_dumps(parsed)), parsed
    return _json_dumps(parsed), parsed


def _safe_headers(headers):
    result = {}
    for name in (
        "cf-ray", "server", "retry-after", "content-type",
        "x-request-id", "request-id",
    ):
        if headers and headers.get(name):
            result[name] = headers[name]
    return result


def _request_error_details(details, headers, attempt, attempts_total):
    text = str(details or "").lower()
    cloudflare_timeout = (
        "cloudflare_proxy_timeout" in text
        or "downstream disconnected before upstream response" in text
        or ("cloudflare" in text and "timeout" in text)
    )
    return {
        "upstream": details,
        "response_headers": _safe_headers(headers),
        "attempt": attempt,
        "attempts_total": attempts_total,
        "cloudflare_proxy_timeout": bool(cloudflare_timeout),
    }


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise GatewayError("Gateway redirects are not allowed.", error_type="unsafe_redirect", status_code=code)


def _http_url(value, error_type):
    try:
        if not isinstance(value, str) or re.search(r"[\x00-\x20\x7f\\]", value):
            raise ValueError("invalid URL characters")
        parsed = urllib.parse.urlsplit(value)
        if (parsed.scheme not in {"http", "https"} or not parsed.hostname
                or parsed.username is not None or parsed.password is not None
                or parsed.fragment or "%" in parsed.hostname
                or (parsed.port is not None and not 1 <= parsed.port <= 65535)):
            raise ValueError("invalid HTTP origin")
        return parsed
    except ValueError as exc:
        raise GatewayError("Invalid HTTP(S) URL.", error_type=error_type) from exc


def _origin(parsed):
    return (parsed.scheme, parsed.hostname.lower(), parsed.port or (443 if parsed.scheme == "https" else 80))


def _reject_redirect(status):
    if 300 <= status < 400:
        raise GatewayError("Gateway redirects are not allowed.", error_type="unsafe_redirect", status_code=status)


def _post_bytes(url, body, content_type, api_key, timeout, retries, transport, query_auth=False):
    _http_url(url, "invalid_base_url")
    selected = _select_transport(transport)
    request_timeout = max(1.0, float(timeout))
    connect_timeout = min(15.0, request_timeout)
    headers_base = {
        "Content-Type": content_type,
        "Accept": "application/json",
        "User-Agent": "ShadowBot-988665-DualImage/1.0",
    }
    if not query_auth:
        headers_base["Authorization"] = "Bearer " + str(api_key)
    attempts_total = max(1, int(retries) + 1)
    last_error = None
    for attempt in range(attempts_total):
        headers = dict(headers_base)
        headers["X-Client-Request-Id"] = str(uuid.uuid4())
        headers["X-Client-Retry-Attempt"] = str(attempt + 1)
        response_headers = {}
        try:
            if selected == "httpx":
                response = _httpx_client().post(
                    url,
                    content=body,
                    headers=headers,
                    timeout=httpx.Timeout(
                        request_timeout,
                        connect=connect_timeout,
                        read=request_timeout,
                        write=request_timeout,
                        pool=connect_timeout,
                    ),
                )
                raw = response.content
                status = int(response.status_code)
                response_headers = {str(k).lower(): str(v) for k, v in response.headers.items()}
                response_headers["x-client-transport"] = "httpx"
                response_headers["x-client-http-version"] = str(response.http_version)
            elif selected == "requests":
                response = _requests_session().post(
                    url,
                    data=body,
                    headers=headers,
                    timeout=(connect_timeout, request_timeout),
                    allow_redirects=False,
                )
                raw = response.content
                status = int(response.status_code)
                response_headers = {str(k).lower(): str(v) for k, v in response.headers.items()}
                response_headers["x-client-transport"] = "requests"
                response_headers["x-client-http-version"] = "HTTP/1.1"
            else:
                request = urllib.request.Request(url, data=body, headers=headers, method="POST")
                with urllib.request.build_opener(_NoRedirect()).open(request, timeout=request_timeout) as response:
                    raw = response.read()
                    status = int(getattr(response, "status", 200))
                    response_headers = {str(k).lower(): str(v) for k, v in response.headers.items()}
                    response_headers["x-client-transport"] = "urllib"
                    response_headers["x-client-http-version"] = "HTTP/1.1"
            _reject_redirect(status)
            if status >= 400:
                message, details = _error_payload(raw)
                enriched = _request_error_details(
                    details, response_headers, attempt + 1, attempts_total
                )
                error_type = "cloudflare_proxy_timeout" if enriched["cloudflare_proxy_timeout"] else "api_http_error"
                last_error = GatewayError(
                    "HTTP %d: %s" % (status, message),
                    error_type=error_type,
                    status_code=status,
                    retryable=status in RETRYABLE_STATUS_CODES,
                    details=enriched,
                )
            else:
                response_headers["x-client-attempt-count"] = str(attempt + 1)
                try:
                    parsed = json.loads(raw.decode("utf-8"))
                except Exception as exc:
                    raise GatewayError(
                        "Gateway response is not valid JSON.",
                        error_type="invalid_api_response",
                        status_code=status,
                        details=raw[:2000].decode("utf-8", "replace"),
                    ) from exc
                if not isinstance(parsed, dict):
                    raise GatewayError(
                        "Gateway JSON response must be an object.",
                        error_type="invalid_api_response",
                        status_code=status,
                        details=parsed,
                    )
                return parsed, response_headers
        except urllib.error.HTTPError as exc:
            _reject_redirect(int(exc.code))
            raw = exc.read()
            message, details = _error_payload(raw)
            status = int(exc.code)
            response_headers = {
                str(k).lower(): str(v) for k, v in (exc.headers.items() if exc.headers else [])
            }
            enriched = _request_error_details(
                details, response_headers, attempt + 1, attempts_total
            )
            error_type = "cloudflare_proxy_timeout" if enriched["cloudflare_proxy_timeout"] else "api_http_error"
            last_error = GatewayError(
                "HTTP %d: %s" % (status, message),
                error_type=error_type,
                status_code=status,
                retryable=status in RETRYABLE_STATUS_CODES,
                details=enriched,
            )
        except GatewayError:
            raise
        except Exception as exc:
            if selected == "httpx" and httpx is not None:
                retryable = isinstance(exc, (httpx.TimeoutException, httpx.TransportError))
            elif selected == "requests" and requests is not None:
                retryable = isinstance(exc, requests.exceptions.RequestException)
            else:
                retryable = isinstance(exc, (urllib.error.URLError, TimeoutError, ssl.SSLError, OSError))
            if not retryable:
                raise GatewayError(
                    "Transport failed: %s" % exc,
                    error_type="transport_error",
                    details=repr(exc),
                ) from exc
            last_error = GatewayError(
                "Connection to gateway failed: %s" % exc,
                error_type="api_connection_error",
                retryable=True,
                details=str(exc),
            )
        if last_error is None or not last_error.retryable or attempt >= attempts_total - 1:
            raise last_error or GatewayError("Unknown gateway failure.")
        wait_seconds = max(0.0, float(2.0)) * (2 ** attempt) + random.uniform(1.0, 4.0)
        if last_error.status_code == 499:
            wait_seconds = max(wait_seconds, random.uniform(5.0, 10.0))
        time.sleep(wait_seconds)
    raise last_error or GatewayError("Unknown gateway failure.")


def _download_addresses(parsed, trusted_origin):
    addresses = socket.getaddrinfo(parsed.hostname, _origin(parsed)[2], type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP)
    if not addresses:
        raise GatewayError("Image hostname has no addresses.", error_type="invalid_image_url")
    if not trusted_origin:
        for _family, _kind, _proto, _name, address in addresses:
            ip = ipaddress.ip_address(address[0])
            mapped = getattr(ip, "ipv4_mapped", None)
            if (not ip.is_global or ip.is_multicast or ip.is_reserved
                    or getattr(ip, "is_site_local", False)
                    or (mapped is not None and not mapped.is_global)):
                raise GatewayError("Image URL must resolve only to public addresses.", error_type="unsafe_image_url")
    return addresses


def _download_connection(parsed, addresses, timeout):
    connection_type = http.client.HTTPSConnection if parsed.scheme == "https" else http.client.HTTPConnection
    connection = connection_type(parsed.hostname, _origin(parsed)[2], timeout=timeout)

    def connect(_address, timeout=None, source_address=None):
        last_error = None
        for family, kind, protocol, _name, address in addresses:
            stream = socket.socket(family, kind, protocol)
            try:
                stream.settimeout(timeout)
                if source_address:
                    stream.bind(source_address)
                stream.connect(address)
                return stream
            except OSError as exc:
                stream.close()
                last_error = exc
        raise last_error or OSError("Image connection failed")

    # 固定本次已验证的 DNS 地址，TLS SNI/证书及 Host 仍使用原域名，禁止二次解析绕过。
    connection._create_connection = connect
    return connection


def _download(url, api_key, timeout, transport, configured_url=None):
    parsed = _http_url(url, "invalid_image_url")
    configured = _http_url(configured_url, "invalid_base_url") if configured_url else None
    trusted_origin = configured is not None and _origin(parsed) == _origin(configured)
    if not trusted_origin and parsed.scheme != "https":
        raise GatewayError("External image URLs must use HTTPS.", error_type="unsafe_image_url")
    headers = {"Accept": "image/*", "User-Agent": "ShadowBot-988665-DualImage/1.0"}
    if trusted_origin:
        headers["Authorization"] = "Bearer " + str(api_key)
    connection = None
    try:
        addresses = _download_addresses(parsed, trusted_origin)
        # 媒体响应统一走固定地址的标准库连接，不使用隐式代理或自动重定向。
        connection = _download_connection(parsed, addresses, max(1.0, float(timeout)))
        path = urllib.parse.urlunsplit(("", "", parsed.path or "/", parsed.query, ""))
        connection.request("GET", path, headers=headers)
        with connection.getresponse() as response:
            status = int(response.status)
            _reject_redirect(status)
            data = response.read(64 * 1024 * 1024 + 1)
            content_type = response.getheader("Content-Type")
        if len(data) > 64 * 1024 * 1024:
            raise GatewayError("Generated image is too large.", error_type="image_download_too_large")
        if status >= 400:
            message, details = _error_payload(data)
            raise GatewayError(
                "Image download HTTP %d: %s" % (status, message),
                error_type="image_download_error",
                status_code=status,
                retryable=status in RETRYABLE_STATUS_CODES,
                details=details,
            )
        if not data:
            raise GatewayError("Generated image is empty.", error_type="empty_generated_image")
        return data, content_type
    except GatewayError:
        raise
    except Exception as exc:
        raise GatewayError("Image download failed: %s" % exc, error_type="image_download_error", details=str(exc)) from exc
    finally:
        if connection is not None:
            connection.close()


def _decode_data_url(value):
    match = re.match(r"^data:([^;,]+)?(?:;[^,]*)?;base64,(.+)$", value, flags=re.I | re.S)
    if not match:
        return None
    try:
        return base64.b64decode(match.group(2), validate=False), match.group(1)
    except (ValueError, binascii.Error):
        return None


def _find_standard_image(node):
    if isinstance(node, dict):
        for key in ("b64_json", "base64", "image_base64"):
            value = node.get(key)
            if isinstance(value, str) and value.strip():
                try:
                    return base64.b64decode(value.strip(), validate=False), None
                except (ValueError, binascii.Error):
                    pass
        for key in ("url", "image_url", "imageUrl"):
            value = node.get(key)
            if isinstance(value, str) and value.strip():
                decoded = _decode_data_url(value.strip())
                if decoded:
                    return decoded
                if re.match(r"^https?://", value.strip(), flags=re.I):
                    return value.strip(), "url"
            if isinstance(value, dict):
                nested = _find_standard_image(value)
                if nested:
                    return nested
        for value in node.values():
            found = _find_standard_image(value)
            if found:
                return found
    elif isinstance(node, list):
        for value in node:
            found = _find_standard_image(value)
            if found:
                return found
    return None


def _find_nana_image(response):
    candidates = response.get("candidates", []) if isinstance(response, dict) else []
    for candidate in candidates if isinstance(candidates, list) else []:
        content = candidate.get("content", {}) if isinstance(candidate, dict) else {}
        parts = content.get("parts", []) if isinstance(content, dict) else []
        for part in parts if isinstance(parts, list) else []:
            if not isinstance(part, dict):
                continue
            inline = part.get("inlineData") or part.get("inline_data")
            if not isinstance(inline, dict):
                continue
            data = inline.get("data")
            if not isinstance(data, str) or not data.strip():
                continue
            try:
                return base64.b64decode(data, validate=False), inline.get("mimeType") or inline.get("mime_type")
            except (ValueError, binascii.Error):
                raise GatewayError(
                    "nana-banana response image data is invalid base64.",
                    error_type="invalid_image_base64",
                )
    raise GatewayError(
        "nana-banana response contains no candidates[].content.parts[].inlineData.",
        error_type="image_missing_in_response",
        details=response,
    )


def _extension(data, content_type=None):
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if data.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if data.startswith(b"RIFF") and len(data) >= 12 and data[8:12] == b"WEBP":
        return ".webp"
    if isinstance(content_type, str):
        value = content_type.split(";", 1)[0].strip().lower()
        return {
            "image/png": ".png",
            "image/jpeg": ".jpg",
            "image/jpg": ".jpg",
            "image/webp": ".webp",
            "image/gif": ".gif",
        }.get(value, ".png")
    return ".png"


def _output_name(value, extension):
    name = Path(str(value or "generated")).name
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip(" .")
    if not name:
        name = "generated"
    if Path(name).suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp", ".gif"}:
        name += extension
    return name


def _reserve_name(save_dir, requested, overwrite, job_id):
    directory = Path(str(save_dir)).expanduser().resolve()
    directory.mkdir(parents=True, exist_ok=True)
    original = _output_name(requested, ".png")
    if overwrite:
        return original, None
    path = Path(original)
    stem = path.stem
    suffix = path.suffix
    for index in range(100000):
        candidate = original if index == 0 else "%s_%d%s" % (stem, index, suffix)
        target = directory / candidate
        lock = directory / (".%s.shadowbot-reserve" % candidate)
        if target.exists():
            continue
        try:
            fd = os.open(str(lock), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except OSError:
            continue
        try:
            os.write(fd, ("job_id=%s\npid=%s\n" % (job_id, os.getpid())).encode("utf-8"))
        finally:
            os.close(fd)
        if target.exists():
            try:
                os.remove(str(lock))
            except OSError:
                pass
            continue
        return candidate, lock
    raise RuntimeError("Unable to reserve a unique output filename.")


def _remove(path):
    if path:
        try:
            os.remove(str(path))
        except OSError:
            pass


def _save(data, save_dir, name, overwrite):
    directory = Path(str(save_dir)).expanduser().resolve()
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / name
    if target.exists() and not overwrite:
        stem, suffix = target.stem, target.suffix
        index = 1
        while (directory / ("%s_%d%s" % (stem, index, suffix))).exists():
            index += 1
        target = directory / ("%s_%d%s" % (stem, index, suffix))
    fd, temporary = tempfile.mkstemp(prefix=".dual_image_", suffix=".tmp", dir=str(directory))
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, str(target))
    except Exception:
        _remove(temporary)
        raise
    return target.resolve()


def _base_root(base_url):
    value = str(base_url or DEFAULT_BASE_URL).strip().rstrip("/")
    parsed = _http_url(value, "invalid_base_url")
    if parsed.query:
        raise GatewayError("Base URL must not include a query.", error_type="invalid_base_url")
    return value


def _gpt_base(base_url):
    value = _base_root(base_url)
    if value.endswith("/v1"):
        return value
    return value + "/v1"


def _nana_endpoint(base_url, model, nana_base_url=None):
    value = _base_root(nana_base_url or base_url)
    parsed = urllib.parse.urlparse(value)
    if not parsed.scheme or not parsed.netloc:
        raise GatewayError("Invalid base_url.", error_type="invalid_base_url")
    hostname = parsed.hostname or ""
    if nana_base_url is None and hostname.lower() in {"988665.xyz", "www.988665.xyz"}:
        hostname = "api.988665.xyz"
    netloc = "[" + hostname + "]" if ":" in hostname else hostname
    if parsed.port:
        netloc += ":%d" % parsed.port
    root = urllib.parse.urlunsplit((parsed.scheme, netloc, "", "", "")).rstrip("/")
    quoted_model = urllib.parse.quote(str(model), safe="")
    endpoint = root + "/v1beta/models/" + quoted_model + ":generateContent"
    return endpoint


def _protocol(model, requested, reference_count):
    value = str(requested or "auto").strip().lower()
    if value not in SUPPORTED_PROTOCOLS:
        raise GatewayError(
            "protocol must be auto, gemini_native, gpt_compat_edits, or gpt_generations.",
            error_type="invalid_protocol",
        )
    if value != "auto":
        return value
    if str(model).strip().lower() == DEFAULT_NANA_MODEL:
        return "gemini_native"
    if reference_count:
        return "gpt_compat_edits"
    return "gpt_generations"


def _multipart(payload, images):
    boundary = "----ShadowBotDualImage" + uuid.uuid4().hex
    output = io.BytesIO()

    def field(name, value):
        output.write(("--%s\r\n" % boundary).encode("ascii"))
        output.write(("Content-Disposition: form-data; name=\"%s\"\r\n\r\n" % name).encode("ascii"))
        output.write(str(value).encode("utf-8"))
        output.write(b"\r\n")

    def file_field(name, filename, mime, data):
        output.write(("--%s\r\n" % boundary).encode("ascii"))
        output.write(("Content-Disposition: form-data; name=\"%s\"; filename=\"%s\"\r\n" % (name, filename)).encode("ascii"))
        output.write(("Content-Type: %s\r\n\r\n" % mime).encode("ascii"))
        output.write(data)
        output.write(b"\r\n")

    for key in ("model", "prompt", "size", "quality", "style", "n", "response_format"):
        if key in payload and payload[key] is not None:
            field(key, payload[key])
    for index, item in enumerate(images, 1):
        extension = {
            "image/jpeg": ".jpg",
            "image/png": ".png",
            "image/webp": ".webp",
            "image/gif": ".gif",
        }.get(item["mime"].lower(), ".bin")
        file_field("image[]", "reference_%02d%s" % (index, extension), item["mime"], item["data"])
    output.write(("--%s--\r\n" % boundary).encode("ascii"))
    return output.getvalue(), "multipart/form-data; boundary=" + boundary


def _run_protocol(payload, images, metrics, protocol, transport, timeout, retries):
    model = str(payload.get("model") or DEFAULT_MODEL).strip()
    prompt = str(payload.get("prompt") or "").strip()
    api_key = str(payload.get("api_key") or payload.get("key") or os.getenv("AICAT_API_KEY") or "").strip()
    if not api_key:
        raise GatewayError("API key is required.", error_type="missing_api_key")
    if not prompt:
        raise GatewayError("prompt is required.", error_type="missing_prompt")
    base_url = payload.get("base_url") or DEFAULT_BASE_URL
    if protocol == "gemini_native":
        endpoint = _nana_endpoint(base_url, model, payload.get("nana_base_url"))
        query = urllib.parse.urlencode({"key": api_key})
        endpoint += "?" + query
        parts = [{"text": prompt}]
        for item in images:
            parts.append({
                "inlineData": {"mimeType": item["mime"], "data": item["base64"]}
            })
        generation_config = {
            "responseModalities": ["TEXT", "IMAGE"],
        }
        aspect_ratio = payload.get("aspect_ratio", payload.get("aspectRatio", "1:1"))
        image_size = payload.get("image_size", payload.get("imageSize", "1K"))
        if aspect_ratio:
            generation_config["imageConfig"] = {"aspectRatio": str(aspect_ratio)}
            if image_size:
                generation_config["imageConfig"]["imageSize"] = str(image_size).upper()
        body = json.dumps({
            "contents": [{"role": "user", "parts": parts}],
            "generationConfig": generation_config,
        }, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        response, headers = _post_bytes(
            endpoint, body, "application/json", api_key, timeout, retries, transport, query_auth=True
        )
        image_data, content_type = _find_nana_image(response)
        return image_data, content_type, headers, {
            "protocol": protocol,
            "documented_protocol": True,
            "endpoint_path": "/v1beta/models/%s:generateContent" % model,
            "request_format": "gemini_native_json",
            "request_image_field": "contents[].parts[].inlineData",
            "multi_reference_documented": False,
        }
    if protocol == "gpt_generations":
        if images:
            raise GatewayError(
                "The documented gpt-image generations endpoint has no reference-image field.",
                error_type="gpt_generations_reference_unsupported",
            )
        endpoint = _gpt_base(base_url) + "/images/generations"
        request_payload = {
            "model": model,
            "prompt": prompt,
            "size": payload.get("size", "1024x1024"),
            "n": int(payload.get("n", 1)),
        }
        for key in ("quality", "style", "response_format"):
            if payload.get(key) is not None:
                request_payload[key] = payload[key]
        body = json.dumps(request_payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        response, headers = _post_bytes(
            endpoint, body, "application/json", api_key, timeout, retries, transport
        )
        found = _find_standard_image(response)
        if not found:
            raise GatewayError("No image found in generations response.", error_type="image_missing_in_response", details=response)
        if isinstance(found[0], str):
            image_data, content_type = _download(
                found[0], api_key, timeout, transport, endpoint
            )
        else:
            image_data, content_type = found
        return image_data, content_type, headers, {
            "protocol": protocol,
            "documented_protocol": True,
            "endpoint_path": "/v1/images/generations",
            "request_format": "json",
            "request_image_field": None,
        }
    if not images:
        raise GatewayError(
            "gpt_compat_edits requires at least one reference image.",
            error_type="missing_reference_images",
        )
    endpoint = _gpt_base(base_url) + "/images/edits"
    request_payload = {"model": model, "prompt": prompt}
    body, content_type = _multipart(request_payload, images)
    response, headers = _post_bytes(
        endpoint, body, content_type, api_key, timeout, retries, transport
    )
    found = _find_standard_image(response)
    if not found:
        raise GatewayError("No image found in edits response.", error_type="image_missing_in_response", details=response)
    if isinstance(found[0], str):
        image_data, response_content_type = _download(
            found[0], api_key, timeout, transport, endpoint
        )
    else:
        image_data, response_content_type = found
    return image_data, response_content_type, headers, {
        "protocol": protocol,
        "documented_protocol": False,
        "endpoint_path": "/v1/images/edits",
        "request_format": "multipart/form-data",
        "request_image_field": "image[]",
    }


def generate(payload):
    started = time.monotonic()
    paths = _parse_paths(_first(payload, "reference_image_paths", "reference_images", "image_paths", default=[]))
    model = str(_first(payload, "model", default=DEFAULT_MODEL) or DEFAULT_MODEL).strip()
    selected_protocol = _protocol(model, _first(payload, "protocol", "api_mode", default="auto"), len(paths))
    if selected_protocol == "gpt_generations" and paths:
        raise GatewayError(
            "The documented gpt-image generations endpoint has no reference-image field.",
            error_type="gpt_generations_reference_unsupported",
        )
    needs_images = selected_protocol != "gpt_generations"
    if needs_images:
        images, metrics = _prepare_images(
            paths,
            optimize=_as_bool(_first(payload, "optimize_references", default=True), True),
            max_side=int(_first(payload, "max_reference_side", default=2048)),
            quality=int(_first(payload, "reference_quality", default=90)),
            force_standard_formats=selected_protocol == "gemini_native",
        )
    else:
        images, metrics = [], {
            "local_reference_count": 0,
            "optimized_reference_count": 0,
            "original_reference_bytes": 0,
            "upload_binary_bytes": 0,
            "estimated_base64_bytes": 0,
            "upload_reduction_percent": 0.0,
            "pillow_available": Image is not None,
            "reference_manifest": [],
        }
    timeout = float(_first(payload, "timeout", default=600))
    retries = int(_first(payload, "retries", default=0))
    transport = _first(payload, "transport", default="auto")
    image_data, content_type, headers, protocol_info = _run_protocol(
        dict(payload, model=model), images, metrics, selected_protocol, transport, timeout, retries
    )
    extension = _extension(image_data, content_type)
    name = _output_name(_first(payload, "output_name", "file_name", default="generated"), extension)
    saved = _save(
        image_data,
        _first(payload, "save_dir", "save_path", default=None),
        name,
        _as_bool(_first(payload, "overwrite", default=False), False),
    )
    return {
        "success": True,
        "module_version": MODULE_VERSION,
        "model": model,
        "reference_count": len(paths),
        "upload_metrics": metrics,
        "attempt_count": int(headers.get("x-client-attempt-count", "1")),
        "transport": headers.get("x-client-transport"),
        "http_version": headers.get("x-client-http-version"),
        "request_id": headers.get("x-request-id") or headers.get("request-id"),
        "file_path": str(saved),
        "file_name": saved.name,
        "save_dir": str(saved.parent),
        "elapsed_seconds": round(time.monotonic() - started, 3),
        **protocol_info
    }


def execute(payload, job_id=None):
    started = time.monotonic()
    job_id = str(job_id or payload.get("job_id") or uuid.uuid4())
    requested_name = _first(payload, "output_name", "file_name", default="generated.png")
    save_dir = _first(payload, "save_dir", "save_path", default=None)
    reservation = None
    resolved_name = str(requested_name)
    try:
        if not str(save_dir or "").strip():
            raise GatewayError("save_dir is required.", error_type="missing_save_dir")
        resolved_name, reservation = _reserve_name(
            save_dir,
            requested_name,
            _as_bool(_first(payload, "overwrite", default=False), False),
            job_id,
        )
        child_payload = dict(payload)
        child_payload["output_name"] = resolved_name
        child_payload["overwrite"] = True
        result = generate(child_payload)
    except GatewayError as exc:
        result = {
            "success": False,
            "module_version": MODULE_VERSION,
            "error_type": exc.error_type,
            "message": str(exc),
            "status_code": exc.status_code,
            "retryable": exc.retryable,
            "details": exc.details,
            "elapsed_seconds": round(time.monotonic() - started, 3),
        }
        if isinstance(exc.details, dict):
            result["attempt_count"] = exc.details.get("attempt")
            result["cf_ray"] = (exc.details.get("response_headers") or {}).get("cf-ray")
    except Exception as exc:
        result = {
            "success": False,
            "module_version": MODULE_VERSION,
            "error_type": "unexpected_error",
            "message": str(exc),
            "status_code": None,
            "retryable": False,
            "details": repr(exc),
            "elapsed_seconds": round(time.monotonic() - started, 3),
        }
    finally:
        _remove(reservation)
        _close_clients()
    result.update({
        "standalone_version": STANDALONE_VERSION,
        "job_id": job_id,
        "process_id": os.getpid(),
        "process_isolated": True,
        "concurrency_limited": False,
        "requested_output_name": str(requested_name),
        "resolved_output_name": str(resolved_name),
        "input_reference_count": _reference_count(
            _first(payload, "reference_image_paths", "reference_images", "image_paths", default=[])
        ),
        "standalone_elapsed_seconds": round(time.monotonic() - started, 3),
    })
    return result


def _load_json(path):
    data = json.loads(Path(path).expanduser().resolve().read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict):
        raise ValueError("Input JSON must be an object.")
    return data


def _is_python_executable(value):
    if not value:
        return False
    try:
        path = Path(str(value)).expanduser().resolve()
        if not path.is_file():
            return False
        name = path.name.lower()
        return name in {"python.exe", "pythonw.exe"} or name.startswith("python3")
    except Exception:
        return False


def _child_interpreter_candidates(payload):
    explicit = _first(
        payload,
        "python_executable",
        "python_path",
        "interpreter",
        default=None,
    )
    values = []
    if explicit:
        values.append(explicit)
    for env_name in ("SHADOWBOT_PYTHON", "PYTHON_EXECUTABLE"):
        if os.getenv(env_name):
            values.append(os.getenv(env_name))

    # ShadowBot app modules normally live at <app>\\xbot_robot\\module.py.
    # The matching interpreter is <app>\\venv\\Scripts\\python.exe.
    try:
        module_path = Path(__file__).resolve()
        roots = [module_path.parent, Path.cwd(), Path(sys.prefix)]
        roots.extend(list(module_path.parents))
        for root in roots:
            values.extend([
                root / "venv" / "Scripts" / "python.exe",
                root / "venv" / "Scripts" / "pythonw.exe",
                root / "Scripts" / "python.exe",
            ])
    except Exception:
        pass

    if _is_python_executable(sys.executable):
        values.append(sys.executable)
    for name in ("python.exe", "pythonw.exe", "python3.exe", "python3"):
        found = shutil.which(name)
        if found:
            values.append(found)

    result = []
    seen = set()
    for value in values:
        if not _is_python_executable(value):
            continue
        path = str(Path(str(value)).expanduser().resolve())
        key = os.path.normcase(path)
        if key not in seen:
            seen.add(key)
            result.append(path)
    return result


_CHILD_BOOTSTRAP = (
    "import importlib.util,sys\n"
    "module_path=sys.argv[1]\n"
    "spec=importlib.util.spec_from_file_location('__shadowbot_dual_child__',module_path)\n"
    "module=importlib.util.module_from_spec(spec)\n"
    "spec.loader.exec_module(module)\n"
    "sys.argv=[module_path]+sys.argv[2:]\n"
    "raise SystemExit(module._cli_main())\n"
)


def _write_json(path, value):
    """Write a child result atomically so the parent never reads half a JSON document."""
    target = Path(path).expanduser().resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        fd, temporary = tempfile.mkstemp(
            prefix=".shadowbot_dual_result_",
            suffix=".tmp",
            dir=str(target.parent),
        )
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(value, stream, ensure_ascii=False, separators=(",", ":"))
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, str(target))
        temporary = None
    finally:
        _remove(temporary)


def _launch_child(payload):
    started = time.monotonic()
    parent_pid = os.getpid()
    input_path = None
    result_path = None
    interpreter = None
    try:
        interpreters = _child_interpreter_candidates(payload)
        if not interpreters:
            raise GatewayError(
                "No usable Python interpreter was found for the isolated process.",
                error_type="missing_child_interpreter",
                details={
                    "parent_sys_executable": str(sys.executable or ""),
                    "module_path": str(Path(__file__).resolve()),
                },
            )
        interpreter = interpreters[0]
        fd, input_path = tempfile.mkstemp(prefix="shadowbot_dual_image_", suffix=".json")
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(payload, stream, ensure_ascii=False, default=str)
        fd, result_path = tempfile.mkstemp(prefix="shadowbot_dual_result_", suffix=".json")
        os.close(fd)
        _remove(result_path)
        process = subprocess.Popen(
            [
                interpreter,
                "-c",
                _CHILD_BOOTSTRAP,
                str(Path(__file__).resolve()),
                "--input-json",
                input_path,
                "--delete-input-json",
                "--result-json",
                result_path,
            ],
            cwd=str(Path(__file__).resolve().parent),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            creationflags=0x08000000 if os.name == "nt" else 0,
        )
        stdout, stderr = process.communicate()
        result = None
        result_source = None
        result_file_error = None
        try:
            file_text = Path(result_path).read_text(encoding="utf-8-sig").strip()
            if file_text:
                candidate = json.loads(file_text)
                if isinstance(candidate, dict):
                    result = candidate
                    result_source = "result_file"
        except Exception as exc:
            result_file_error = str(exc)
        if result is None:
            stdout_text = stdout.decode("utf-8", "replace")
            for line in reversed(stdout_text.splitlines()):
                try:
                    candidate = json.loads(line)
                except Exception:
                    continue
                if isinstance(candidate, dict):
                    result = candidate
                    result_source = "stdout"
                    break
        if result is None:
            result = {
                "success": False,
                "module_version": MODULE_VERSION,
                "standalone_version": STANDALONE_VERSION,
                "error_type": "isolated_process_invalid_output",
                "message": "Child process returned no valid JSON.",
                "status_code": None,
                "retryable": False,
                "child_return_code": process.returncode,
                "child_stdout": stdout.decode("utf-8", "replace")[-2000:],
                "child_stderr": stderr.decode("utf-8", "replace")[-2000:],
                "child_python_executable": interpreter,
                "child_module_path": str(Path(__file__).resolve()),
                "result_file_error": result_file_error,
            }
            result_source = "none"
        result.update({
            "process_isolated": True,
            "isolation_launcher": "subprocess",
            "parent_process_id": parent_pid,
            "child_process_id": result.get("process_id"),
            "child_python_executable": interpreter,
            "isolation_bootstrap": "explicit_cli_main",
            "isolation_result_source": result_source,
            "launcher_elapsed_seconds": round(time.monotonic() - started, 3),
        })
        if process.returncode not in (0, None):
            result.setdefault("child_return_code", process.returncode)
        return _json_dumps(result)
    except Exception as exc:
        return _json_dumps({
            "success": False,
            "module_version": MODULE_VERSION,
            "standalone_version": STANDALONE_VERSION,
            "error_type": "isolated_process_start_error",
            "message": str(exc),
            "status_code": None,
            "retryable": False,
            "process_isolated": False,
            "parent_process_id": parent_pid,
            "child_python_executable": interpreter,
        })
    finally:
        _remove(input_path)
        _remove(result_path)


def _normalize_args(args):
    if isinstance(args, str):
        try:
            parsed = json.loads(args)
        except Exception:
            try:
                parsed = ast.literal_eval(args)
            except Exception:
                parsed = None
        if isinstance(parsed, dict):
            args = parsed
    if isinstance(args, dict):
        for name in ("args", "params", "参数", "调用参数"):
            if isinstance(args.get(name), dict):
                args = args[name]
                break
    return args


def main(args=None, **kwargs):
    args = _normalize_args(args)
    if kwargs:
        payload = dict(kwargs)
        if isinstance(args, dict):
            payload.update(args)
        return _launch_child(payload)
    if isinstance(args, dict):
        return _launch_child(dict(args))
    return _json_dumps({
        "success": False,
        "module_version": MODULE_VERSION,
        "error_type": "invalid_input",
        "message": "main expects a parameter dictionary.",
        "status_code": None,
        "retryable": False,
    })


def _parser():
    parser = argparse.ArgumentParser(description="988665 dual-protocol image-to-image module")
    parser.add_argument("--input-json")
    parser.add_argument("--delete-input-json", action="store_true")
    parser.add_argument("--result-json")
    parser.add_argument("--version", action="version", version=STANDALONE_VERSION)
    return parser


def _cli_main():
    args = _parser().parse_args()
    try:
        payload = _load_json(args.input_json)
        result = execute(payload)
    except Exception as exc:
        result = {
            "success": False,
            "module_version": MODULE_VERSION,
            "standalone_version": STANDALONE_VERSION,
            "error_type": "invalid_program_input",
            "message": str(exc),
            "status_code": None,
            "retryable": False,
        }
    finally:
        if args.delete_input_json:
            _remove(args.input_json)
    if args.result_json:
        try:
            _write_json(args.result_json, result)
        except Exception as exc:
            result["result_file_write_error"] = str(exc)
    if sys.stdout is not None:
        try:
            sys.stdout.reconfigure(encoding="utf-8")
        except (AttributeError, OSError):
            pass
        try:
            sys.stdout.write(_json_dumps(result) + "\n")
            sys.stdout.flush()
        except (AttributeError, OSError):
            pass
    return 0


if __name__ == "__main__":
    raise SystemExit(_cli_main())
